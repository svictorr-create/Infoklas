'use strict';
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { Server } = require('socket.io');

const { all, get, run, tx, setting, setSetting, DATA_DIR, newPin } = require('./db');
const U = require('./util');
const Sec = require('./security');
const Backup = require('./backup');
const Cleanup = require('./cleanup');
const Guard = require('./guard');
const Finder = require('./finder');
const Soft = require('./software');
const Violations = require('./violations');
const { autoSeat } = require('./seating');
const { sendZip, safeName } = require('./zip');
const Names = require('./names');
const Apps = require('./apps');
const appsList = () => Apps.parseApps(setting('allowed_apps_text', Apps.DEFAULT_APPS_TEXT));
const AI = require('./ai');
const aiServices = () => AI.parseServices(setting('ai_services_text', AI.DEFAULT_SERVICES_TEXT));
// Правило ШІ для заняття: змінене вчителем під час уроку, інакше — з налаштувань уроку
const aiPolicyOf = s => AI.norm(s?.ai_policy || (s?.lesson_id ? get('SELECT ai_policy FROM lessons WHERE id=?', s.lesson_id)?.ai_policy : null));
const Sites = require('./sites');
const ownSites = () => Sites.parseSites(setting('blocked_sites_text', Sites.DEFAULT_SITES_TEXT));   // список вчителя
const blockedSites = () => [...new Set([...ownSites(), ...Guard.added()])];                             // + додане з оновлюваних списків

U.setSecret(setting('secret'));
const PORT = process.env.PORT || 3000;
const UPLOADS = path.join(DATA_DIR, 'uploads');

const app = express();
// Адресі з X-Forwarded-For віримо лише від проксі на цьому ж ПК (Caddy, nginx, cloudflared); інший проксі — TRUST_PROXY=його адреса
app.set('trust proxy', (process.env.TRUST_PROXY || 'loopback').split(',').map(s => s.trim()));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e6 });
// Помилка в одному запиті не повинна зупиняти сервер посеред уроку: записуємо в журнал і працюємо далі
process.on('uncaughtException', e => {
  console.error('Неперехоплена помилка:', e);
  if (e.syscall === 'listen') process.exit(1);   // порт зайнятий — працювати не можемо
});
process.on('unhandledRejection', e => console.error('Неперехоплена помилка:', e));

app.disable('x-powered-by');
app.use((req, res, next) => {   // чужий сайт не вбудує нашу сторінку, а браузер не вгадуватиме тип файлу
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); next();
});
app.use(express.json({ limit: '20mb' }));
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (req, f, cb) => cb(null, Date.now() + '-' + crypto.randomBytes(4).toString('hex') + path.extname(f.originalname).toLowerCase()),
  }),
  limits: { fileSize: 300 * 1024 * 1024 },
});
// multer віддає ім'я файлу в latin1 — відновлюємо UTF-8 (кирилиця в назвах)
const origName = f => Buffer.from(f.originalname, 'latin1').toString('utf8');

// ======================================================================
// Автентифікація
// ======================================================================
function auth(req, res, next) {
  const tok = U.parseCookies(req.headers.cookie).tok || (req.headers.authorization || '').replace('Bearer ', '');
  const p = U.verifyToken(tok);
  if (!p) return res.status(401).json({ error: 'Потрібно увійти' });
  const user = get('SELECT id, role, name, login, class_id, active, pc_logout_at, tok_ver FROM users WHERE id=?', p.uid);
  if (!user || !user.active) return res.status(401).json({ error: 'Обліковий запис вимкнено' });
  if ((p.v || 0) !== user.tok_ver) return res.status(401).json({ error: 'Пароль змінено — увійди знову' });
  // вчитель завершив урок і закрив сесії учнів на ПК класу — вхід з класу, зроблений до цього, не діє (вдома — діє)
  if (p.pc && user.pc_logout_at && (p.iat || 0) <= user.pc_logout_at) return res.status(401).json({ error: 'Урок завершено — увійди знову' });
  delete user.pc_logout_at; delete user.tok_ver;
  req.user = user;
  req.pc = p.pc || null;          // номер комп'ютера в класі (якщо вхід з класу)
  req.client = p.client || 'web';
  next();
}
const teacher = (req, res, next) => (req.user.role === 'teacher' ? next() : res.status(403).json({ error: 'Лише для вчителя' }));
const h = fn => (req, res) => { try { const r = fn(req, res); if (r !== undefined) res.json(r); } catch (e) { if (!e.status) console.error(e); res.status(e.status || 400).json({ error: e.message }); } };
const ha = fn => async (req, res) => { try { const r = await fn(req, res); if (r !== undefined) res.json(r); } catch (e) { if (!e.status) console.error(e); res.status(e.status || 400).json({ error: e.message }); } };
const bad = msg => { throw new Error(msg); };

// Невдалі спроби входу: 5 вільних, далі пауза 1, 2, 4, 5, 5… хв для цього логіна з цієї адреси
const loginLimit = new Sec.Limiter({ free: 5, firstMs: 60000, maxMs: 5 * 60000, forgetMs: 2 * 3600000 });
const loginKey = (req, login) => String(login || '').trim().toLowerCase().slice(0, 64) + '|' + Sec.cleanIp(req.ip);
function tooMany(limiter, key) {
  const ms = limiter.wait(key); if (!ms) return;
  const s = Math.ceil(ms / 1000);
  throw Object.assign(new Error(`Забагато невдалих спроб. Зачекай ${s > 90 ? Math.ceil(s / 60) + ' хв' : s + ' с'} або поклич вчителя.`), { status: 429 });
}
// «Вхід з ПК класу» — лише зі шкільної мережі або з адреси, з якої працюють кіоски (якщо сервер поза школою).
// Інакше учень удома міг би назвати номер ПК і отримати присутність на уроці.
const inSchool = req => Sec.isLocalIp(req.ip) || !!get('SELECT 1 FROM devices WHERE ip=?', Sec.cleanIp(req.ip));
const classPc = (req, pc) => { const n = parseInt(pc, 10); return n >= 1 && n <= 99 && inSchool(req) ? n : null; };
const setTok = (req, res, tok) => res.setHeader('Set-Cookie', `tok=${tok}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${3600 * 24 * 30}${req.secure ? '; Secure' : ''}`);
// Пароль змінено: усі попередні входи цього користувача перестають діяти
function dropLogins(userId) {
  run('UPDATE users SET tok_ver=tok_ver+1 WHERE id=?', userId);
  io.in('user:' + userId).disconnectSockets(true);
}

app.post('/api/login', h((req, res) => {
  const { login, password, pc, client, host } = req.body || {};
  const lk = loginKey(req, login); tooMany(loginLimit, lk);
  const u = get('SELECT * FROM users WHERE login=? COLLATE NOCASE', String(login || '').trim());
  if (!u || !u.active || !U.verifyPw(String(password || '').trim(), u.pw_hash)) {
    if (loginLimit.fail(lk) === loginLimit.free && u) notifyTeachers(`⚠️ ${loginLimit.free} невдалих спроб входу: ${u.name} (${u.login})`, null);
    res.status(401).json({ error: 'Невірний логін або пароль' }); return;
  }
  loginLimit.ok(lk);
  const pcNo = classPc(req, pc);
  const tok = U.signToken({ uid: u.id, v: u.tok_ver, pc: pcNo, client: client || 'web' }, u.role === 'teacher' ? 3600 * 24 * 14 : 3600 * 24 * 30);
  setTok(req, res, tok);
  const sess = u.role === 'student' ? activeSession(u.class_id) : null;
  const place = pcNo ? 'class' : 'home';
  run('INSERT INTO login_log(user_id,ip,computer_no,client,place,host) VALUES(?,?,?,?,?,?)', u.id, req.ip, pcNo, client || 'web', place, String(host || '').slice(0, 64) || null);
  if (u.role === 'student' && sess && pcNo) studentArrived(sess, u, pcNo);
  if (u.role === 'student') io.to('teacher').emit('login', { student_id: u.id, name: u.name, pc: pcNo, at: new Date().toISOString() });
  return { ok: true, token: tok, user: { id: u.id, role: u.role, name: u.name } };
}));
// ---------- Вхід у класі за PIN-кодами: «скільки вас за ПК» + PIN кожного ----------
// Працює лише на класному ПК (відомий номер) і лише під час уроку: PIN шукається серед учнів класу, що зараз на уроці.
// Невдалі PIN рахуються двічі: для цього ПК (5 спроб) і для адреси загалом — щоб зміна номера ПК у запиті не обходила обмеження
const pinPcLimit = new Sec.Limiter({ free: 5, firstMs: 60000, maxMs: 5 * 60000, forgetMs: 10 * 60000 });
const pinIpLimit = new Sec.Limiter({ free: 25, firstMs: 60000, maxMs: 10 * 60000, forgetMs: 30 * 60000 });
const pinSession = () => get("SELECT s.*, c.name class_name, l.title lesson_title FROM sessions s JOIN classes c ON c.id=s.class_id LEFT JOIN lessons l ON l.id=s.lesson_id WHERE s.status='active' ORDER BY s.id DESC LIMIT 1");
app.get('/api/pin-login', h(req => {
  const s = pinSession();
  return s ? { active: true, class_name: s.class_name, lesson_title: s.lesson_title || '', max: 4 } : { active: false };
}));
app.post('/api/pin-login', h((req, res) => {
  const pcNo = classPc(req, req.body?.pc);
  if (!pcNo) bad('Вхід за PIN-кодом — лише на комп\'ютерах класу. Увійди логіном і паролем.');
  const s = pinSession();
  if (!s) bad('Урок ще не почався — PIN-коди діють лише під час уроку. Увійди логіном і паролем.');
  const ipKey = Sec.cleanIp(req.ip), key = pcNo + '|' + ipKey;
  tooMany(pinPcLimit, key); tooMany(pinIpLimit, ipKey);
  const pins = (Array.isArray(req.body.pins) ? req.body.pins : []).map(p => String(p || '').trim());
  if (!pins.length || pins.length > 4) bad('Вкажи, скільки вас за комп\'ютером (1–4)');
  const empty = pins.findIndex(p => !/^\d{4}$/.test(p));
  if (empty >= 0) bad(`Учень ${empty + 1}: PIN — це 4 цифри`);
  if (new Set(pins).size !== pins.length) bad('Один і той самий PIN введено двічі — кожен вводить свій');
  const users = pins.map(p => get("SELECT * FROM users WHERE role='student' AND active=1 AND class_id=? AND pin=?", s.class_id, p));
  const wrong = users.map((u, i) => u ? null : i + 1).filter(Boolean);
  if (wrong.length) {
    const n = pinPcLimit.fail(key); pinIpLimit.fail(ipKey, wrong.length);
    if (n === pinPcLimit.free) notifyTeachers(`⚠️ ПК ${pcNo}: 5 невдалих спроб входу за PIN-кодом`, `#/live/${s.id}`);
    bad(`Невірний PIN: ${wrong.map(i => 'учень ' + i).join(', ')}. Перевір і спробуй ще раз.`);
  }
  pinPcLimit.ok(key);
  // Хто сидів за цим ПК, але не ввійшов зараз, — пересів (знімаємо з ПК)
  const ids = users.map(u => u.id);
  run(`DELETE FROM seating WHERE session_id=? AND computer_no=? AND student_id NOT IN (${ids.join(',')})`, s.id, pcNo);
  const host = String(req.body.host || '').slice(0, 64) || null, client = req.body.client || 'web';
  for (const u of users) {
    run('INSERT INTO login_log(user_id,ip,computer_no,client,place,host) VALUES(?,?,?,?,?,?)', u.id, req.ip, pcNo, client + '+pin', 'class', host);
    studentArrived(s, u, pcNo);
    io.to('teacher').emit('login', { student_id: u.id, name: u.name, pc: pcNo, at: new Date().toISOString() });
  }
  // За клавіатурою — перший; сесія на ПК — його, прогрес групи зараховується всім (як і раніше)
  const first = users[0];
  run("UPDATE seating SET role=CASE WHEN student_id=? THEN 'driver' ELSE 'navigator' END, was_driver=CASE WHEN student_id=? THEN 1 ELSE was_driver END WHERE session_id=? AND computer_no=?", first.id, first.id, s.id, pcNo);
  io.to('teacher').emit('live:changed', { session_id: s.id });
  const tok = U.signToken({ uid: first.id, v: first.tok_ver, pc: pcNo, client }, 3600 * 24 * 30);
  setTok(req, res, tok);
  return { ok: true, names: users.map(u => u.name), user: { id: first.id, role: 'student', name: first.name } };
}));
app.post('/api/logout', (req, res) => { res.setHeader('Set-Cookie', 'tok=; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/me', auth, h(req => ({ user: req.user, pc: req.pc, client: req.client, pcName: req.pc ? get('SELECT name FROM devices WHERE computer_no=?', req.pc)?.name || null : null })));
app.post('/api/me/password', auth, teacher, h((req, res) => {
  const { old, password } = req.body;
  const lk = 'pw|' + req.user.id; tooMany(loginLimit, lk);
  const u = get('SELECT pw_hash FROM users WHERE id=?', req.user.id);
  if (!U.verifyPw(old, u.pw_hash)) { loginLimit.fail(lk); bad('Старий пароль невірний'); }
  loginLimit.ok(lk);
  if (!password || password.length < 6) bad('Пароль має бути не коротший за 6 символів');
  run('UPDATE users SET pw_hash=? WHERE id=?', U.hashPw(password), req.user.id);
  // інші пристрої мають увійти з новим паролем; цей лишається в системі
  dropLogins(req.user.id);
  const v = get('SELECT tok_ver FROM users WHERE id=?', req.user.id).tok_ver;
  setTok(req, res, U.signToken({ uid: req.user.id, v, pc: req.pc, client: req.client }, 3600 * 24 * 14));
  U.saveTeacherPw(DATA_DIR, password); // скрипт встановлення сервера покаже його, якщо вчитель забуде
  return { ok: true };
}));

// ======================================================================
// Допоміжні функції домену
// ======================================================================
const activeSession = classId => get("SELECT * FROM sessions WHERE class_id=? AND status='active' ORDER BY id DESC LIMIT 1", classId);
const studentsOf = classId => all("SELECT id, name, login, pw_plain, pin, active, course_id, study_form FROM users WHERE role='student' AND class_id=? ORDER BY name", classId);
// Програма учня: індивідуальна (якщо призначена) або програма його класу
const courseIdOf = userId => get('SELECT COALESCE(u.course_id, c.course_id) cid FROM users u LEFT JOIN classes c ON c.id=u.class_id WHERE u.id=?', userId)?.cid || null;
const STUDY_FORMS = { class: 'класна', individual: 'індивідуальна', family: 'сімейна (домашня)', external: 'екстернат' };
const stepsOf = lessonId => all('SELECT * FROM steps WHERE lesson_id=? ORDER BY position, id', lessonId);

function notifyTeachers(text, link) {
  for (const t of all("SELECT id FROM users WHERE role='teacher'")) run('INSERT INTO notifications(user_id,text,link) VALUES(?,?,?)', t.id, text, link || null);
  io.to('teacher').emit('notify', { text, link, at: new Date().toISOString() });
}
function notifyStudent(id, text, link) {
  run('INSERT INTO notifications(user_id,text,link) VALUES(?,?,?)', id, text, link || null);
  io.to('user:' + id).emit('notify', { text, link });
}

// Учень увійшов за комп'ютером під час уроку: відмітити присутність і місце
function studentArrived(sess, u, pcNo) {
  run(`INSERT INTO attendance(session_id,student_id,status) VALUES(?,?,'present')
       ON CONFLICT(session_id,student_id) DO UPDATE SET status=CASE WHEN status='absent' THEN 'late' ELSE status END`, sess.id, u.id);
  const seat = get('SELECT * FROM seating WHERE session_id=? AND student_id=?', sess.id, u.id);
  if (!seat || seat.computer_no !== pcNo) {
    const hasDriver = get("SELECT 1 FROM seating WHERE session_id=? AND computer_no=? AND role='driver' AND student_id<>?", sess.id, pcNo, u.id);
    const role = hasDriver ? 'navigator' : 'driver';
    run(`INSERT INTO seating(session_id,student_id,computer_no,role,was_driver) VALUES(?,?,?,?,?)
         ON CONFLICT(session_id,student_id) DO UPDATE SET computer_no=excluded.computer_no, role=excluded.role,
         was_driver=MAX(was_driver, excluded.was_driver)`, sess.id, u.id, pcNo, role, role === 'driver' ? 1 : 0);
  }
  io.to('teacher').emit('live:changed', { session_id: sess.id });
}

// Група за комп'ютером (присутні учні). Якщо розсадки немає — лише сам учень.
function groupFor(sess, student, pcNo) {
  if (!sess || !pcNo) return [{ id: student.id, role: 'driver' }];
  const g = all(`SELECT s.student_id id, s.role FROM seating s
    LEFT JOIN attendance a ON a.session_id=s.session_id AND a.student_id=s.student_id
    WHERE s.session_id=? AND s.computer_no=? AND COALESCE(a.status,'present')<>'absent'`, sess.id, pcNo);
  if (!g.find(x => x.id === student.id)) g.push({ id: student.id, role: g.length ? 'navigator' : 'driver' });
  return g;
}

// Статус уроку для набору учнів: кроки (сам/у групі), завершення, підтвердження, пропуск
function lessonStatusMap(studentIds, lessonIds, classId) {
  const res = {};
  if (!studentIds.length || !lessonIds.length) return res;
  const sIn = studentIds.join(','), lIn = lessonIds.join(',');
  const totals = Object.fromEntries(all(`SELECT lesson_id, COUNT(*) n FROM steps WHERE lesson_id IN (${lIn}) GROUP BY lesson_id`).map(r => [r.lesson_id, r.n]));
  for (const s of studentIds) { res[s] = {}; for (const l of lessonIds) res[s][l] = { total: totals[l] || 0, self: 0, group: 0, home: 0 }; }
  for (const r of all(`SELECT p.student_id, st.lesson_id, SUM(p.via='self') self, SUM(p.via='group') grp, SUM(p.place='home') home
      FROM progress p JOIN steps st ON st.id=p.step_id WHERE p.student_id IN (${sIn}) AND st.lesson_id IN (${lIn})
      GROUP BY p.student_id, st.lesson_id`)) Object.assign(res[r.student_id][r.lesson_id], { self: r.self, group: r.grp, home: r.home });
  for (const r of all(`SELECT * FROM lesson_status WHERE student_id IN (${sIn}) AND lesson_id IN (${lIn})`)) {
    Object.assign(res[r.student_id][r.lesson_id], { finished_at: r.finished_at, mastery: r.mastery, screenshot: r.screenshot, self_assess: r.self_assess ? JSON.parse(r.self_assess) : null, reflection: r.reflection });
  }
  if (classId) {
    // уроки, що проводилися/зірвалися для класу, та відвідування
    for (const r of all(`SELECT x.lesson_id, x.status, x.date, a.student_id, a.status att FROM sessions x
        LEFT JOIN attendance a ON a.session_id=x.id WHERE x.class_id=? AND x.lesson_id IN (${lIn})`, classId)) {
      for (const s of studentIds) {
        const c = res[s][r.lesson_id];
        if (r.status === 'cancelled') c.cancelled = r.date;
        if (r.student_id === s) { c.att = c.att === 'present' ? c.att : r.att; c.date = r.date; }
        c.held = c.held || r.status === 'done';
      }
    }
  }
  // файли результатів (власні та групові)
  for (const f of all(`SELECT f.id, f.name, f.size, f.lesson_id, f.student_id, f.group_ids FROM student_files f WHERE f.lesson_id IN (${lIn})`)) {
    const owners = new Set([f.student_id, ...JSON.parse(f.group_ids || '[]')]);
    for (const sid of owners) if (res[sid]?.[f.lesson_id]) (res[sid][f.lesson_id].files ||= []).push({ id: f.id, name: f.name, size: f.size });
  }
  for (const s of studentIds) for (const l of lessonIds) {
    const c = res[s][l];
    const done = c.self + c.group;
    c.state =
      c.mastery === 1 ? 'mastered' :
      c.mastery === 0 ? 'struggling' :
      c.total && c.self >= c.total ? 'done_self' :
      c.total && done >= c.total ? 'done_group' :
      done > 0 ? 'partial' :
      c.finished_at ? 'done_self' :
      c.held && ['present', 'late'].includes(c.att) ? 'idle' :
      (c.held && c.att === 'absent') || (c.held && !c.att) ? 'missed' :
      c.cancelled ? 'cancelled' : 'none';
  }
  return res;
}

function courseTree(courseId) {
  const course = get('SELECT * FROM courses WHERE id=?', courseId);
  if (!course) return null;
  course.units = all('SELECT * FROM units WHERE course_id=? ORDER BY position, id', courseId);
  for (const u of course.units) {
    u.lessons = all(`SELECT l.id, l.title, l.position, l.objectives, (SELECT COUNT(*) FROM steps s WHERE s.lesson_id=l.id) steps
      FROM lessons l WHERE unit_id=? ORDER BY position, id`, u.id);
  }
  return course;
}
const lessonIdsOfCourse = courseId => all(`SELECT l.id FROM lessons l JOIN units u ON u.id=l.unit_id WHERE u.course_id=? ORDER BY u.position, u.id, l.position, l.id`, courseId).map(r => r.id);

function canSeeLesson(user, lessonId) {
  if (user.role === 'teacher') return true;
  return !!get(`SELECT 1 FROM lessons l JOIN units u ON u.id=l.unit_id JOIN users me ON me.id=?
    LEFT JOIN classes c ON c.id=me.class_id WHERE l.id=? AND (u.course_id=c.course_id OR u.course_id=me.course_id)`, user.id, lessonId);
}

function saveDataUrl(dataUrl, sub = 'screens') {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(dataUrl || '');
  if (!m) return null;
  const name = `${sub}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(UPLOADS, name), Buffer.from(m[2], 'base64'));
  return '/uploads/' + name;
}

function parseQuestions(text) {
  // Формат:  ? Питання   + правильна   - неправильна   ! пояснення
  const out = []; let q = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim(); if (!line) continue;
    if (line.startsWith('?')) { q = { text: line.slice(1).trim(), options: [], correct: 0, explain: '' }; out.push(q); }
    else if (q && (line.startsWith('+') || line.startsWith('-'))) { if (line[0] === '+') q.correct = q.options.length; q.options.push(line.slice(1).trim()); }
    else if (q && line.startsWith('!')) q.explain = line.slice(1).trim();
  }
  return out.filter(x => x.text && x.options.length >= 2);
}
function questionsToText(qs) {
  return qs.map(q => [`? ${q.text}`, ...JSON.parse(q.options).map((o, i) => `${i === q.correct ? '+' : '-'} ${o}`), q.explain ? `! ${q.explain}` : null].filter(Boolean).join('\n')).join('\n\n');
}

// ======================================================================
// Класи та учні
// ======================================================================
app.get('/api/classes', auth, teacher, h(() => all(`SELECT c.*, co.title course_title,
  (SELECT COUNT(*) FROM users u WHERE u.class_id=c.id AND u.role='student') students,
  (SELECT id FROM sessions s WHERE s.class_id=c.id AND s.status='active' LIMIT 1) active_session
  FROM classes c LEFT JOIN courses co ON co.id=c.course_id ORDER BY c.name`)));
app.post('/api/classes', auth, teacher, h(req => ({ id: run('INSERT INTO classes(name,course_id) VALUES(?,?)', req.body.name, req.body.course_id || null).lastInsertRowid })));
app.put('/api/classes/:id', auth, teacher, h(req => { run('UPDATE classes SET name=?, course_id=? WHERE id=?', req.body.name, req.body.course_id || null, req.params.id); return { ok: true }; }));
app.delete('/api/classes/:id', auth, teacher, h(req => { run('DELETE FROM classes WHERE id=?', req.params.id); return { ok: true }; }));

app.get('/api/classes/:id/students', auth, teacher, h(req => {
  const st = studentsOf(req.params.id);
  const last = Object.fromEntries(all(`SELECT user_id, MAX(at) at FROM login_log GROUP BY user_id`).map(r => [r.user_id, r.at]));
  st.forEach(s => { s.last_login = last[s.id] || null; s.online = online.has(s.id); });
  return st;
}));
// Розпізнати список учнів: текст (скопійований з НЗ / Excel) або файл .xlsx/.xls/.csv
app.post('/api/classes/:id/students/parse', auth, teacher, upload.single('file'), h(req => {
  const keep = req.body.keep_patronymic === true || req.body.keep_patronymic === '1';
  let r;
  if (req.file) {
    try { r = Names.parseFile(fs.readFileSync(req.file.path), origName(req.file), keep); }
    catch (e) { bad('Не вдалося прочитати файл: ' + e.message); }
    finally { try { fs.unlinkSync(req.file.path); } catch {} }
  } else r = Names.parseText(req.body.text, keep);
  const existing = studentsOf(req.params.id).map(s => s.name);
  const { add, skipped } = Names.dedupe(r.names, existing);
  return { names: add, skipped, column: r.column, sheet: r.sheet || null };
}));
app.post('/api/classes/:id/students', auth, teacher, h(req => {
  const raw = String(req.body.names || '').split('\n').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const names = Names.dedupe(raw, studentsOf(req.params.id).map(s => s.name)).add; // без повторів
  return tx(() => names.map(name => {
    const pw = U.genPassword();
    const base = U.translit(name.split(' ')[0]) || 'student';
    let login = base, i = 1;
    while (get('SELECT 1 FROM users WHERE login=?', login)) login = base + (++i);
    const pin = newPin(+req.params.id);
    const id = run("INSERT INTO users(role,name,login,pw_hash,pw_plain,class_id,pin) VALUES('student',?,?,?,?,?,?)", name, login, U.hashPw(pw), pw, req.params.id, pin).lastInsertRowid;
    return { id, name, login, password: pw, pin };
  }));
}));
app.put('/api/students/:id', auth, teacher, h(req => {
  const { name, login, class_id, active } = req.body;
  if ('course_id' in req.body) run("UPDATE users SET course_id=? WHERE id=? AND role='student'", req.body.course_id ? +req.body.course_id : null, req.params.id);
  if (req.body.study_form && STUDY_FORMS[req.body.study_form]) run("UPDATE users SET study_form=? WHERE id=? AND role='student'", req.body.study_form, req.params.id);
  if (login && get('SELECT 1 FROM users WHERE login=? AND id<>?', login, req.params.id)) bad('Такий логін уже існує');
  run("UPDATE users SET name=COALESCE(?,name), login=COALESCE(?,login), class_id=COALESCE(?,class_id), active=COALESCE(?,active) WHERE id=? AND role='student'",
    name ?? null, login ?? null, class_id ?? null, active ?? null, req.params.id);
  const u = get('SELECT id, class_id, pin FROM users WHERE id=?', req.params.id);
  if (u && get("SELECT 1 FROM users WHERE role='student' AND class_id IS ? AND pin=? AND id<>?", u.class_id, u.pin, u.id)) run('UPDATE users SET pin=? WHERE id=?', newPin(u.class_id, u.id), u.id);
  return { ok: true };
}));
app.post('/api/students/:id/reset', auth, teacher, h(req => {
  const pw = U.genPassword();
  run("UPDATE users SET pw_hash=?, pw_plain=? WHERE id=? AND role='student'", U.hashPw(pw), pw, req.params.id);
  dropLogins(+req.params.id);
  return { password: pw };
}));
app.post('/api/students/:id/pin', auth, teacher, h(req => {
  const u = get("SELECT id, class_id FROM users WHERE id=? AND role='student'", req.params.id); if (!u) bad('Учня не знайдено');
  const pin = newPin(u.class_id, u.id);
  run('UPDATE users SET pin=? WHERE id=?', pin, u.id);
  return { pin };
}));
app.delete('/api/students/:id', auth, teacher, h(req => { run("DELETE FROM users WHERE id=? AND role='student'", req.params.id); return { ok: true }; }));

app.get('/api/logins', auth, teacher, h(req => all(`SELECT l.*, u.name, c.name class_name FROM login_log l JOIN users u ON u.id=l.user_id
  LEFT JOIN classes c ON c.id=u.class_id WHERE u.role='student' ${req.query.class_id ? 'AND u.class_id=' + parseInt(req.query.class_id, 10) : ''}
  ${req.query.student_id ? 'AND u.id=' + parseInt(req.query.student_id, 10) : ''} ORDER BY l.id DESC LIMIT 300`)));

// ======================================================================
// Курси, розділи, уроки, кроки, матеріали
// ======================================================================
app.get('/api/courses', auth, teacher, h(() => all(`SELECT c.id, c.title, c.description,
  (SELECT GROUP_CONCAT(name, ', ') FROM classes WHERE course_id=c.id) classes,
  (SELECT COUNT(*) FROM users WHERE role='student' AND course_id=c.id) individual,
  (SELECT GROUP_CONCAT(name, ', ') FROM (SELECT name FROM users WHERE role='student' AND course_id=c.id ORDER BY name LIMIT 6)) individual_names,
  (SELECT COUNT(*) FROM lessons l JOIN units u ON u.id=l.unit_id WHERE u.course_id=c.id) lessons
  FROM courses c ORDER BY c.title`)));
// Копія програми — основа для індивідуальної: прибрати зайві теми, спростити завдання
app.post('/api/courses/:id/copy', auth, teacher, h(req => {
  const src = get('SELECT * FROM courses WHERE id=?', req.params.id); if (!src) bad('Програму не знайдено');
  const title = String(req.body.title || '').trim() || src.title + ' (індивідуальна)';
  const lcols = all('PRAGMA table_info(lessons)').map(c => c.name).filter(n => n !== 'id' && n !== 'unit_id');
  let newId;
  tx(() => {
    newId = run('INSERT INTO courses(title,description,criteria) VALUES(?,?,?)', title, src.description, src.criteria).lastInsertRowid;
    for (const u of all('SELECT * FROM units WHERE course_id=? ORDER BY position, id', src.id)) {
      const uid = run('INSERT INTO units(course_id,position,title,goal,why) VALUES(?,?,?,?,?)', newId, u.position, u.title, u.goal, u.why).lastInsertRowid;
      for (const l of all('SELECT * FROM lessons WHERE unit_id=? ORDER BY position, id', u.id)) {
        const lid = run(`INSERT INTO lessons(unit_id,${lcols.join(',')}) VALUES(?,${lcols.map(() => '?').join(',')})`, uid, ...lcols.map(c => l[c])).lastInsertRowid;
        for (const s of stepsOf(l.id)) run('INSERT INTO steps(lesson_id,position,text) VALUES(?,?,?)', lid, s.position, s.text);
        for (const q of all('SELECT * FROM questions WHERE lesson_id=?', l.id)) run('INSERT INTO questions(lesson_id,text,options,correct,explain) VALUES(?,?,?,?,?)', lid, q.text, q.options, q.correct, q.explain);
        // файли спільні (той самий файл на диску) — видалення матеріалу в копії файл не видаляє
        for (const m of all('SELECT * FROM materials WHERE lesson_id=?', l.id)) run('INSERT INTO materials(lesson_id,kind,title,filename,url,mime,view_url) VALUES(?,?,?,?,?,?,?)', lid, m.kind, m.title, m.filename, m.url, m.mime, m.view_url || null);
      }
    }
  });
  return { id: newId, title };
}));
app.get('/api/courses/:id', auth, h(req => {
  if (req.user.role !== 'teacher' && +req.params.id !== courseIdOf(req.user.id) && !get('SELECT 1 FROM classes WHERE id=? AND course_id=?', req.user.class_id, req.params.id)) bad('Немає доступу');
  return courseTree(req.params.id);
}));
app.post('/api/courses', auth, teacher, h(req => ({ id: run('INSERT INTO courses(title,description,criteria) VALUES(?,?,?)', req.body.title, req.body.description || '', req.body.criteria || '').lastInsertRowid })));
app.put('/api/courses/:id', auth, teacher, h(req => { run('UPDATE courses SET title=?, description=?, criteria=? WHERE id=?', req.body.title, req.body.description || '', req.body.criteria || '', req.params.id); return { ok: true }; }));
app.delete('/api/courses/:id', auth, teacher, h(req => { run('DELETE FROM courses WHERE id=?', req.params.id); return { ok: true }; }));

app.post('/api/units', auth, teacher, h(req => {
  const pos = (get('SELECT MAX(position) m FROM units WHERE course_id=?', req.body.course_id).m || 0) + 1;
  return { id: run('INSERT INTO units(course_id,position,title,goal,why) VALUES(?,?,?,?,?)', req.body.course_id, pos, req.body.title, req.body.goal || '', req.body.why || '').lastInsertRowid };
}));
app.put('/api/units/:id', auth, teacher, h(req => {
  const b = req.body;
  run('UPDATE units SET title=COALESCE(?,title), goal=COALESCE(?,goal), why=COALESCE(?,why), position=COALESCE(?,position) WHERE id=?', b.title ?? null, b.goal ?? null, b.why ?? null, b.position ?? null, req.params.id);
  return { ok: true };
}));
app.delete('/api/units/:id', auth, teacher, h(req => { run('DELETE FROM units WHERE id=?', req.params.id); return { ok: true }; }));

app.post('/api/lessons', auth, teacher, h(req => {
  const pos = (get('SELECT MAX(position) m FROM lessons WHERE unit_id=?', req.body.unit_id).m || 0) + 1;
  return { id: run('INSERT INTO lessons(unit_id,position,title) VALUES(?,?,?)', req.body.unit_id, pos, req.body.title || 'Новий урок').lastInsertRowid };
}));
app.get('/api/lessons/:id', auth, h(req => {
  const id = +req.params.id;
  if (!canSeeLesson(req.user, id)) bad('Немає доступу');
  const l = get('SELECT l.*, u.title unit_title, u.course_id, u.goal unit_goal, u.why unit_why FROM lessons l JOIN units u ON u.id=l.unit_id WHERE l.id=?', id);
  if (!l) bad('Урок не знайдено');
  l.steps = stepsOf(id);
  const ex = Object.fromEntries(all(`SELECT step_id, COUNT(*) n FROM explanations WHERE step_id IN (SELECT id FROM steps WHERE lesson_id=?) GROUP BY step_id`, id).map(r => [r.step_id, r.n]));
  l.steps.forEach(s => { s.explanations = ex[s.id] || 0; });
  l.materials = all('SELECT * FROM materials WHERE lesson_id=? ORDER BY id', id);
  if (req.user.role === 'teacher') {
    l.questions_text = questionsToText(all('SELECT * FROM questions WHERE lesson_id=?', id));
  } else {
    const me = req.user.id;
    const prog = Object.fromEntries(all('SELECT * FROM progress WHERE student_id=? AND step_id IN (SELECT id FROM steps WHERE lesson_id=?)', me, id).map(p => [p.step_id, p]));
    l.steps.forEach(s => { s.done = prog[s.id] || null; });
    l.my = get('SELECT finished_at, self_assess, reflection, mastery FROM lesson_status WHERE student_id=? AND lesson_id=?', me, id) || {};
    l.notes_read = get('SELECT read_at FROM notes_read WHERE student_id=? AND lesson_id=?', me, id)?.read_at || null;
    l.check = all('SELECT id, text, options FROM questions WHERE lesson_id=? ORDER BY id', id).map(q => ({ id: q.id, text: q.text, options: JSON.parse(q.options) }));
    l.homework_list = all('SELECT h.*, (SELECT id FROM submissions s WHERE s.homework_id=h.id AND s.student_id=?) submitted FROM homework h WHERE class_id=? AND lesson_id=?', me, req.user.class_id, id);
    const sess = activeSession(req.user.class_id);
    if (sess && sess.lesson_id === id && req.pc) {
      l.session = { id: sess.id, mode: sess.mode, pc: req.pc };
      l.group = all(`SELECT u.id, u.name, s.role FROM seating s JOIN users u ON u.id=s.student_id WHERE s.session_id=? AND s.computer_no=?`, sess.id, req.pc);
    }
    l.place = sess && sess.lesson_id === id && req.pc ? 'class' : 'home';
    l.workfiles = l.materials.filter(m => m.kind === 'workfile');
    l.worklinks = l.materials.filter(m => m.kind === 'worklink');
    l.notes_files = l.materials.filter(m => m.kind === 'notes');
    l.materials = l.materials.filter(m => m.kind !== 'workfile' && m.kind !== 'worklink' && m.kind !== 'notes');
    // правило ШІ: на уроці в класі — як вирішив вчитель зараз, вдома — як у налаштуваннях уроку
    l.ai = AI.norm(sess && sess.lesson_id === id ? aiPolicyOf(sess) : l.ai_policy);
    l.ai_info = AI.LEVELS[l.ai];
    l.ai_services = l.ai === 'deny' ? [] : aiServices();
    l.my_files = filesFor(me, id);
    const last = get('SELECT id FROM sessions WHERE class_id=? AND lesson_id=? ORDER BY id DESC LIMIT 1', req.user.class_id, id);
    l.violations = last ? Violations.mine(me, last.id) : [];
    // посилання від вчителя: поточний урок + останні уроки цього класу з цією темою
    l.links = all(`SELECT k.id, k.url, k.title, k.lock, k.created_at FROM session_links k JOIN sessions x ON x.id=k.session_id
      WHERE x.class_id=? AND x.lesson_id=? ORDER BY k.id DESC LIMIT 10`, req.user.class_id, id);
  }
  return l;
}));
app.put('/api/lessons/:id', auth, teacher, h(req => {
  const b = req.body, id = +req.params.id;
  tx(() => {
    run(`UPDATE lessons SET title=?, objectives=?, why=?, success_criteria=?, theory=?, homework=?, unit_id=COALESCE(?,unit_id), position=COALESCE(?,position) WHERE id=?`,
      b.title, b.objectives || '', b.why || '', b.success_criteria || '', b.theory || '', b.homework || '', b.unit_id ?? null, b.position ?? null, id);
    if (b.ai_policy) run('UPDATE lessons SET ai_policy=? WHERE id=?', AI.norm(b.ai_policy), id);
    if (Array.isArray(b.steps)) {
      // зберігаємо id наявних кроків, щоб не втратити прогрес і пояснення
      const keep = new Set();
      b.steps.forEach((s, i) => {
        if (!String(s.text || '').trim()) return;
        if (s.id && get('SELECT 1 FROM steps WHERE id=? AND lesson_id=?', s.id, id)) { run('UPDATE steps SET text=?, position=? WHERE id=?', s.text, i + 1, s.id); keep.add(+s.id); }
        else keep.add(Number(run('INSERT INTO steps(lesson_id,position,text) VALUES(?,?,?)', id, i + 1, s.text).lastInsertRowid));
      });
      for (const s of stepsOf(id)) if (!keep.has(s.id)) run('DELETE FROM steps WHERE id=?', s.id);
    }
    if (typeof b.questions_text === 'string') {
      const qs = parseQuestions(b.questions_text);
      const old = all('SELECT * FROM questions WHERE lesson_id=? ORDER BY id', id);
      qs.forEach((q, i) => {
        if (old[i]) run('UPDATE questions SET text=?, options=?, correct=?, explain=? WHERE id=?', q.text, JSON.stringify(q.options), q.correct, q.explain, old[i].id);
        else run('INSERT INTO questions(lesson_id,text,options,correct,explain) VALUES(?,?,?,?,?)', id, q.text, JSON.stringify(q.options), q.correct, q.explain);
      });
      old.slice(qs.length).forEach(o => run('DELETE FROM questions WHERE id=?', o.id));
    }
  });
  return { ok: true };
}));
app.delete('/api/lessons/:id', auth, teacher, h(req => { run('DELETE FROM lessons WHERE id=?', req.params.id); return { ok: true }; }));

// ---------- Файли конспекту: Word, PDF, презентації ----------
// Учні переглядають їх у браузері: PDF — сторінками, Word — як веб-сторінку,
// презентації — PDF-версією (якщо на сервері є LibreOffice) або текстом і картинками слайдів.
const NOTES_EXT = /\.(pdf|docx?|odt|rtf|pptx?|ppsx?|odp|txt|md)$/i;
function findSoffice() {
  const c = [process.env.SOFFICE, 'C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    '/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/lib/libreoffice/program/soffice', '/opt/libreoffice/program/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'];
  return c.find(p => p && fs.existsSync(p)) || null;
}
function toPdf(file) {
  const soffice = findSoffice(); if (!soffice) return Promise.resolve(null);
  const out = path.join(DATA_DIR, 'convert-' + crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(out, { recursive: true });
  const profile = 'file:///' + path.join(DATA_DIR, 'lo-profile').replace(/\\/g, '/').replace(/^\//, '');
  return new Promise(resolve => {
    require('child_process').execFile(soffice, ['-env:UserInstallation=' + profile, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', out, file], { timeout: 180000, windowsHide: true }, () => {
      try {
        const pdf = fs.readdirSync(out).find(n => /\.pdf$/i.test(n));
        if (!pdf) return resolve(null);
        const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.pdf`;
        fs.renameSync(path.join(out, pdf), path.join(UPLOADS, name));
        resolve('/uploads/' + name);
      } catch { resolve(null); } finally { fs.rm(out, { recursive: true, force: true }, () => {}); }
    });
  });
}
// Презентація без LibreOffice: текст і картинки кожного слайда (PPTX — це ZIP з XML)
async function pptxToHtml(file) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const slides = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => +a.match(/(\d+)\.xml/)[1] - +b.match(/(\d+)\.xml/)[1]);
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const unx = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  let html = '';
  for (const [i, sl] of slides.entries()) {
    const xml = await zip.file(sl).async('string');
    const rels = await zip.file(sl.replace('slides/', 'slides/_rels/') + '.rels')?.async('string') || '';
    const relMap = Object.fromEntries([...rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map(m => [m[1], m[2]]));
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map(p => [...p[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(t => unx(t[1])).join('')).filter(t => t.trim());
    const imgs = [];
    for (const m of xml.matchAll(/r:embed="([^"]+)"/g)) {
      const target = relMap[m[1]]; if (!target || !/\.(png|jpe?g|gif|bmp|svg)$/i.test(target)) continue;
      const p = path.posix.normalize(path.posix.join('ppt/slides', target));
      const f = zip.file(p); if (!f) continue;
      const ext = p.split('.').pop().toLowerCase().replace('jpg', 'jpeg');
      imgs.push(`<img src="data:image/${ext === 'svg' ? 'svg+xml' : ext};base64,${await f.async('base64')}">`);
    }
    html += `<section class="slide"><div class="sn">Слайд ${i + 1}</div>${paras.map((t, k) => k === 0 ? `<h2>${esc(t)}</h2>` : `<p>${esc(t)}</p>`).join('')}${imgs.join('')}</section>`;
  }
  return html || '<p><i>У презентації не знайдено тексту.</i></p>';
}
app.post('/api/lessons/:id/notes-file', auth, teacher, upload.single('file'), async (req, res) => {
  const f = req.file;
  try {
    if (!f) throw new Error('Файл не отримано');
    const name = origName(f);
    if (!NOTES_EXT.test(name)) { fs.unlinkSync(f.path); throw new Error('Конспект: Word (.docx), PDF, презентація (.pptx, .odp) або текст'); }
    let view = null, converted = false;
    if (/\.(pptx?|ppsx?|odp|doc|odt|rtf)$/i.test(name)) { view = await toPdf(f.path); converted = !!view; }
    const id = run('INSERT INTO materials(lesson_id,kind,title,filename,url,mime,view_url) VALUES(?,?,?,?,?,?,?)', req.params.id, 'notes', req.body.title || name, f.filename, '/uploads/' + f.filename, f.mimetype, view).lastInsertRowid;
    res.json({ id, converted, soffice: !!findSoffice() });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Перегляд файлу конспекту (для учня й вчителя)
app.get('/api/materials/:id/view', auth, async (req, res) => {
  try {
    const m = get('SELECT * FROM materials WHERE id=?', req.params.id);
    if (!m || !canSeeLesson(req.user, m.lesson_id)) return res.status(404).send('Не знайдено');
    const file = m.filename ? path.join(UPLOADS, m.filename) : null;
    if (!file || !fs.existsSync(file)) return res.status(404).send('Файл не знайдено');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    const page = body => `<!doctype html><meta charset="utf-8"><style>body{font:16px/1.6 system-ui,"Segoe UI",sans-serif;max-width:900px;margin:20px auto;padding:0 22px;color:#1d2433}
      h1,h2,h3{line-height:1.25} table{border-collapse:collapse;margin:10px 0}td,th{border:1px solid #ccd;padding:4px 8px}img{max-width:100%;height:auto}
      .slide{border:1px solid #dfe3ee;border-radius:12px;padding:14px 20px;margin:0 0 18px;box-shadow:0 2px 8px rgba(0,0,0,.05)} .slide h2{margin-top:4px}
      .sn{font-size:12px;color:#868e96;text-transform:uppercase;letter-spacing:.05em} pre{white-space:pre-wrap;background:#f6f8fd;padding:14px;border-radius:8px}</style>${body}`;
    const name = m.title || m.filename;
    if (/\.docx$/i.test(m.filename)) {
      const { value } = await require('mammoth').convertToHtml({ path: file });
      return res.type('html').send(page(value || '<p><i>Документ порожній</i></p>'));
    }
    if (/\.pptx$/i.test(m.filename)) return res.type('html').send(page(await pptxToHtml(file)));
    if (/\.(txt|md)$/i.test(m.filename)) return res.type('html').send(page(`<pre>${fs.readFileSync(file, 'utf8').slice(0, 500000).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre>`));
    res.type('html').send(page(`<p>Файл «${String(name).replace(/[<>&]/g, '')}» не можна показати в браузері. Завантажте його й відкрийте в програмі.</p>`));
  } catch (e) { res.status(500).send(e.message); }
});

// Учень позначив конспект як прочитаний (для самостійного навчання вдома вчитель бачить, хто опрацював теорію)
app.post('/api/lessons/:id/notes-read', auth, h(req => {
  if (req.user.role !== 'student' || !canSeeLesson(req.user, +req.params.id)) bad('Немає доступу');
  if (req.body.read === false) run('DELETE FROM notes_read WHERE student_id=? AND lesson_id=?', req.user.id, req.params.id);
  else run('INSERT OR IGNORE INTO notes_read(student_id,lesson_id) VALUES(?,?)', req.user.id, req.params.id);
  return { ok: true };
}));
// Конспект з Word (.docx): заголовки, списки, жирний/курсив, таблиці й картинки → Markdown
app.post('/api/lessons/:id/import-notes', auth, teacher, upload.single('file'), async (req, res) => {
  const f = req.file;
  try {
    if (!f) throw new Error('Файл не отримано');
    let mdText;
    if (/\.docx$/i.test(origName(f))) {
      const mammoth = require('mammoth');
      const { value: html } = await mammoth.convertToHtml({ path: f.path }, {
        convertImage: mammoth.images.imgElement(async image => {
          const buf = await image.read();
          const ext = ((image.contentType || 'image/png').split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '').slice(0, 5) || 'png';
          const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
          fs.writeFileSync(path.join(UPLOADS, name), buf);
          return { src: '/uploads/' + name };
        }),
      });
      mdText = htmlToMd(html);
    } else if (/\.(txt|md)$/i.test(origName(f))) {
      mdText = fs.readFileSync(f.path, 'utf8');
    } else throw new Error('Підтримуються файли Word (.docx), .txt і .md');
    res.json({ markdown: mdText.trim() });
  } catch (e) { res.status(400).json({ error: e.message }); }
  finally { if (f && !/\.docx$/i.test(origName(f))) { try { fs.unlinkSync(f.path); } catch {} } }
});
function htmlToMd(html) {
  const ent = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const inline = s => ent(s.replace(/<img[^>]*src="([^"]+)"[^>]*>/g, '![]($1)')
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/g, '**$2**').replace(/<(em|i)>([\s\S]*?)<\/\1>/g, '*$2*')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)').replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    .replace(/\*\*\s*\*\*/g, '');
  const out = [];
  // таблиці — окремо
  html = html.replace(/<table[\s\S]*?<\/table>/g, t => {
    const rows = [...t.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(r => [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(c => inline(c[1]).replace(/\|/g, '/')));
    if (!rows.length) return '';
    const w = Math.max(...rows.map(r => r.length));
    const line = r => '| ' + Array.from({ length: w }, (_, i) => r[i] || '').join(' | ') + ' |';
    return `<p>@@TABLE${Buffer.from([line(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(line)].join('\n')).toString('base64')}@@</p>`;
  });
  for (const m of html.matchAll(/<(h[1-6]|p|li)[^>]*>([\s\S]*?)<\/\1>|<(ol|ul)>|<\/(ol|ul)>/g)) {
    if (m[3]) { out.push({ list: m[3] }); continue; }
    if (m[4]) { out.push({ endlist: true }); continue; }
    const tag = m[1], raw = m[2];
    const tb = /^@@TABLE([A-Za-z0-9+/=]+)@@$/.exec(raw.trim());
    if (tb) { out.push({ text: Buffer.from(tb[1], 'base64').toString(), block: true }); continue; }
    const t = inline(raw); if (!t) continue;
    if (tag[0] === 'h') out.push({ text: '#'.repeat(Math.min(4, +tag[1] + 1)) + ' ' + t.replace(/\*\*/g, ''), block: true });
    else if (tag === 'li') out.push({ li: t });
    else out.push({ text: t, block: true });
  }
  const lines = []; const stack = []; const num = [];
  for (const o of out) {
    if (o.list) { stack.push(o.list); num.push(0); continue; }
    if (o.endlist) { stack.pop(); num.pop(); if (!stack.length) lines.push(''); continue; }
    if (o.li) { const d = stack.length - 1; num[d] = (num[d] || 0) + 1; lines.push('  '.repeat(Math.max(0, d)) + (stack[d] === 'ol' ? num[d] + '. ' : '- ') + o.li); continue; }
    lines.push(o.text, '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

// Імпорт інструкційної картки з DOCX: кожен пункт списку / абзац = крок
app.post('/api/lessons/:id/import', auth, teacher, upload.single('file'), async (req, res) => {
  try {
    const mammoth = require('mammoth');
    const f = req.file; if (!f) throw new Error('Файл не отримано');
    let steps = [];
    if (/\.docx$/i.test(origName(f))) {
      // картинки з картки зберігаємо й прив'язуємо до кроків
      const { value: html } = await mammoth.convertToHtml({ path: f.path }, {
        convertImage: mammoth.images.imgElement(async image => {
          const buf = await image.read();
          const ext = ((image.contentType || 'image/png').split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '').slice(0, 5) || 'png';
          const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
          fs.writeFileSync(path.join(UPLOADS, name), buf);
          return { src: '/uploads/' + name };
        }),
      });
      const clean = x => x.replace(/<img[^>]*src="([^"]+)"[^>]*>/g, '\n![]($1)\n')
        .replace(/<strong>([\s\S]*?)<\/strong>/g, '**$1**').replace(/<em>([\s\S]*?)<\/em>/g, '*$1*')
        .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
      const blocks = [...html.matchAll(/<(li|p)>([\s\S]*?)<\/\1>/g)].map(m => ({ tag: m[1], text: clean(m[2]) })).filter(b => b.text);
      const hasList = blocks.filter(b => b.tag === 'li').length >= 2;
      const onlyImg = t => !t.replace(/!\[\]\([^)]*\)/g, '').trim();
      for (const b of blocks) {
        if (onlyImg(b.text)) { if (steps.length) steps[steps.length - 1] += '\n' + b.text; continue; } // картинка під кроком
        if (!hasList || b.tag === 'li') steps.push(b.text);
      }
    } else {
      steps = fs.readFileSync(f.path, 'utf8').split('\n').map(s => s.trim()).filter(Boolean);
    }
    steps = steps.map(s => s.replace(/^(\d+[.)]|[-•*])\s*/, ''));
    // зберігаємо оригінал як матеріал "інструкційна картка"
    run('INSERT INTO materials(lesson_id,kind,title,filename,url,mime) VALUES(?,?,?,?,?,?)', req.params.id, 'card', origName(f), f.filename, '/uploads/' + f.filename, f.mimetype);
    res.json({ steps });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/lessons/:id/materials', auth, teacher, upload.single('file'), h(req => {
  const b = req.body, f = req.file;
  if (f) {
    const name = origName(f);
    if (b.kind === 'workfile') run("DELETE FROM materials WHERE lesson_id=? AND kind='workfile' AND title=?", req.params.id, b.title || name);
    const kind = b.kind || (/pdf$/i.test(name) ? 'presentation' : f.mimetype.startsWith('video') ? 'video' : f.mimetype.startsWith('image') ? 'image' : 'file');
    return { id: run('INSERT INTO materials(lesson_id,kind,title,filename,url,mime) VALUES(?,?,?,?,?,?)', req.params.id, kind, b.title || name, f.filename, '/uploads/' + f.filename, f.mimetype).lastInsertRowid };
  }
  if (!b.url) bad('Додайте файл або посилання');
  return { id: run('INSERT INTO materials(lesson_id,kind,title,url) VALUES(?,?,?,?)', req.params.id, b.kind || 'link', b.title || b.url, b.url).lastInsertRowid };
}));
app.delete('/api/materials/:id', auth, teacher, h(req => { run('DELETE FROM materials WHERE id=?', req.params.id); return { ok: true }; }));
app.post('/api/upload-image', auth, teacher, upload.single('file'), h(req => ({ url: '/uploads/' + req.file.filename })));
// Зображення або відео до кроку інструкційної картки
app.post('/api/upload-media', auth, teacher, upload.single('file'), h(req => {
  const f = req.file; if (!f) bad('Файл не отримано');
  if (!/^(image|video)\//.test(f.mimetype)) { fs.unlinkSync(f.path); bad('Можна завантажити лише зображення або відео'); }
  return { url: '/uploads/' + f.filename, kind: f.mimetype.startsWith('video') ? 'video' : 'image' };
}));

// ======================================================================
// Заняття (урок у класі): старт, режими, відвідування, розсадка
// ======================================================================
app.get('/api/sessions', auth, teacher, h(req => all(`SELECT s.*, l.title lesson_title, c.name class_name,
  (SELECT COUNT(*) FROM attendance a WHERE a.session_id=s.id AND a.status<>'absent') present
  FROM sessions s LEFT JOIN lessons l ON l.id=s.lesson_id JOIN classes c ON c.id=s.class_id
  ${req.query.class_id ? 'WHERE s.class_id=' + parseInt(req.query.class_id, 10) : ''} ORDER BY s.date DESC, s.id DESC LIMIT 200`)));

app.post('/api/sessions', auth, teacher, h(req => {
  const { class_id, lesson_id } = req.body;
  const computers = parseInt(req.body.computers, 10);
  if (!(computers >= 1 && computers <= 60)) bad("Вкажіть, скільки комп'ютерів працює на цьому уроці (1–60)");
  setSetting('computers', computers); // запам'ятовуємо як підказку для наступного разу
  // Комп'ютерний клас один — завершуємо інші активні заняття
  // (кіоски при цьому не закриваємо — вони потрібні вже для нового уроку)
  clearTimeout(kioskCloseTimer);
  for (const s of all("SELECT id FROM sessions WHERE status='active'")) endSession(s.id, false, true);
  const id = run("INSERT INTO sessions(class_id,lesson_id,date,status,mode,computers) VALUES(?,?,?,'active','work',?)", class_id, lesson_id, U.today(), computers).lastInsertRowid;
  const lesson = get('SELECT title FROM lessons WHERE id=?', lesson_id);
  io.to('class:' + class_id).emit('session', { id, lesson_id, mode: 'work', title: lesson?.title });
  io.to('devices').emit('lab:mode', { mode: 'work', session_id: id });
  tvFrame = null; io.to('tvs').emit('tv:refresh');
  // Кіоски, що стартували заблокованими (автозапуск в обліковому записі учня), розблоковуються на початку уроку
  if (setting('unlock_on_start', true)) {
    run('UPDATE devices SET locked=0');
    io.to('devices').emit('device:unlock');
  }
  return { id };
}));
let kioskCloseTimer = null;
function endSession(id, closeSessions = false, nextStarts = false) {
  const s = get('SELECT * FROM sessions WHERE id=?', id); if (!s || s.status !== 'active') return;
  if (closeSessions) {
    // Учні на ПК класу зберігають роботу (файли з робочої папки) і виходять; прогрес кроків уже на сервері.
    io.to('class:' + s.class_id).emit('lesson:end', { session_id: s.id, close: true });
    // Сесії, відкриті з ПК класу, перестають діяти (через 10 с — щоб учні встигли надіслати файли)
    // Час — момент завершення уроку: хто за ці 10 с уже ввійшов на наступний урок, лишається в системі
    const endedAt = Math.floor(Date.now() / 1000);
    setTimeout(() => run("UPDATE users SET pc_logout_at=? WHERE role='student' AND class_id=?", endedAt, s.class_id), 10000);
  }
  run("UPDATE sessions SET status='done', mode='work', ended_at=CURRENT_TIMESTAMP WHERE id=?", id);
  // хто не відмічений — відсутній
  for (const st of studentsOf(s.class_id)) run("INSERT OR IGNORE INTO attendance(session_id,student_id,status) VALUES(?,?,'absent')", id, st.id);
  io.to('class:' + s.class_id).emit('session', null);
  io.to('devices').emit('lab:mode', { mode: 'none' });
  tvFrame = null; io.to('tvs').emit('tv:refresh');
  // кіоски закриваються/блокуються трохи пізніше, щоб учні встигли зберегти роботу
  clearTimeout(kioskCloseTimer);
  if (nextStarts) return;
  if (closeSessions) kioskCloseTimer = setTimeout(closeKiosksAfterLesson, 8000); else closeKiosksAfterLesson();
}
// Кіоск запускається вручну (через Veyon) — після уроку закриваємо його на всіх ПК, щоб звільнити їх для інших вчителів
function closeKiosksAfterLesson() {
  if (!setting('close_kiosk_on_end', true)) return;
  if (get("SELECT 1 FROM sessions WHERE status='active'")) return;   // уже почався наступний урок
  for (const id of deviceSockets.keys()) expectedExit.add(id);
  io.to('devices').emit('device:exit', { reason: 'lesson-end' }); // кіоски з автозапуску лише блокуються
}
// Забутий урок завершується сам через 4 години: інакше кіоски лишаються відкритими, а автооновлення й прибирання не працюють
const FORGOTTEN_HOURS = 4;
function endForgotten() {
  for (const s of all(`SELECT s.id, c.name FROM sessions s JOIN classes c ON c.id=s.class_id WHERE s.status='active' AND s.started_at < datetime('now', '-${FORGOTTEN_HOURS} hours')`)) {
    endSession(s.id, true);
    notifyTeachers(`🏁 Урок (${s.name}) завершено автоматично: він тривав понад ${FORGOTTEN_HOURS} години`, `#/live/${s.id}`);
  }
}
setTimeout(endForgotten, 15000).unref(); setInterval(endForgotten, 5 * 60000).unref();
app.post('/api/sessions/:id/end', auth, teacher, h(req => { endSession(+req.params.id, req.body.close_sessions !== false); return { ok: true }; }));
// Урок зірвано/не відбувся (повітряна тривога тощо) — фіксуємо, прогрес не втрачається
app.post('/api/sessions/:id/cancel', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  run("UPDATE sessions SET status='cancelled', cancel_reason=?, mode='work', ended_at=CURRENT_TIMESTAMP WHERE id=?", req.body.reason || 'Повітряна тривога', s.id);
  io.to('class:' + s.class_id).emit('session', null);
  tvFrame = null; io.to('tvs').emit('tv:refresh');
  io.to('devices').emit('lab:mode', { mode: 'none' });
  closeKiosksAfterLesson();
  for (const st of studentsOf(s.class_id)) notifyStudent(st.id, `Урок «${get('SELECT title FROM lessons WHERE id=?', s.lesson_id)?.title}» не завершено (${req.body.reason || 'тривога'}). Можна виконати вдома — прогрес збережено.`, `#/lesson/${s.lesson_id}`);
  return { ok: true };
}));
app.post('/api/sessions/missed', auth, teacher, h(req => {
  const { class_id, lesson_id, date, reason } = req.body;
  return { id: run("INSERT INTO sessions(class_id,lesson_id,date,status,cancel_reason) VALUES(?,?,?,'cancelled',?)", class_id, lesson_id, date || U.today(), reason || 'Повітряна тривога').lastInsertRowid };
}));
// Помилковий запис учитель може прибрати
app.delete('/api/violations/:id', auth, teacher, h(req => {
  const v = Violations.remove(+req.params.id);
  if (v) { io.to('teacher').emit('live:changed', {}); for (const id of v.students) io.to('user:' + id).emit('violation:removed', { id: v.id }); }
  return { ok: true };
}));
app.delete('/api/sessions/:id', auth, teacher, h(req => { run('DELETE FROM sessions WHERE id=?', req.params.id); return { ok: true }; }));

app.get('/api/sessions/:id/live', auth, teacher, h(req => {
  const s = get('SELECT s.*, c.name class_name FROM sessions s JOIN classes c ON c.id=s.class_id WHERE s.id=?', req.params.id);
  if (!s) bad('Заняття не знайдено');
  s.demo = JSON.parse(s.demo || '{}');
  const lesson = s.lesson_id ? get('SELECT id, title, success_criteria FROM lessons WHERE id=?', s.lesson_id) : null;
  if (lesson) { lesson.steps = stepsOf(lesson.id); lesson.materials = all("SELECT * FROM materials WHERE lesson_id=?", lesson.id); }
  const students = studentsOf(s.class_id).map(st => ({ id: st.id, name: st.name }));
  const att = Object.fromEntries(all('SELECT student_id, status FROM attendance WHERE session_id=?', s.id).map(r => [r.student_id, r.status]));
  const seats = Object.fromEntries(all('SELECT * FROM seating WHERE session_id=?', s.id).map(r => [r.student_id, r]));
  const stepIds = lesson ? lesson.steps.map(x => x.id) : [];
  const prog = {};
  if (stepIds.length) for (const p of all(`SELECT student_id, step_id, via FROM progress WHERE step_id IN (${stepIds.join(',')})`)) (prog[p.student_id] ||= []).push(p);
  const fin = Object.fromEntries(lesson ? all('SELECT student_id, finished_at, screenshot, mastery FROM lesson_status WHERE lesson_id=?', lesson.id).map(r => [r.student_id, r]) : []);
  const notes = Object.fromEntries(lesson ? all('SELECT student_id, text, updated_at FROM teacher_notes WHERE lesson_id=?', lesson.id).map(r => [r.student_id, { text: r.text, updated_at: r.updated_at }]) : []);
  for (const st of students) {
    st.att = att[st.id] || null; st.seat = seats[st.id] || null;
    st.online = online.has(st.id) ? [...online.get(st.id).values()].map(v => v.pc).filter(Boolean) : null;
    st.steps = (prog[st.id] || []).map(p => ({ step_id: p.step_id, via: p.via }));
    st.finished = fin[st.id] || null;
    st.focusLost = focusAlerts.get(st.id) || null;
    st.note = notes[st.id] || null;
  }
  const help = all(`SELECT h.*, u.name, st.text step_text, st.position step_pos FROM help_requests h JOIN users u ON u.id=h.student_id
    JOIN steps st ON st.id=h.step_id WHERE h.session_id=? ORDER BY h.status='open' DESC, h.id DESC`, s.id);
  for (const r of help) r.existing = explanationsFor(r.step_id, null);
  const finishes = all(`SELECT sb.*, u.name FROM submissions sb JOIN users u ON u.id=sb.student_id WHERE sb.session_id=? AND sb.kind='finish' ORDER BY sb.id DESC`, s.id);
  for (const f of finishes) f.files = all('SELECT id, name, size FROM student_files WHERE submission_id=?', f.id);
  const links = all('SELECT * FROM session_links WHERE session_id=? ORDER BY id DESC', s.id);
  const kiosks = Object.fromEntries(all('SELECT id, computer_no, locked, name FROM devices').map(d => [d.computer_no, { id: d.id, online: deviceSockets.has(d.id), locked: !!d.locked, name: d.name }]));
  s.ai = aiPolicyOf(s);
  return { violations: Violations.ofSession(s.id), session: s, lesson, students, help, finishes, links, kiosks, tvs: get('SELECT COUNT(*) n FROM tvs').n, tvs_online: tvSockets.size, ai_levels: AI.LEVELS, closeKiosk: setting('close_kiosk_on_end', true), computers: s.computers || setting('computers', 10) };
}));

// Змінити кількість комп'ютерів посеред уроку (зламався ПК тощо)
app.put('/api/sessions/:id/computers', auth, teacher, h(req => {
  const n = parseInt(req.body.computers, 10);
  if (!(n >= 1 && n <= 60)) bad('Кількість має бути від 1 до 60');
  run('UPDATE sessions SET computers=? WHERE id=?', n, req.params.id);
  setSetting('computers', n);
  // учні, що сиділи за ПК з номером більше n, стають «не розсадженими»
  const moved = run('DELETE FROM seating WHERE session_id=? AND computer_no>?', req.params.id, n).changes;
  pushSeating(get('SELECT * FROM sessions WHERE id=?', req.params.id));
  return { ok: true, unseated: moved };
}));
app.put('/api/sessions/:id/attendance', auth, teacher, h(req => {
  const { student_id, status } = req.body;
  if (status) run('INSERT INTO attendance(session_id,student_id,status) VALUES(?,?,?) ON CONFLICT(session_id,student_id) DO UPDATE SET status=excluded.status', req.params.id, student_id, status);
  else run('DELETE FROM attendance WHERE session_id=? AND student_id=?', req.params.id, student_id);
  if (status === 'absent') run('DELETE FROM seating WHERE session_id=? AND student_id=?', req.params.id, student_id);
  return { ok: true };
}));
app.post('/api/sessions/:id/attendance/all', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  for (const st of studentsOf(s.class_id)) run("INSERT OR IGNORE INTO attendance(session_id,student_id,status) VALUES(?,?,?)", s.id, st.id, req.body.status || 'present');
  return { ok: true };
}));

app.post('/api/sessions/:id/seating/auto', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  let ids = all("SELECT student_id FROM attendance WHERE session_id=? AND status<>'absent'", s.id).map(r => r.student_id);
  if (!ids.length) ids = studentsOf(s.class_id).map(x => x.id);
  const plan = autoSeat(s.id, ids, s.computers || setting('computers', 10));
  tx(() => {
    run('DELETE FROM seating WHERE session_id=?', s.id);
    for (const p of plan) run('INSERT INTO seating(session_id,student_id,computer_no,role,was_driver) VALUES(?,?,?,?,?)', s.id, p.student_id, p.computer_no, p.role, p.role === 'driver' ? 1 : 0);
  });
  pushSeating(s);
  return plan;
}));
app.put('/api/sessions/:id/seating', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  const { student_id, computer_no, role } = req.body;
  if (!computer_no) run('DELETE FROM seating WHERE session_id=? AND student_id=?', s.id, student_id);
  else run(`INSERT INTO seating(session_id,student_id,computer_no,role,was_driver) VALUES(?,?,?,?,?)
    ON CONFLICT(session_id,student_id) DO UPDATE SET computer_no=excluded.computer_no, role=excluded.role, was_driver=MAX(was_driver,excluded.was_driver)`,
  s.id, student_id, computer_no, role || 'navigator', role === 'driver' ? 1 : 0);
  if (role === 'driver') run("UPDATE seating SET role='navigator' WHERE session_id=? AND computer_no=? AND student_id<>?", s.id, computer_no, student_id);
  pushSeating(s);
  return { ok: true };
}));
// Поміняти ролі водій ↔ штурман за кожним комп'ютером
app.post('/api/sessions/:id/seating/rotate', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  const byPc = {};
  for (const r of all('SELECT * FROM seating WHERE session_id=? ORDER BY student_id', s.id)) (byPc[r.computer_no] ||= []).push(r);
  tx(() => {
    for (const list of Object.values(byPc)) {
      if (list.length < 2) continue;
      const di = Math.max(0, list.findIndex(r => r.role === 'driver'));
      // наступним водієм стає той, хто найменше був за клавіатурою
      const cand = list.filter((r, i) => i !== di).sort((a, b) => a.was_driver - b.was_driver)[0];
      for (const r of list) run('UPDATE seating SET role=?, was_driver=MAX(was_driver,?) WHERE session_id=? AND student_id=?', r === cand ? 'driver' : 'navigator', r === cand ? 1 : 0, s.id, r.student_id);
    }
  });
  pushSeating(s);
  return { ok: true };
}));
function pushSeating(s) {
  for (const r of all('SELECT s.student_id, s.computer_no, s.role FROM seating s WHERE s.session_id=?', s.id)) io.to('user:' + r.student_id).emit('seat', r);
  io.to('class:' + s.class_id).emit('group:changed');
}

app.post('/api/sessions/:id/mode', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  const mode = req.body.mode || 'work';
  const demo = req.body.demo || {};
  run('UPDATE sessions SET mode=?, demo=? WHERE id=?', mode, JSON.stringify(demo), s.id);
  if (mode === 'work') focusAlerts.clear();
  io.to('class:' + s.class_id).emit('mode', { session_id: s.id, mode, demo });
  io.to('devices').emit('lab:mode', { mode, session_id: s.id });
  if (mode !== 'demo') tvFrame = null;
  io.to('tvs').emit('tv:refresh');
  return { ok: true };
}));
// Дозволити / заборонити ШІ прямо під час уроку
app.post('/api/sessions/:id/ai', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  if (!s) bad('Заняття не знайдено');
  const policy = AI.norm(req.body.policy);
  run('UPDATE sessions SET ai_policy=? WHERE id=?', policy, s.id);
  io.to('class:' + s.class_id).emit('ai', { session_id: s.id, policy, info: AI.LEVELS[policy] });
  return { ok: true, policy };
}));
app.get('/api/sessions/:id/demo', auth, h(req => {
  const s = get('SELECT id, class_id, mode, demo FROM sessions WHERE id=?', req.params.id);
  if (!s || (req.user.role !== 'teacher' && s.class_id !== req.user.class_id)) bad('Немає доступу');
  const demo = JSON.parse(s.demo || '{}');
  if (demo.material_id) demo.material = get('SELECT id, kind, title, url, mime FROM materials WHERE id=?', demo.material_id);
  return { mode: s.mode, demo };
}));

// ======================================================================
// Робота учня: кроки, пояснення, завершення
// ======================================================================
app.post('/api/progress', auth, h(req => {
  if (req.user.role !== 'student') bad('Лише для учнів');
  const { step_id, done } = req.body;
  const step = get('SELECT * FROM steps WHERE id=?', step_id);
  if (!step || !canSeeLesson(req.user, step.lesson_id)) bad('Крок не знайдено');
  const sess = activeSession(req.user.class_id);
  const inClass = sess && sess.lesson_id === step.lesson_id && req.pc;
  const group = groupFor(inClass ? sess : null, req.user, req.pc);
  for (const m of group) {
    if (done) {
      const via = group.length === 1 || m.role === 'driver' ? 'self' : 'group';
      run(`INSERT INTO progress(student_id,step_id,session_id,computer_no,via,place,clicked_by) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(student_id,step_id) DO UPDATE SET via=CASE WHEN progress.via='group' AND excluded.via='self' THEN 'self' ELSE progress.via END`,
      m.id, step.id, inClass ? sess.id : null, inClass ? req.pc : null, via, inClass ? 'class' : 'home', req.user.id);
    } else {
      run('DELETE FROM progress WHERE student_id=? AND step_id=?', m.id, step.id);
    }
    if (m.id !== req.user.id) io.to('user:' + m.id).emit('progress', { step_id: step.id, done: !!done });
  }
  io.to('teacher').emit('progress', { session_id: inClass ? sess.id : null, student_ids: group.map(g => g.id), step_id: step.id, done: !!done, pc: req.pc });
  if (!inClass && done) {
    const total = get('SELECT COUNT(*) n FROM steps WHERE lesson_id=?', step.lesson_id).n;
    const mine = get('SELECT COUNT(*) n FROM progress p JOIN steps s ON s.id=p.step_id WHERE p.student_id=? AND s.lesson_id=?', req.user.id, step.lesson_id).n;
    if (total && mine === total) notifyTeachers(`🏠 ${req.user.name}: удома виконано всі кроки уроку «${get('SELECT title FROM lessons WHERE id=?', step.lesson_id).title}»`, `#/student/${req.user.id}`);
  }
  return { ok: true, group: group.length };
}));

function explanationsFor(stepId, me) {
  return all(`SELECT e.id, e.text, e.created_at, COALESCE(AVG(s.value),0) avg, COUNT(s.value) votes
    ${me ? ', (SELECT value FROM stars WHERE explanation_id=e.id AND student_id=' + Number(me) + ') mine' : ''}
    FROM explanations e LEFT JOIN stars s ON s.explanation_id=e.id WHERE e.step_id=? GROUP BY e.id ORDER BY avg DESC, votes DESC, e.id DESC`, stepId);
}
app.get('/api/steps/:id/explanations', auth, h(req => {
  const step = get('SELECT * FROM steps WHERE id=?', req.params.id);
  if (!step || !canSeeLesson(req.user, step.lesson_id)) bad('Немає доступу');
  return { step, explanations: explanationsFor(step.id, req.user.role === 'student' ? req.user.id : null),
    my_requests: req.user.role === 'student' ? all('SELECT * FROM help_requests WHERE student_id=? AND step_id=? ORDER BY id DESC', req.user.id, step.id) : [] };
}));
app.post('/api/explanations/:id/star', auth, h(req => {
  const v = Math.max(1, Math.min(5, parseInt(req.body.value, 10) || 0));
  run('INSERT INTO stars(explanation_id,student_id,value) VALUES(?,?,?) ON CONFLICT(explanation_id,student_id) DO UPDATE SET value=excluded.value', req.params.id, req.user.id, v);
  return { ok: true };
}));
app.post('/api/help', auth, h(req => {
  const { step_id, question } = req.body;
  const step = get('SELECT * FROM steps WHERE id=?', step_id);
  if (!step || !canSeeLesson(req.user, step.lesson_id)) bad('Крок не знайдено');
  if (get("SELECT 1 FROM help_requests WHERE student_id=? AND step_id=? AND status='open'", req.user.id, step_id)) bad('Запит на пояснення до цього кроку вже надіслано — чекай відповіді');
  const sess = activeSession(req.user.class_id);
  const inClass = sess && sess.lesson_id === step.lesson_id;
  const id = run('INSERT INTO help_requests(student_id,step_id,session_id,computer_no,question) VALUES(?,?,?,?,?)', req.user.id, step_id, inClass ? sess.id : null, req.pc, question || '').lastInsertRowid;
  const msg = `🙋 ${req.user.name}${req.pc ? ' (ПК ' + req.pc + ')' : ''}: пояснення до кроку ${step.position}${question ? ' — «' + question + '»' : ''}`;
  io.to('teacher').emit('help:new', { id, session_id: inClass ? sess.id : null });
  notifyTeachers(msg, inClass ? `#/live/${sess.id}` : '#/help');
  return { id };
}));
app.get('/api/help', auth, teacher, h(req => {
  const rows = all(`SELECT h.*, u.name, st.text step_text, st.position step_pos, l.title lesson_title FROM help_requests h
    JOIN users u ON u.id=h.student_id JOIN steps st ON st.id=h.step_id JOIN lessons l ON l.id=st.lesson_id
    ${req.query.all ? '' : "WHERE h.status='open'"} ORDER BY h.id DESC LIMIT 200`);
  for (const r of rows) r.existing = explanationsFor(r.step_id, null);
  return rows;
}));
app.post('/api/help/:id/answer', auth, teacher, h(req => {
  const r = get('SELECT * FROM help_requests WHERE id=?', req.params.id);
  if (!r) bad('Запит не знайдено');
  let exId = req.body.explanation_id;
  if (!exId) {
    if (!String(req.body.text || '').trim()) bad('Напишіть пояснення');
    exId = run('INSERT INTO explanations(step_id,text) VALUES(?,?)', r.step_id, req.body.text.trim()).lastInsertRowid;
  }
  run("UPDATE help_requests SET status='answered', explanation_id=?, answered_at=CURRENT_TIMESTAMP WHERE id=?", exId, r.id);
  // те саме пояснення закриває й інші відкриті запити до цього кроку
  const others = all("SELECT * FROM help_requests WHERE step_id=? AND status='open'", r.step_id);
  for (const o of others) run("UPDATE help_requests SET status='answered', explanation_id=?, answered_at=CURRENT_TIMESTAMP WHERE id=?", exId, o.id);
  const ex = get('SELECT * FROM explanations WHERE id=?', exId);
  for (const sid of [r.student_id, ...others.map(o => o.student_id)]) io.to('user:' + sid).emit('help:answered', { step_id: r.step_id, explanation: ex });
  const st = get('SELECT lesson_id FROM steps WHERE id=?', r.step_id);
  io.emit('explanation:new', { step_id: r.step_id, lesson_id: st.lesson_id });
  return { ok: true, explanation_id: exId, closed: 1 + others.length };
}));
app.post('/api/explanations', auth, teacher, h(req => ({ id: run('INSERT INTO explanations(step_id,text) VALUES(?,?)', req.body.step_id, req.body.text).lastInsertRowid })));
app.put('/api/explanations/:id', auth, teacher, h(req => { run('UPDATE explanations SET text=? WHERE id=?', req.body.text, req.params.id); return { ok: true }; }));
app.delete('/api/explanations/:id', auth, teacher, h(req => { run('DELETE FROM explanations WHERE id=?', req.params.id); return { ok: true }; }));

// "Роботу виконано": скриншот + самооцінювання + рефлексія, сповіщення вчителю
app.post('/api/finish', auth, h(req => {
  if (req.user.role !== 'student') bad('Лише для учнів');
  const { lesson_id, screenshot, self_assess, reflection, file_ids } = req.body;
  if (!canSeeLesson(req.user, lesson_id)) bad('Немає доступу');
  const shot = saveDataUrl(screenshot);
  const sess = activeSession(req.user.class_id);
  const inClass = sess && sess.lesson_id === +lesson_id && req.pc;
  const group = groupFor(inClass ? sess : null, req.user, req.pc);
  for (const m of group) {
    const isMe = m.id === req.user.id;
    run(`INSERT INTO lesson_status(student_id,lesson_id,finished_at,screenshot,self_assess,reflection) VALUES(?,?,CURRENT_TIMESTAMP,?,?,?)
      ON CONFLICT(student_id,lesson_id) DO UPDATE SET finished_at=CURRENT_TIMESTAMP, screenshot=COALESCE(excluded.screenshot,screenshot),
      self_assess=COALESCE(excluded.self_assess,self_assess), reflection=COALESCE(excluded.reflection,reflection)`,
    m.id, lesson_id, shot, isMe ? JSON.stringify(self_assess || null) : null, isMe ? (reflection || null) : null);
  }
  const names = all(`SELECT name FROM users WHERE id IN (${group.map(g => g.id).join(',')})`).map(r => r.name);
  const id = run('INSERT INTO submissions(student_id,lesson_id,session_id,kind,text,file,group_ids) VALUES(?,?,?,?,?,?,?)',
    req.user.id, lesson_id, inClass ? sess.id : null, 'finish', reflection || '', shot, JSON.stringify(group.map(g => g.id))).lastInsertRowid;
  const title = get('SELECT title FROM lessons WHERE id=?', lesson_id).title;
  let nFiles = 0;
  for (const fid of (Array.isArray(file_ids) ? file_ids : [])) nFiles += run('UPDATE student_files SET submission_id=? WHERE id=? AND student_id=?', id, +fid, req.user.id).changes;
  io.to('teacher').emit('finish', { id, session_id: inClass ? sess.id : null, student_ids: group.map(g => g.id) });
  notifyTeachers(`✅ ${req.pc ? 'ПК ' + req.pc + ': ' : '🏠 '}${names.join(', ')}: роботу «${title}» завершено${nFiles ? ` (📎 ${nFiles} файл.)` : ''}`, inClass ? `#/live/${sess.id}` : '#/submissions');
  return { ok: true, screenshot: shot };
}));

// ======================================================================
// Робоча папка учня: файли для роботи (від вчителя) і результати (від учня)
// ======================================================================
const WORK = path.join(UPLOADS, 'work');
function filesFor(studentId, lessonId) {
  return all(`SELECT f.id, f.name, f.size, f.created_at, f.submission_id, u.name author FROM student_files f JOIN users u ON u.id=f.student_id
    WHERE f.lesson_id=? AND (f.student_id=? OR EXISTS (SELECT 1 FROM json_each(COALESCE(f.group_ids,'[]')) WHERE value=?)) ORDER BY f.id`, lessonId, studentId, studentId);
}
// Учень надсилає результати (з кіоску — автоматично з робочої папки, з дому — вручну)
app.post('/api/lessons/:id/my-files', auth, upload.array('files', 40), h(req => {
  if (req.user.role !== 'student') bad('Лише для учнів');
  const lid = +req.params.id;
  if (!canSeeLesson(req.user, lid)) bad('Немає доступу');
  const files = req.files || [];
  if (!files.length) bad('Файли не отримано');
  const sess = activeSession(req.user.class_id);
  const inClass = sess && sess.lesson_id === lid && req.pc;
  const group = groupFor(inClass ? sess : null, req.user, req.pc).map(g => g.id);
  const dir = path.join(WORK, String(lid), String(req.user.id));
  fs.mkdirSync(dir, { recursive: true });
  const ids = [];
  for (const f of files) {
    const name = safeName(origName(f), 120);
    const stored = path.join(dir, path.basename(f.filename));
    fs.renameSync(f.path, stored);
    // той самий файл надіслано повторно — замінюємо попередню версію (якщо ще не здана)
    for (const old of all('SELECT id, stored FROM student_files WHERE student_id=? AND lesson_id=? AND name=? AND submission_id IS NULL', req.user.id, lid, name)) {
      try { fs.unlinkSync(old.stored); } catch {}
      run('DELETE FROM student_files WHERE id=?', old.id);
    }
    ids.push(Number(run('INSERT INTO student_files(student_id,lesson_id,session_id,name,stored,size,group_ids) VALUES(?,?,?,?,?,?,?)',
      req.user.id, lid, inClass ? sess.id : null, name, stored, f.size, JSON.stringify(group)).lastInsertRowid));
  }
  if (!req.body.finishing && !req.body.quiet) {
    const title = get('SELECT title FROM lessons WHERE id=?', lid).title;
    notifyTeachers(`📎 ${req.pc ? 'ПК ' + req.pc + ': ' : '🏠 '}${req.user.name}: надіслано файлів — ${files.length} — «${title}»`, inClass ? `#/live/${sess.id}` : '#/submissions');
  }
  io.to('teacher').emit('live:changed', {});
  return { ids, files: filesFor(req.user.id, lid) };
}));
app.delete('/api/my-files/:id', auth, h(req => {
  const f = get('SELECT * FROM student_files WHERE id=? AND student_id=? AND submission_id IS NULL', req.params.id, req.user.id);
  if (!f) bad('Файл уже здано — видалити не можна');
  try { fs.unlinkSync(f.stored); } catch {}
  run('DELETE FROM student_files WHERE id=?', f.id);
  return { ok: true };
}));
// Завантаження файлу результату: вчитель, автор або учасник його групи
app.get('/api/files/:id', auth, (req, res) => {
  const f = get('SELECT * FROM student_files WHERE id=?', req.params.id);
  const allowed = f && (req.user.role === 'teacher' || f.student_id === req.user.id || JSON.parse(f.group_ids || '[]').includes(req.user.id));
  if (!allowed) return res.status(404).json({ error: 'Файл не знайдено' });
  res.setHeader('Content-Disposition', `${req.query.view && Sec.canInline(f.name) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.sendFile(f.stored);
});
// ======================================================================
// Папка учня для вчителя: копія Документи/InfoKlas/<Учень> на сервері (синхронізує кіоск)
// ======================================================================
app.get('/api/students/:id/folder', auth, teacher, h(req => {
  const st = get("SELECT id, name, class_id FROM users WHERE id=? AND role='student'", req.params.id);
  if (!st) bad('Учня не знайдено');
  const cls = get('SELECT * FROM classes WHERE id=?', st.class_id);
  const rows = all(`SELECT f.id, f.name, f.size, f.created_at, f.submission_id, f.lesson_id, f.student_id, u.name author, l.title lesson_title
    FROM student_files f JOIN users u ON u.id=f.student_id JOIN lessons l ON l.id=f.lesson_id
    WHERE f.student_id=? OR EXISTS (SELECT 1 FROM json_each(COALESCE(f.group_ids,'[]')) WHERE value=?)
    ORDER BY f.id DESC`, st.id, st.id);
  const lessons = new Map();
  for (const f of rows) {
    if (!lessons.has(f.lesson_id)) lessons.set(f.lesson_id, { lesson_id: f.lesson_id, title: f.lesson_title, files: [], seen: new Set() });
    const L = lessons.get(f.lesson_id);
    const key = f.author + '/' + f.name;
    f.old = L.seen.has(key); // старіша версія того самого файлу
    L.seen.add(key);
    L.files.push(f);
  }
  const last = get(`SELECT MAX(created_at) t FROM student_files WHERE student_id=?`, st.id)?.t;
  return { student: st, cls, last_sync: last, lessons: [...lessons.values()].map(({ seen, ...x }) => x) };
}));
// Перегляд документа в браузері: Word (.docx), PDF, зображення, текст і код
const TEXT_EXT = /\.(txt|csv|md|py|js|html?|css|json|xml|pas|cpp|c|h|java|cs|php|sql|ini|log|bat|sh)$/i;
app.get('/api/files/:id/preview', auth, teacher, async (req, res) => {
  try {
    const f = get('SELECT * FROM student_files WHERE id=?', req.params.id);
    if (!f || !fs.existsSync(f.stored)) return res.status(404).send('Файл не знайдено');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    const page = body => `<!doctype html><meta charset="utf-8"><style>body{font:15px/1.55 system-ui,"Segoe UI",sans-serif;max-width:860px;margin:24px auto;padding:0 24px;color:#1d2433}
      pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,Consolas,monospace;background:#f6f8fd;padding:14px;border-radius:8px}
      table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:4px 8px}img{max-width:100%}</style>${body}`;
    if (/\.docx$/i.test(f.name)) {
      const { value } = await require('mammoth').convertToHtml({ path: f.stored });
      return res.type('html').send(page(value || '<p><i>Документ порожній</i></p>'));
    }
    if (TEXT_EXT.test(f.name) || f.size === 0) {
      const t = fs.readFileSync(f.stored).toString('utf8').slice(0, 500000);
      return res.type('html').send(page(`<pre>${t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre>`));
    }
    if (/\.(png|jpe?g|gif|webp|bmp|svg|pdf)$/i.test(f.name)) {
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
      return res.sendFile(f.stored);
    }
    res.status(415).type('html').send(page(`<p>Цей тип файлу не можна переглянути в браузері. Завантажте його і відкрийте у відповідній програмі.</p>`));
  } catch (e) { res.status(500).send(e.message); }
});
// Уся папка учня одним ZIP: <Урок>/<файли> (лише найновіші версії)
app.get('/api/students/:id/folder.zip', auth, teacher, (req, res) => {
  const st = get("SELECT id, name FROM users WHERE id=? AND role='student'", req.params.id);
  if (!st) return res.status(404).json({ error: 'Учня не знайдено' });
  const rows = all(`SELECT f.*, l.title lesson_title FROM student_files f JOIN lessons l ON l.id=f.lesson_id
    WHERE (f.student_id=? OR EXISTS (SELECT 1 FROM json_each(COALESCE(f.group_ids,'[]')) WHERE value=?)) ${req.query.lesson_id ? 'AND f.lesson_id=' + parseInt(req.query.lesson_id, 10) : ''}
    ORDER BY f.id DESC`, st.id, st.id);
  const seen = new Set(), entries = [];
  for (const f of rows) {
    const n = `${safeName(f.lesson_title)}/${safeName(f.name, 120)}`;
    if (seen.has(n) || !fs.existsSync(f.stored)) continue;
    seen.add(n);
    entries.push({ name: n, path: f.stored, date: new Date(f.created_at.replace(' ', 'T') + 'Z') });
  }
  if (!entries.length) return res.status(404).json({ error: 'У папці ще немає файлів' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(st.name) + '.zip')}`);
  sendZip(res, entries);
});
// Усі результати уроку для класу одним ZIP: <Учень>/<файли> + знімок екрана
app.get('/api/lessons/:id/results.zip', auth, teacher, (req, res) => {
  try {
    const lid = +req.params.id, cid = +req.query.class_id;
    const lesson = get('SELECT title FROM lessons WHERE id=?', lid);
    const cls = get('SELECT name FROM classes WHERE id=?', cid);
    if (!lesson || !cls) return res.status(404).json({ error: 'Не знайдено' });
    const entries = [];
    for (const st of studentsOf(cid)) {
      const folder = safeName(st.name);
      const used = new Set();
      for (const f of filesFor(st.id, lid)) {
        const row = get('SELECT stored FROM student_files WHERE id=?', f.id);
        if (!row || !fs.existsSync(row.stored)) continue;
        let n = f.name; for (let i = 2; used.has(n); i++) n = f.name.replace(/(\.[^.]*)?$/, ` (${i})$1`);
        used.add(n);
        entries.push({ name: `${folder}/${n}`, path: row.stored, date: new Date(f.created_at.replace(' ', 'T') + 'Z') });
      }
      const ls = get('SELECT screenshot FROM lesson_status WHERE student_id=? AND lesson_id=?', st.id, lid);
      if (ls?.screenshot) {
        const p = path.join(UPLOADS, ls.screenshot.replace('/uploads/', ''));
        if (fs.existsSync(p)) entries.push({ name: `${folder}/знімок-екрана${path.extname(p)}`, path: p });
      }
    }
    if (!entries.length) return res.status(404).json({ error: 'Ще немає зданих файлів' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(`${cls.name} — ${lesson.title}`) + '.zip')}`);
    sendZip(res, entries);
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});
// Вчитель надсилає файли для роботи під час уроку — вони одразу копіюються в папки учнів
app.post('/api/sessions/:id/files', auth, teacher, upload.array('files', 20), h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  if (!s?.lesson_id) bad('Урок не знайдено');
  const names = [];
  for (const f of req.files || []) {
    const name = origName(f);
    run("DELETE FROM materials WHERE lesson_id=? AND kind='workfile' AND title=?", s.lesson_id, name); // нова версія замінює стару
    run('INSERT INTO materials(lesson_id,kind,title,filename,url,mime) VALUES(?,?,?,?,?,?)', s.lesson_id, 'workfile', name, f.filename, '/uploads/' + f.filename, f.mimetype);
    names.push(name);
  }
  if (!names.length) bad('Оберіть файли');
  io.to('class:' + s.class_id).emit('files:new', { lesson_id: s.lesson_id, names });
  return { ok: true, names };
}));
// Відкрити посилання на комп'ютерах учнів (наприклад, тест)
app.post('/api/sessions/:id/open-url', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  if (!s) bad('Урок не знайдено');
  let url = String(req.body.url || '').trim();
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { bad('Невірне посилання'); }
  const pcs = Array.isArray(req.body.pcs) && req.body.pcs.length ? req.body.pcs.map(Number) : null;
  const lock = req.body.lock ? 1 : 0;
  const title = String(req.body.title || '').slice(0, 200);
  const id = Number(run('INSERT INTO session_links(session_id,url,title,lock,pcs) VALUES(?,?,?,?,?)', s.id, url, title, lock, pcs ? JSON.stringify(pcs) : null).lastInsertRowid);
  io.to('class:' + s.class_id).emit('open:url', { id, url, title, lock: !!lock, pcs });
  return { ok: true, id, url };
}));
app.post('/api/sessions/:id/close-url', auth, teacher, h(req => {
  const s = get('SELECT * FROM sessions WHERE id=?', req.params.id);
  if (req.body.link_id) run('UPDATE session_links SET closed_at=CURRENT_TIMESTAMP WHERE id=? AND session_id=?', req.body.link_id, s.id);
  else run('UPDATE session_links SET closed_at=CURRENT_TIMESTAMP WHERE session_id=? AND closed_at IS NULL', s.id);
  io.to('class:' + s.class_id).emit('url:close', { id: req.body.link_id || null });
  return { ok: true };
}));

// Втрата фокусу (учень пішов з вікна під час демонстрації)
const focusAlerts = new Map();

// ======================================================================
// Оцінки, підтвердження вмінь, журнал
// ======================================================================
app.post('/api/grades', auth, teacher, h(req => {
  const { student_id, lesson_id, kind, value, comment } = req.body;
  if (!String(value || '').trim()) bad('Вкажіть оцінку');
  const id = run('INSERT INTO grades(student_id,lesson_id,kind,value,comment) VALUES(?,?,?,?,?)', student_id, lesson_id || null, kind || 'Практична робота', String(value).trim(), comment || '').lastInsertRowid;
  const t = lesson_id ? get('SELECT title FROM lessons WHERE id=?', lesson_id)?.title : '';
  notifyStudent(student_id, `📝 Нова оцінка: ${value}${t ? ' — «' + t + '»' : ''}${comment ? '. ' + comment : ''}`, '#/grades');
  return { id };
}));
app.delete('/api/grades/:id', auth, teacher, h(req => { run('DELETE FROM grades WHERE id=?', req.params.id); return { ok: true }; }));
// Нотатки вчителя (учень їх не бачить). Порожній текст — видалити.
app.put('/api/notes', auth, teacher, h(req => {
  const student_id = +req.body.student_id, lesson_id = +req.body.lesson_id;
  if (!student_id || !lesson_id) bad('Не вказано учня або урок');
  const text = String(req.body.text ?? '').slice(0, 20000);
  if (text.trim()) run(`INSERT INTO teacher_notes(student_id,lesson_id,text,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(student_id,lesson_id) DO UPDATE SET text=excluded.text, updated_at=excluded.updated_at`, student_id, lesson_id, text);
  else run('DELETE FROM teacher_notes WHERE student_id=? AND lesson_id=?', student_id, lesson_id);
  return { ok: true, updated_at: text.trim() ? get('SELECT updated_at FROM teacher_notes WHERE student_id=? AND lesson_id=?', student_id, lesson_id).updated_at : null };
}));
app.put('/api/mastery', auth, teacher, h(req => {
  const { student_id, lesson_id, mastery } = req.body;
  run(`INSERT INTO lesson_status(student_id,lesson_id,mastery) VALUES(?,?,?) ON CONFLICT(student_id,lesson_id) DO UPDATE SET mastery=excluded.mastery`, student_id, lesson_id, mastery ?? null);
  io.to('teacher').emit('live:changed', {});
  return { ok: true };
}));

app.get('/api/classes/:id/journal', auth, teacher, h(req => {
  const cls = get('SELECT * FROM classes WHERE id=?', req.params.id);
  if (!cls?.course_id) return { cls, students: [], lessons: [], cells: {} };
  const students = studentsOf(cls.id).map(s => ({ id: s.id, name: s.name, study_form: s.study_form || 'class', course_id: s.course_id && s.course_id !== cls.course_id ? s.course_id : null, course_title: s.course_id && s.course_id !== cls.course_id ? get('SELECT title FROM courses WHERE id=?', s.course_id)?.title : null }));
  const lessons = all(`SELECT l.id, l.title, u.title unit FROM lessons l JOIN units u ON u.id=l.unit_id WHERE u.course_id=? ORDER BY u.position, u.id, l.position, l.id`, cls.course_id);
  const cells = lessonStatusMap(students.map(s => s.id), lessons.map(l => l.id), cls.id);
  const grades = {};
  for (const g of all(`SELECT * FROM grades WHERE student_id IN (SELECT id FROM users WHERE class_id=?)`, cls.id)) ((grades[g.student_id] ||= {})[g.lesson_id || 0] ||= []).push(g);
  const sessions = all(`SELECT id, lesson_id, date, status, cancel_reason FROM sessions WHERE class_id=? ORDER BY date`, cls.id);
  const hands = Object.fromEntries(all(`SELECT s.student_id, SUM(s.was_driver) d, COUNT(*) n FROM seating s JOIN sessions x ON x.id=s.session_id WHERE x.class_id=? GROUP BY s.student_id`, cls.id).map(r => [r.student_id, r]));
  students.forEach(s => { s.driver = hands[s.id]?.d || 0; s.seated = hands[s.id]?.n || 0; });
  const notes = {};
  for (const n of all(`SELECT student_id, lesson_id, text, updated_at FROM teacher_notes WHERE student_id IN (SELECT id FROM users WHERE class_id=?)`, cls.id)) (notes[n.student_id] ||= {})[n.lesson_id] = { text: n.text, updated_at: n.updated_at };
  return { cls, students, lessons, cells, grades, sessions, notes };
}));

app.get('/api/students/:id/profile', auth, teacher, h(req => {
  const st = get("SELECT id, name, login, pw_plain, pin, class_id, course_id, study_form FROM users WHERE id=? AND role='student'", req.params.id);
  if (!st) bad('Учня не знайдено');
  const cls = get('SELECT * FROM classes WHERE id=?', st.class_id);
  const cid = st.course_id || cls?.course_id;
  st.course_title = cid ? get('SELECT title FROM courses WHERE id=?', cid)?.title : null;
  const lessonIds = cid ? lessonIdsOfCourse(cid) : [];
  const reads = Object.fromEntries(all('SELECT lesson_id, read_at FROM notes_read WHERE student_id=?', st.id).map(r => [r.lesson_id, r.read_at]));
  const lessons = lessonIds.length ? all(`SELECT id, title FROM lessons WHERE id IN (${lessonIds.join(',')})`) : [];
  const status = lessonStatusMap([st.id], lessonIds, st.class_id)[st.id] || {};
  return {
    student: st, cls, courses: all('SELECT id, title FROM courses ORDER BY title'), forms: STUDY_FORMS,
    lessons: lessonIds.map(id => ({ ...lessons.find(l => l.id === id), status: status[id], notes_read: reads[id] || null })),
    grades: all('SELECT g.*, l.title lesson_title FROM grades g LEFT JOIN lessons l ON l.id=g.lesson_id WHERE student_id=? ORDER BY g.id DESC', st.id),
    notes: all('SELECT n.lesson_id, n.text, n.updated_at, l.title lesson_title FROM teacher_notes n LEFT JOIN lessons l ON l.id=n.lesson_id WHERE n.student_id=? ORDER BY n.updated_at DESC', st.id),
    violations: Violations.ofStudent(st.id),
    logins: all('SELECT * FROM login_log WHERE user_id=? ORDER BY id DESC LIMIT 50', st.id),
    attendance: all(`SELECT a.status, x.date, l.title FROM attendance a JOIN sessions x ON x.id=a.session_id LEFT JOIN lessons l ON l.id=x.lesson_id WHERE a.student_id=? ORDER BY x.date DESC`, st.id),
    seats: all(`SELECT s.computer_no, s.role, s.was_driver, x.date, (SELECT GROUP_CONCAT(u.name, ', ') FROM seating s2 JOIN users u ON u.id=s2.student_id WHERE s2.session_id=s.session_id AND s2.computer_no=s.computer_no AND s2.student_id<>s.student_id) mates
      FROM seating s JOIN sessions x ON x.id=s.session_id WHERE s.student_id=? ORDER BY x.date DESC`, st.id),
  };
}));

// ======================================================================
// Домашні завдання та здані роботи
// ======================================================================
app.get('/api/homework', auth, teacher, h(req => all(`SELECT h.*, l.title lesson_title, c.name class_name,
  (SELECT COUNT(*) FROM submissions s WHERE s.homework_id=h.id) submitted FROM homework h LEFT JOIN lessons l ON l.id=h.lesson_id JOIN classes c ON c.id=h.class_id
  ${req.query.class_id ? 'WHERE h.class_id=' + parseInt(req.query.class_id, 10) : ''} ORDER BY h.id DESC`)));
app.post('/api/homework', auth, teacher, h(req => {
  const { class_id, lesson_id, text, due } = req.body;
  if (!String(text || '').trim()) bad('Опишіть завдання');
  const id = run('INSERT INTO homework(class_id,lesson_id,text,due) VALUES(?,?,?,?)', class_id, lesson_id || null, text, due || null).lastInsertRowid;
  for (const s of studentsOf(class_id)) notifyStudent(s.id, `🏠 Нове домашнє завдання${due ? ' (до ' + due + ')' : ''}`, '#/homework');
  return { id };
}));
app.delete('/api/homework/:id', auth, teacher, h(req => { run('DELETE FROM homework WHERE id=?', req.params.id); return { ok: true }; }));
app.post('/api/homework/:id/submit', auth, upload.single('file'), h(req => {
  const hw = get('SELECT * FROM homework WHERE id=? AND class_id=?', req.params.id, req.user.class_id);
  if (!hw) bad('Завдання не знайдено');
  const file = req.file ? '/uploads/' + req.file.filename : null;
  run('DELETE FROM submissions WHERE homework_id=? AND student_id=?', hw.id, req.user.id);
  run('INSERT INTO submissions(student_id,lesson_id,homework_id,kind,text,file) VALUES(?,?,?,?,?,?)', req.user.id, hw.lesson_id, hw.id, 'homework', req.body.text || '', file);
  notifyTeachers(`📨 ${req.user.name}: здано домашнє завдання`, '#/submissions');
  return { ok: true };
}));
app.get('/api/submissions', auth, teacher, h(req => all(`SELECT s.*, u.name, c.name class_name, l.title lesson_title, h.text hw_text FROM submissions s
  JOIN users u ON u.id=s.student_id JOIN classes c ON c.id=u.class_id LEFT JOIN lessons l ON l.id=s.lesson_id LEFT JOIN homework h ON h.id=s.homework_id
  WHERE 1=1 ${req.query.class_id ? 'AND u.class_id=' + parseInt(req.query.class_id, 10) : ''} ${req.query.unseen ? 'AND s.seen=0' : ''}
  ORDER BY s.id DESC LIMIT 300`).map(s => ({ ...s, files: all('SELECT id, name, size FROM student_files WHERE submission_id=?', s.id), group_names: s.group_ids ? all(`SELECT name FROM users WHERE id IN (${JSON.parse(s.group_ids).map(Number).join(',') || 0})`).map(r => r.name) : [] }))));
app.put('/api/submissions/:id/seen', auth, teacher, h(req => { run('UPDATE submissions SET seen=1 WHERE id=?', req.params.id); return { ok: true }; }));

// ======================================================================
// Кабінет учня
// ======================================================================
app.get('/api/student/home', auth, h(req => {
  if (req.user.role !== 'student') bad('Лише для учнів');
  const me = req.user;
  const cls = get('SELECT * FROM classes WHERE id=?', me.class_id);
  const myCourse = courseIdOf(me.id);
  const course = myCourse ? courseTree(myCourse) : null;
  if (course) course.individual = myCourse !== cls?.course_id;
  if (course) { const rd = new Set(all('SELECT lesson_id FROM notes_read WHERE student_id=?', me.id).map(r => r.lesson_id)); course.units.forEach(u => u.lessons.forEach(l => { l.notes_read = rd.has(l.id); })); }
  const ids = course ? course.units.flatMap(u => u.lessons.map(l => l.id)) : [];
  const status = lessonStatusMap([me.id], ids, me.class_id)[me.id] || {};
  if (course) course.units.forEach(u => u.lessons.forEach(l => { l.status = status[l.id]; }));
  const sess = activeSession(me.class_id);
  let session = null;
  if (sess) {
    session = { id: sess.id, lesson_id: sess.lesson_id, mode: sess.mode, title: get('SELECT title FROM lessons WHERE id=?', sess.lesson_id)?.title, pc: req.pc };
    const seat = get('SELECT * FROM seating WHERE session_id=? AND student_id=?', sess.id, me.id);
    session.violations = Violations.mine(me.id, sess.id);
    if (seat) session.seat = { ...seat, mates: all('SELECT u.name, s.role FROM seating s JOIN users u ON u.id=s.student_id WHERE s.session_id=? AND s.computer_no=? AND s.student_id<>?', sess.id, seat.computer_no, me.id) };
  }
  const homework = all(`SELECT h.*, l.title lesson_title, (SELECT created_at FROM submissions s WHERE s.homework_id=h.id AND s.student_id=?) submitted
    FROM homework h LEFT JOIN lessons l ON l.id=h.lesson_id WHERE h.class_id=? ORDER BY COALESCE(h.due,'9999') ASC, h.id DESC`, me.id, me.class_id);
  const grades = all('SELECT g.*, l.title lesson_title FROM grades g LEFT JOIN lessons l ON l.id=g.lesson_id WHERE g.student_id=? ORDER BY g.id DESC', me.id);
  const debts = ids.filter(id => ['missed', 'cancelled', 'partial', 'idle'].includes(status[id]?.state) || (status[id]?.state === 'done_group'));
  const due = get(`SELECT COUNT(*) n FROM training WHERE student_id=? AND due<=?`, me.id, U.today()).n;
  const notifications = all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 20', me.id);
  return { me, cls, course, session, homework, grades, debts, training_due: due, notifications };
}));

// Тренування: інтервальне повторення (коробки Лейтнера)
const BOX_DAYS = [0, 1, 2, 4, 8, 16];
app.get('/api/training', auth, h(req => {
  const me = req.user;
  const cls = get('SELECT * FROM classes WHERE id=?', me.class_id);
  const myCourse = courseIdOf(me.id);
  if (!myCourse) return { questions: [] };
  // питання з уроків, які учень почав або які вже проводилися з класом
  const lessonIds = all(`SELECT DISTINCT l.id FROM lessons l JOIN units u ON u.id=l.unit_id WHERE u.course_id=? AND (
      l.id IN (SELECT st.lesson_id FROM progress p JOIN steps st ON st.id=p.step_id WHERE p.student_id=?)
      OR l.id IN (SELECT lesson_id FROM sessions WHERE class_id=?) OR l.id IN (SELECT lesson_id FROM notes_read WHERE student_id=?))`, myCourse, me.id, cls?.id || 0, me.id).map(r => r.id);
  if (!lessonIds.length) return { questions: [] };
  const today = U.today();
  const qs = all(`SELECT q.id, q.text, q.options, q.lesson_id, l.title lesson_title, t.box, t.due FROM questions q JOIN lessons l ON l.id=q.lesson_id
    LEFT JOIN training t ON t.question_id=q.id AND t.student_id=? WHERE q.lesson_id IN (${lessonIds.join(',')}) AND (t.due IS NULL OR t.due<=?)`, me.id, today);
  qs.sort((a, b) => (a.box || 0) - (b.box || 0) || Math.random() - 0.5);
  return { questions: qs.slice(0, 8).map(q => ({ ...q, options: JSON.parse(q.options) })) };
}));
app.post('/api/training/answer', auth, h(req => {
  const q = get('SELECT * FROM questions WHERE id=?', req.body.question_id);
  if (!q) bad('Питання не знайдено');
  const ok = +req.body.choice === q.correct;
  const t = get('SELECT * FROM training WHERE student_id=? AND question_id=?', req.user.id, q.id) || { box: 1 };
  const box = ok ? Math.min(5, (t.box || 1) + 1) : 1;
  run(`INSERT INTO training(student_id,question_id,box,due,right_count,wrong_count) VALUES(?,?,?,?,?,?)
    ON CONFLICT(student_id,question_id) DO UPDATE SET box=excluded.box, due=excluded.due, right_count=right_count+?, wrong_count=wrong_count+?`,
  req.user.id, q.id, box, U.addDays(U.today(), BOX_DAYS[box]), ok ? 1 : 0, ok ? 0 : 1, ok ? 1 : 0, ok ? 0 : 1);
  return { correct: ok, correct_index: q.correct, explain: q.explain, box };
}));

app.get('/api/notifications', auth, h(req => all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', req.user.id)));
app.post('/api/notifications/read', auth, h(req => { run('UPDATE notifications SET read=1 WHERE user_id=?', req.user.id); return { ok: true }; }));

// ======================================================================
// Налаштування, кіоск-пристрої, коди розблокування
// ======================================================================
app.get('/api/settings', auth, teacher, h(() => ({ computers: setting('computers', 10), blocked_apps: setting('blocked_apps', []), unlock_ttl: setting('unlock_ttl', 15), close_kiosk_on_end: setting('close_kiosk_on_end', true), unlock_on_start: setting('unlock_on_start', true), apps_text: Apps.plainText(setting('allowed_apps_text', Apps.DEFAULT_APPS_TEXT), Apps.APP_ICONS), ai_services_text: AI.servicesPlain(setting('ai_services_text', AI.DEFAULT_SERVICES_TEXT)), sites_text: setting('blocked_sites_text', Sites.DEFAULT_SITES_TEXT) })));
app.put('/api/settings', auth, teacher, h(req => {
  const b = req.body;
  if (b.computers != null) setSetting('computers', Math.max(1, Math.min(60, parseInt(b.computers, 10) || 1)));
  if (typeof b.apps_text === 'string') setSetting('allowed_apps_text', b.apps_text.trim() || Apps.DEFAULT_APPS_TEXT);
  if (Array.isArray(b.blocked_apps)) setSetting('blocked_apps', b.blocked_apps.map(s => s.trim().toLowerCase()).filter(Boolean));
  if (typeof b.ai_services_text === 'string') setSetting('ai_services_text', b.ai_services_text.trim() || AI.DEFAULT_SERVICES_TEXT);
  if (typeof b.sites_text === 'string') setSetting('blocked_sites_text', b.sites_text.trim() || Sites.DEFAULT_SITES_TEXT);
  if (Array.isArray(b.blocked_apps) || typeof b.apps_text === 'string' || typeof b.sites_text === 'string') sendPolicy();
  if (b.close_kiosk_on_end != null) setSetting('close_kiosk_on_end', !!b.close_kiosk_on_end);
  if (b.unlock_on_start != null) setSetting('unlock_on_start', !!b.unlock_on_start);
  if (b.unlock_ttl != null) setSetting('unlock_ttl', Math.max(1, parseInt(b.unlock_ttl, 10) || 15));
  return { ok: true };
}));

let softLater = null;   // список заборонених змінився — перевіряємо встановлені програми знову
const sendPolicy = () => { clearTimeout(softLater); softLater = setTimeout(softAll, 5000); softLater.unref(); io.to('devices').emit('policy', { blocked_apps: setting('blocked_apps', []), apps: appsList(), blocked_sites: blockedSites() }); };

// ---- Оновлюваний список небажаних сайтів і пошук програми за назвою (guard.js) ----
const guardInfo = () => ({ cats: Guard.summary(), own: ownSites().length, checked_at: setting('guard_checked', null), auto: setting('guard_auto', true) });
app.get('/api/guard', auth, teacher, h(guardInfo));
app.put('/api/guard', auth, teacher, h(req => { setSetting('guard_auto', !!req.body.auto); return guardInfo(); }));
app.post('/api/guard/check', auth, teacher, ha(async req => { const r = await Guard.check(ownSites(), !!req.body.all); setSetting('guard_checked', new Date().toISOString()); return r; }));
app.post('/api/guard/decide', auth, teacher, h(req => {
  const { at, add, except } = req.body, n = Guard.decide(at, Array.isArray(add) ? add : [], Array.isArray(except) ? except : []);
  sendPolicy(); return { added: n, ...guardInfo() };
}));
app.delete('/api/guard/cat/:id', auth, teacher, h(req => { Guard.dropCat(req.params.id); sendPolicy(); return guardInfo(); }));
app.get('/api/guard/site', auth, teacher, h(req => Guard.test(req.query.u, ownSites())));
app.post('/api/guard/allow', auth, teacher, h(req => { Guard.allow(String(req.body.site || '')); sendPolicy(); return { ok: true }; }));
app.get('/api/guard/find-app', auth, teacher, ha(req => Guard.findApp(req.query.q)));
// Додати знайдені програми й сайти до списків вчителя
app.post('/api/guard/block', auth, teacher, h(req => {
  const list = x => (Array.isArray(x) ? x : []).slice(0, 200).map(s => String(s).trim().toLowerCase()).filter(Boolean);
  const cur = setting('blocked_apps', []), apps = [...new Set(list(req.body.apps))].filter(a => a.length < 80 && !cur.includes(a));
  const no = apps.find(a => !Guard.canBlock(a)); if (no) bad(`«${no}» — системна або навчальна програма, блокувати її не можна`);
  const own = ownSites(), sites = Sites.parseSites(list(req.body.sites).join('\n')).filter(s => !Guard.test(s, own).blocked);   // уже заблоковане вдруге не дописуємо
  if (apps.length) setSetting('blocked_apps', [...cur, ...apps]);
  if (sites.length) setSetting('blocked_sites_text', setting('blocked_sites_text', Sites.DEFAULT_SITES_TEXT).trimEnd() + `\n# ${String(req.body.title || 'Додано вчителем').replace(/\s+/g, ' ').slice(0, 60)}\n` + sites.join('\n'));
  if (apps.length || sites.length) sendPolicy();
  return { apps, sites };
}));
// Знайти програму для практичних чи ШІ-сервіс за назвою і додати до списку (finder.js)
const appsText = () => setting('allowed_apps_text', Apps.DEFAULT_APPS_TEXT), aiText = () => setting('ai_services_text', AI.DEFAULT_SERVICES_TEXT);
app.get('/api/finder/apps', auth, teacher, ha(req => {
  if (!['win', 'linux', 'both'].includes(req.query.os)) bad('Оберіть: Windows чи Linux');
  return Finder.findApps(req.query.q, req.query.os, appsText(), setting('blocked_apps', []));
}));
app.get('/api/finder/ai', auth, teacher, ha(req => { const own = ownSites(); return Finder.findAi(req.query.q, aiText(), u => Guard.test(u, own).blocked); }));
app.post('/api/finder/apps', auth, teacher, h(req => { const r = Finder.addApps(appsText(), req.body.items); if (r.changed.length) { setSetting('allowed_apps_text', r.text); sendPolicy(); } return { changed: r.changed.map(c => ({ ...c, line: Apps.plainText(c.line, Apps.APP_ICONS) })) }; }));
app.post('/api/finder/ai', auth, teacher, h(req => { const r = Finder.addAi(aiText(), req.body.items); if (r.changed.length) setSetting('ai_services_text', r.text); return { changed: r.changed }; }));
// Раз на тиждень сервер сам перевіряє списки й питає вчителя (нічого не додає без відповіді)
async function guardWeekly() {
  if (!setting('guard_auto', true) || Date.now() - new Date(setting('guard_checked', 0) || 0) < 7 * 86400000 || lessonNow()) return;
  try {
    const r = await Guard.check(ownSites()); setSetting('guard_checked', new Date().toISOString());
    if (r.total) notifyTeachers(`🛡 Знайдено нових потенційно небезпечних сайтів: ${r.total} (${r.cats.filter(c => c.count).map(c => `${c.icon} ${c.count}`).join(', ')}). Додати їх до заборонених? → ⚙️ Налаштування`, '#/settings');
  } catch (e) { console.error('Перевірка списків сайтів:', e.message); }
}
setTimeout(guardWeekly, 3 * 60000).unref(); setInterval(guardWeekly, 3600000).unref();

// ---- Віддалений диспетчер завдань: процеси на ПК учня (кіоск 1.7.0+) ----
async function askKiosk(id, ev, data) {
  const d = get('SELECT * FROM devices WHERE id=?', id); if (!d) bad('Пристрій не знайдено');
  const sock = io.sockets.sockets.get(deviceSockets.get(d.id)); if (!sock) bad(`ПК ${d.computer_no}: кіоск не запущено`);
  if (cmpVer(d.kiosk_version, '1.7.0') < 0) bad(`ПК ${d.computer_no}: потрібен кіоск 1.7.0 або новіший (зараз ${d.kiosk_version || 'старіший'}). Оновіть його на сторінці «Комп'ютери».`);
  let r; try { r = await sock.timeout(20000).emitWithAck(ev, data); } catch { bad(`ПК ${d.computer_no} не відповів. Спробуйте ще раз.`); }
  if (r?.error) bad(String(r.error).slice(0, 300));
  return { d, r };
}
app.get('/api/devices/:id/processes', auth, teacher, ha(async req => {
  const { d, r } = await askKiosk(+req.params.id, 'device:procs', {});
  const str = (x, n) => String(x ?? '').slice(0, n), num = x => (Number.isFinite(+x) && x !== null ? +x : null), blocked = new Set(setting('blocked_apps', []).map(a => a.replace(/\.exe$/, '')));
  return { computer_no: d.computer_no, name: d.name, procs: (Array.isArray(r?.procs) ? r.procs : []).slice(0, 600).map(p => {
    const name = str(p.name, 120);
    return { pid: +p.pid || 0, name, title: str(p.title, 200), desc: str(p.desc, 120), mem: num(p.mem), cpu: num(p.cpu), system: !!p.system, blocked: blocked.has(name.toLowerCase().replace(/\.exe$/, '')), can_block: Guard.canBlock(name) };
  }) };
}));
app.post('/api/devices/:id/processes/kill', auth, teacher, ha(async req => {
  await askKiosk(+req.params.id, 'device:proc-kill', { pid: +req.body.pid, name: String(req.body.name || '') });
  return { ok: true };
}));

// ---- Встановлені програми: перевірка, повідомлення і видалення заборонених (software.js, кіоск 1.9.0+) ----
const softBusy = new Set();
const softOnline = d => deviceSockets.has(d.id) && cmpVer(d.kiosk_version, '1.9.0') >= 0;
let softNews = [], softTimer = null;
// Кілька ПК повідомляють майже одночасно — вчитель отримує одне сповіщення
function softNotify(pc, text) {
  softNews.push({ pc, text }); clearTimeout(softTimer);
  softTimer = setTimeout(() => {
    const by = new Map(); for (const n of softNews) by.set(n.pc, [...(by.get(n.pc) || []), n.text]); softNews = [];
    const l = [...by].sort((a, b) => a[0] - b[0]).map(([k, t]) => `ПК ${k} — ${[...new Set(t)].join(', ')}`);
    notifyTeachers(('🧹 Програми на комп\'ютерах: ' + l.join('; ')).slice(0, 600), '#/devices');
  }, +process.env.SOFT_NOTIFY_MS || 45000); softTimer.unref();
}
async function softApply(d, sock, { found, remove }) {
  for (const f of found) softNotify(d.computer_no, f.fresh ? `нова програма ${f.title}` : `заборонена програма ${f.title}`);
  for (const r of remove) {   // по одній: довге видалення не затримує результат решти
    let x; try { const a = await sock.timeout(180000).emitWithAck('device:software-remove', { ids: [r.item] }); x = a?.error ? { ok: false, error: a.error } : a?.results?.[0]; } catch { break; }   // зник зв'язок — спробуємо після наступної перевірки
    Soft.result(r.id, !!x?.ok, x?.error, r.who, d.computer_no, r.title);
    if (r.who === 'auto' || !x?.ok) softNotify(d.computer_no, x?.ok ? `видалено ${r.title}` : `не вдалося видалити ${r.title}`);
    io.to('teacher').emit('software:changed');
  }
}
// full — разом із пошуком завантажених файлів; він навантажує диск, тож за розкладом — раз на годину
async function softScan(id, full = true) {
  const d = get('SELECT * FROM devices WHERE id=?', id), sock = d && io.sockets.sockets.get(deviceSockets.get(id));
  if (!sock || !softOnline(d) || softBusy.has(id)) return false;
  softBusy.add(id);
  try {
    let r; try { r = await sock.timeout(120000).emitWithAck('device:software-scan', { files: full ? Soft.files() : [] }); if (r && !full) r.partial = true; } catch { r = { error: 'ПК не відповів' }; }
    if (r?.error || !Array.isArray(r?.items)) { run('UPDATE devices SET software_error=? WHERE id=?', String(r?.error || 'некоректна відповідь').slice(0, 200), id); return false; }
    await softApply(d, sock, Soft.ingest(d, r, appsList()));
    return true;
  } finally { softBusy.delete(id); io.to('teacher').emit('software:changed'); }
}
const softAll = (full = true) => { for (const id of deviceSockets.keys()) softScan(id, full).catch(e => console.error('Перевірка програм:', e.message)); };
let softTick = 0; setInterval(() => softAll(++softTick % 4 === 0), 15 * 60000).unref();
app.get('/api/software', auth, teacher, h(() => ({ ...Soft.overview(appsList()), pcs: all('SELECT id, computer_no, kiosk_version, software_at, software_error, software_admin, service_at FROM devices ORDER BY computer_no').map(d => ({ ...d, online: deviceSockets.has(d.id), ready: softOnline(d), busy: softBusy.has(d.id) })) })));
app.put('/api/software', auth, teacher, h(req => { setSetting('software_auto', !!req.body.auto); setSetting('software_auto_new', !!(req.body.auto && req.body.auto_new)); if (Soft.auto()) softAll(); return { ok: true }; }));
app.post('/api/software/scan', auth, teacher, ha(async () => { const ids = [...deviceSockets.keys()].filter(id => softOnline(get('SELECT * FROM devices WHERE id=?', id) || {})); return { asked: ids.length, ok: (await Promise.all(ids.map(softScan))).filter(Boolean).length }; }));
app.post('/api/software/remove', auth, teacher, h(req => {
  const devs = new Set(); let user = 0, machine = 0;
  for (const id of (Array.isArray(req.body.ids) ? req.body.ids : []).slice(0, 2000)) { const r = get('SELECT device_id, scope FROM software WHERE id=?', +id); if (!r) continue; Soft.want(+id); if (r.scope === 'user') { user++; devs.add(r.device_id); } else {
      const x = get('SELECT s.item, s.name, d.computer_no, d.kiosk_version FROM software s JOIN devices d ON d.id=s.device_id WHERE s.id=?', +id);
      if (x.item.startsWith('reg:HKLM') && cmpVer(x.kiosk_version, '2.0.0') < 0) Soft.result(+id, false, 'потрібен кіоск 2.0.0 або новіший — оновіть його на цьому ПК', 'teacher', x.computer_no, x.name);
      else if (x.item.startsWith('reg:HKLM')) machine++; else Soft.result(+id, false, 'встановлено для всіх користувачів — видаліть з Менеджера програм (запис адміністратора)', 'teacher', x.computer_no, x.name);   // Linux: служби немає
    } }
  for (const id of devs) softScan(id).catch(() => {});
  io.to('teacher').emit('software:changed');
  return { user, machine };
}));
app.post('/api/software/cancel', auth, teacher, h(req => { for (const id of (Array.isArray(req.body.ids) ? req.body.ids : [])) run('UPDATE software SET wanted=NULL WHERE id=?', +id); return { ok: true }; }));
app.post('/api/software/allow', auth, teacher, h(req => { Soft.allow(String(req.body.title || ''), req.body.on !== false); return { ok: true }; }));
app.get('/api/devices/:id/software', auth, teacher, h(req => { const d = get('SELECT computer_no, name, software_at FROM devices WHERE id=?', req.params.id); if (!d) bad('Пристрій не знайдено'); return { ...d, items: Soft.ofDevice(req.params.id, appsList()) }; }));
// Служба на ПК (від імені системи) забирає, що видалити з програм «для всіх користувачів»
app.get('/api/device/service', h(req => {
  const d = deviceByKey(String(req.query.key || '')); if (!d) { const e = new Error('Пристрій не зареєстровано'); e.status = 403; throw e; }
  run('UPDATE devices SET service_at=CURRENT_TIMESTAMP WHERE id=?', d.id);
  return { items: all("SELECT item id, name FROM software WHERE device_id=? AND scope='machine' AND wanted IS NOT NULL AND item LIKE 'reg:HKLM%'", d.id) };   // назву служба звіряє з реєстром
}));
app.post('/api/device/service-result', h(req => {
  const d = deviceByKey(String(req.body.key || '')); if (!d) bad('Пристрій не зареєстровано');
  const r = get("SELECT * FROM software WHERE device_id=? AND item=? AND scope='machine' AND wanted IS NOT NULL", d.id, String(req.body.id || '')); if (!r) return { ok: true };
  Soft.result(r.id, !!req.body.ok, req.body.error, r.wanted, d.computer_no, r.name);
  softNotify(d.computer_no, req.body.ok ? `видалено ${r.name}` : `не вдалося видалити ${r.name}`);
  io.to('teacher').emit('software:changed'); return { ok: true };
}));

app.get('/api/devices', auth, teacher, h(() => all('SELECT id, computer_no, name, locked, last_seen, hotp_counter, kiosk_version, update_wanted, update_state FROM devices ORDER BY computer_no').map(d => ({ ...d, online: deviceSockets.has(d.id) }))));
app.delete('/api/devices/:id', auth, teacher, h(req => { run('DELETE FROM devices WHERE id=?', req.params.id); return { ok: true }; }));
app.post('/api/devices/command', auth, teacher, h(req => {
  const { cmd, ids } = req.body; // cmd: lock | unlock | exit
  const targets = ids?.length ? ids : all('SELECT id FROM devices').map(d => d.id);
  for (const id of targets) {
    if (cmd === 'lock' || cmd === 'unlock') run('UPDATE devices SET locked=? WHERE id=?', cmd === 'lock' ? 1 : 0, id);
    if (cmd === 'exit') expectedExit.add(id);
    io.to('device:' + id).emit('device:' + cmd);
  }
  return { ok: true, count: targets.length };
}));
// Одноразовий код розблокування (онлайн): діє N хвилин, лише один раз
app.post('/api/unlock-codes', auth, teacher, h(req => {
  let code; do { code = String(crypto.randomInt(100000, 1000000)); } while (get('SELECT 1 FROM unlock_codes WHERE code=?', code));
  const ttl = setting('unlock_ttl', 15);
  const exp = new Date(Date.now() + ttl * 60000).toISOString();
  run('INSERT INTO unlock_codes(code,kind,expires_at) VALUES(?,?,?)', code, req.body.kind === 'exit' ? 'exit' : 'unlock', exp);
  return { code, expires_at: exp, kind: req.body.kind === 'exit' ? 'exit' : 'unlock' };
}));
app.get('/api/unlock-codes', auth, teacher, h(() => all('SELECT * FROM unlock_codes ORDER BY created_at DESC LIMIT 30')));
// Аварійний офлайн-код (HOTP) для конкретного ПК — працює навіть без інтернету
app.post('/api/devices/:id/offline-code', auth, teacher, h(req => {
  const d = get('SELECT * FROM devices WHERE id=?', req.params.id);
  if (!d) bad('Пристрій не знайдено');
  const c = d.hotp_counter + 1;
  run('UPDATE devices SET hotp_counter=? WHERE id=?', c, d.id);
  return { code: U.hotp(d.hotp_secret, c), computer_no: d.computer_no };
}));

// --- API самого кіоску ---
app.post('/api/device/register', h(req => {
  const { login, password, computer_no, name, enroll_token } = req.body;
  if (enroll_token) {
    if (!validEnrollToken(enroll_token)) bad('Ключ встановлення невірний або закінчився — створіть новий на сторінці «Комп\'ютери»');
    run('UPDATE enroll_tokens SET uses=uses+1 WHERE token=?', enroll_token);
  } else {
    const lk = loginKey(req, login); tooMany(loginLimit, lk);
    const t = get("SELECT * FROM users WHERE login=? AND role='teacher'", String(login || ''));
    if (!t || !U.verifyPw(String(password || ''), t.pw_hash)) { loginLimit.fail(lk); bad('Потрібен логін і пароль вчителя'); }
    loginLimit.ok(lk);
  }
  if (!(+computer_no >= 1 && +computer_no <= 99)) bad('Невірний номер ПК');
  const key = crypto.randomBytes(24).toString('hex');
  const secret = crypto.randomBytes(20).toString('hex');
  run('DELETE FROM devices WHERE computer_no=?', +computer_no);
  run('INSERT INTO devices(computer_no,name,key,hotp_secret) VALUES(?,?,?,?)', +computer_no, name || null, key, secret);
  return { key, hotp_secret: secret, computer_no: +computer_no };
}));
const deviceByKey = key => (key ? get('SELECT * FROM devices WHERE key=?', key) : null);

// ======================================================================
// Автоматичне встановлення кіоску: інсталятор на сервері + ключ встановлення
// ======================================================================
const KIOSK_DIR = path.join(DATA_DIR, 'kiosk');
const validEnrollToken = t => !!(t && get("SELECT 1 FROM enroll_tokens WHERE token=? AND revoked=0 AND expires_at>?", String(t), new Date().toISOString()));
const kioskInstaller = () => { const k = setting('kiosk_installer'); return k && fs.existsSync(path.join(KIOSK_DIR, k.file)) ? k : null; };
const SETUP_STUDENT = [path.join(__dirname, '..', 'kiosk', 'windows', 'setup-student.ps1')].find(p => fs.existsSync(p));

app.get('/api/kiosk-installer', auth, teacher, h(() => ({
  installer: kioskInstaller(), setup_script: !!SETUP_STUDENT,
  tokens: all("SELECT token, created_at, expires_at, uses, revoked FROM enroll_tokens ORDER BY created_at DESC LIMIT 10"),
  addresses: Object.values(require('os').networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => `http://${a.address}:${PORT}`),
})));
app.post('/api/kiosk-installer', auth, teacher, upload.single('file'), h(req => {
  const f = req.file; if (!f) bad('Оберіть файл інсталятора');
  const name = origName(f);
  if (!/\.exe$/i.test(name)) { fs.unlinkSync(f.path); bad('Потрібен файл .exe — «InfoKlas Kiosk Setup …exe»'); }
  const old = setting('kiosk_installer'); if (old) { try { fs.unlinkSync(path.join(KIOSK_DIR, old.file)); } catch {} }
  const file = 'kiosk-setup.exe';
  fs.renameSync(f.path, path.join(KIOSK_DIR, file));
  const info = { file, name, size: f.size, uploaded_at: new Date().toISOString(), version: verFromName(name) };
  setSetting('kiosk_installer', info);
  return info;
}));
app.post('/api/enroll-tokens', auth, teacher, h(req => {
  const hours = Math.max(1, Math.min(72, parseInt(req.body.hours, 10) || 8));
  const token = crypto.randomBytes(18).toString('base64url');
  const expires_at = new Date(Date.now() + hours * 3600000).toISOString();
  // короткий код для посилання /k/КОД (без схожих символів 0/O, 1/I)
  const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code; do { code = Array.from({ length: 6 }, () => ABC[crypto.randomInt(ABC.length)]).join(''); } while (get('SELECT 1 FROM enroll_tokens WHERE code=?', code));
  // Пароль uchen: «same» — однаковий для всіх ПК (вчитель вказує зараз, сервер підставляє його в скрипт,
  // поки діє ключ); «manual» — скрипт питає пароль на кожному ПК
  // Для кого кіоск: «student» — окремий обліковий запис учня (назву обирає вчитель, типово uchen);
  // «all» — усі користувачі ПК, крім адміністраторів (пароль не потрібен)
  const kioskFor = req.body.kiosk_for === 'all' ? 'all' : 'student';
  const name = kioskFor === 'student' ? String(req.body.student_name || 'uchen').trim() : '';
  if (kioskFor === 'student') {
    if (!name || name.length > 20 || !/^[\p{L}\p{Nd}._ -]+$/u.test(name) || name.endsWith('.')) bad('Назва облікового запису: до 20 символів — літери, цифри, пробіл, крапка, дефіс, підкреслення (без крапки в кінці)');
    if (/^(administrator|адміністратор|администратор|admin|guest|гість|defaultaccount|wdagutilityaccount)$/i.test(name)) bad(`«${name}» — системний обліковий запис Windows, оберіть іншу назву`);
  }
  const pw = kioskFor === 'student' && req.body.pw_mode === 'same' ? String(req.body.student_password || '') : '';
  if (kioskFor === 'student' && req.body.pw_mode === 'same' && !pw) bad(`Вкажіть пароль для облікового запису ${name}`);
  if (/["\r\n]/.test(pw)) bad('Пароль не може містити лапки " і переноси рядка');
  run('INSERT INTO enroll_tokens(token,expires_at,code,autologin,student_pw,kiosk_for,student_name) VALUES(?,?,?,?,?,?,?)', token, expires_at, code, kioskFor === 'student' && req.body.autologin ? 1 : 0, pw || null, kioskFor, name || null);
  return { token, code, expires_at, pw_mode: pw ? 'same' : 'manual', kiosk_for: kioskFor, student_name: name };
}));
app.delete('/api/enroll-tokens/:token', auth, teacher, h(req => { run('UPDATE enroll_tokens SET revoked=1, student_pw=NULL WHERE token=?', req.params.token); return { ok: true }; }));
// Пароль uchen не зберігається довше, ніж діє ключ встановлення
const forgetOldEnrollPasswords = () => run('UPDATE enroll_tokens SET student_pw=NULL WHERE student_pw IS NOT NULL AND (revoked=1 OR expires_at<?)', new Date().toISOString());
forgetOldEnrollPasswords(); setInterval(forgetOldEnrollPasswords, 10 * 60000).unref();

// Публічні адреси для учнівських ПК — лише з дійсним ключем встановлення
function serverOrigin(req) { return `${req.protocol}://${req.get('host')}`; }
// Коротке посилання для учнівського ПК: http://сервер/k/КОД -> install-kiosk.bat (пароля у файлі немає:
// однаковий пароль сервер підставляє в скрипт, поки діє ключ; інакше скрипт питає його на ПК)
function makeInstallBat(origin, token, args) {
  const ps = `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $f=Join-Path $env:TEMP 'infoklas-install.ps1'; Invoke-WebRequest -UseBasicParsing '${origin}/kiosk/install.ps1?t=${token}' -OutFile $f; & $f ${args}`.trim();
  return ['@echo off',
    'rem InfoKlas - install kiosk on a student PC (Windows 10/11).',
    'rem Right-click this file -> "Run as administrator".',
    'net session >nul 2>&1', 'if errorlevel 1 (',
    '  powershell -NoProfile -Command "Start-Process -FilePath \'%~f0\' -Verb RunAs"', '  exit /b', ')',
    'chcp 65001 >nul',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/%/g, '%%')}"`,
    'echo.', 'pause', ''].join('\r\n');
}
app.get('/k/:code', (req, res) => {
  const t = get("SELECT * FROM enroll_tokens WHERE code=? AND revoked=0 AND expires_at>?", String(req.params.code).toUpperCase(), new Date().toISOString());
  if (!t) return res.status(404).type('text/plain; charset=utf-8').send('Посилання невірне або закінчилося. Створіть нове на сторінці «Комп\'ютери».');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="install-kiosk.bat"');
  res.send(makeInstallBat(serverOrigin(req), t.token, t.autologin ? '-AutoLogin' : ''));
});
app.get('/kiosk/install.ps1', (req, res) => {
  if (!validEnrollToken(req.query.t)) return res.status(403).type('text').send('Ключ встановлення невірний або закінчився');
  const t = get('SELECT student_pw, kiosk_for, student_name FROM enroll_tokens WHERE token=?', String(req.query.t));
  const tpl = fs.readFileSync(path.join(__dirname, 'kiosk-install.ps1'), 'utf8')
    .replace('__SERVER__', serverOrigin(req)).replace('__TOKEN__', String(req.query.t).replace(/[^\w-]/g, ''))
    .replace('__PWB64__', t?.student_pw ? Buffer.from(t.student_pw, 'utf8').toString('base64') : '')
    .replace('__FOR__', t?.kiosk_for === 'all' ? 'all' : 'student')
    .replace('__STUDENT__', String(t?.student_name || 'uchen').replace(/[^\p{L}\p{Nd}._ -]/gu, ''));
  res.type('text/plain; charset=utf-8').send('﻿' + tpl.replace(/^\uFEFF+/, '').replace(/\r?\n/g, '\r\n')); // BOM — щоб Windows PowerShell 5.1 правильно читав кирилицю
});
app.get('/kiosk/setup.exe', (req, res) => {
  if (!validEnrollToken(req.query.t) && !deviceByKey(String(req.query.key || ''))) return res.status(403).type('text').send('Ключ встановлення невірний або закінчився');
  const k = kioskInstaller(); if (!k) return res.status(404).type('text').send('Інсталятор кіоску ще не завантажено на сервер');
  res.download(path.join(KIOSK_DIR, k.file), k.name);
});
app.get('/kiosk/setup-student.ps1', (req, res) => {
  if (!validEnrollToken(req.query.t)) return res.status(403).type('text').send('Ключ встановлення невірний або закінчився');
  if (!SETUP_STUDENT) return res.status(404).type('text').send('Немає kiosk/windows/setup-student.ps1 на сервері');
  // рівно один BOM і CRLF — інакше Windows PowerShell 5.1 не розпізнає «<#» і читає коментар як код
  const txt = fs.readFileSync(SETUP_STUDENT, 'utf8').replace(/^\uFEFF+/, '').replace(/\r?\n/g, '\r\n');
  res.type('text/plain; charset=utf-8').send('\uFEFF' + txt);
});
// ======================================================================
// 🔄 Оновлення: сервер — з GitHub однією кнопкою; кіоски — з сервера (служба оновлення на кожному ПК)
// ======================================================================
const REPO = process.env.INFOKLAS_REPO || 'svictorr-create/Infoklas';
const GH_API = process.env.INFOKLAS_GH_API || 'https://api.github.com', GH_RAW = process.env.INFOKLAS_GH_RAW || 'https://raw.githubusercontent.com';   // підміна — лише для тестів
const APP_DIR = path.join(__dirname, '..');
const UPD_DIR = path.join(DATA_DIR, 'update');
const verFromName = n => (String(n || '').match(/(\d+\.\d+\.\d+)/) || [])[1] || null;
const cmpVer = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const installedRev = () => readJson(path.join(APP_DIR, 'installed.json'));   // { sha, date } — записує інсталятор
const APP_VERSION = () => readJson(path.join(APP_DIR, 'package.json'))?.version || '0.0.0';
// Номер версії на GitHub (package.json гілки main)
async function remoteVersion(sha) {
  const k = 'ver:' + sha; const c = ghCache.get(k); if (c) return c.v;
  const r = await fetch(`${GH_RAW}/${REPO}/${sha}/package.json`, { headers: { 'User-Agent': 'InfoKlas-server' }, signal: AbortSignal.timeout(15000) });
  const v = r.ok ? (await r.json()).version : null; ghCache.set(k, { t: Date.now(), v }); return v;
}
const ghCache = new Map();
async function gh(p, ttl = 10 * 60000) {
  const c = ghCache.get(p); if (c && Date.now() - c.t < ttl) return c.v;
  const r = await fetch(`${GH_API}/repos/${REPO}${p}`, { headers: { 'User-Agent': 'InfoKlas-server', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(r.status === 403 ? 'GitHub тимчасово обмежив запити — спробуйте за годину' : 'GitHub відповів ' + r.status);
  const v = await r.json(); ghCache.set(p, { t: Date.now(), v }); return v;
}
// Останній кіоск з GitHub Releases (тег kiosk-vX.Y.Z; збирає GitHub Actions «Збірка кіоску»)
async function latestKiosk() {
  const rel = (await gh('/releases?per_page=100')).find(r => /^kiosk-v\d/.test(r.tag_name) && !r.draft);
  if (!rel) return null;
  const exe = rel.assets.find(a => /\.exe$/i.test(a.name));
  return { version: rel.tag_name.replace(/^kiosk-v/, ''), exe: exe && { name: exe.name, url: exe.browser_download_url, size: exe.size }, date: rel.published_at };
}
const updStatus = () => readJson(path.join(UPD_DIR, 'status.json'));
const logTail = () => { try { return fs.readFileSync(path.join(UPD_DIR, 'update.log'), 'utf8').replace(/\r/g, '').split('\n').slice(-40).join('\n'); } catch { return ''; } };

app.get('/api/system/update', auth, teacher, ha(async req => {
  const cur = installedRev();
  const out = { auto_update: !!setting('auto_update', false), server: { version: APP_VERSION(), installed: cur, can_update: process.platform === 'win32', platform: process.platform }, kiosk: { on_server: kioskInstaller() }, status: updStatus(), log: '' };
  if (out.status?.state === 'running' && Date.now() - new Date(out.status.at) > 20 * 60000) out.status.state = 'failed';
  if (out.status && out.status.state !== 'running') out.log = logTail();
  try {
    const head = await gh('/commits/main', req.query.fresh ? 0 : 10 * 60000);
    out.server.latest = { sha: head.sha, date: head.commit.committer.date, message: head.commit.message.split('\n')[0], version: await remoteVersion(head.sha).catch(() => null) };
    out.server.up_to_date = cur ? cur.sha === head.sha : cmpVer(APP_VERSION(), out.server.latest.version) >= 0;
    if (cur?.sha && cur.sha !== head.sha) {
      const cmp = await gh(`/compare/${cur.sha}...${head.sha}`);
      out.server.behind = cmp.ahead_by;
      out.server.changes = cmp.commits.map(c => ({ date: c.commit.committer.date, message: c.commit.message.split('\n')[0] })).reverse().slice(0, 30);
    }
  } catch (e) { out.server.error = e.message; }
  try { out.kiosk.latest = await latestKiosk(); } catch (e) { out.kiosk.error = e.message; }
  return out;
}));

// Оновлення сервера (Windows): окреме завдання Планувальника від імені SYSTEM — воно переживе зупинку служби.
// Скрипт бере найновіший install-server.ps1 з GitHub і перевстановлює сервер (дані, порт і пароль зберігаються).
app.post('/api/system/update', auth, teacher, h(() => startServerUpdate()));
app.put('/api/system/auto-update', auth, teacher, h(req => { setSetting('auto_update', !!req.body.on); return { on: !!req.body.on }; }));
function startServerUpdate() {
  if (process.platform !== 'win32') bad('Кнопка оновлення працює на сервері з Windows. На Linux: git pull && npm ci --omit=dev, потім перезапустіть службу.');
  const st = updStatus();
  if (st?.state === 'running' && Date.now() - new Date(st.at) < 20 * 60000) bad('Оновлення вже триває');
  fs.mkdirSync(UPD_DIR, { recursive: true });
  const q = s => String(s).replace(/'/g, "''");
  const statusFile = path.join(UPD_DIR, 'status.json'), logFile = path.join(UPD_DIR, 'update.log');
  const runner = ['$ErrorActionPreference = "Continue"', '$ProgressPreference = "SilentlyContinue"',
    '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
    'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}',
    `function St($s, $m) { [IO.File]::WriteAllText('${q(statusFile)}', (@{ state = $s; message = $m; at = (Get-Date).ToUniversalTime().ToString("o"); from = '${q(installedRev()?.sha || '')}' } | ConvertTo-Json), (New-Object Text.UTF8Encoding $false)) }`,
    '$global:InfoKlasUpdateOk = $false; $global:InfoKlasUpdateError = ""   # результат записує install-server.ps1',
    'St "running" "Завантаження з GitHub"',
    '# node і nssm — з налаштувань служби (у SYSTEM інший PATH)',
    '$svc = "HKLM:\\SYSTEM\\CurrentControlSet\\Services\\InfoKlas"',
    'try { $nssm = ((Get-ItemProperty $svc).ImagePath -replace \'^"([^"]+)".*$\', \'$1\' -replace \'^(\\S+).*$\', \'$1\'); $env:Path = (Split-Path $nssm) + ";" + $env:Path } catch {}',
    'try { $node = (Get-ItemProperty "$svc\\Parameters").Application; $env:Path = (Split-Path $node) + ";" + $env:Path } catch {}',
    '$env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + $env:Path',
    'try {',
    '  $f = Join-Path $env:TEMP "infoklas-server.ps1"',
    `  Invoke-WebRequest -UseBasicParsing "https://raw.githubusercontent.com/${REPO}/main/deploy/windows/install-server.ps1" -OutFile $f`,
    `  & $f -InstallDir '${q(APP_DIR)}' -Port ${+PORT}`,
    '  if ($global:InfoKlasUpdateOk) { St "done" "Готово" } else { St "failed" $(if ($global:InfoKlasUpdateError) { $global:InfoKlasUpdateError } else { "Інсталятор не завершив оновлення — див. журнал" }) }',
    '} catch { Write-Host $_; St "failed" $_.Exception.Message }',
    '# служба має працювати за будь-якого результату',
    'try { & nssm start InfoKlas 2>$null | Out-Null } catch { Start-Service InfoKlas -ErrorAction SilentlyContinue }',
  ].join('\r\n');
  const runFile = path.join(UPD_DIR, 'run-update.ps1');
  fs.writeFileSync(runFile, '﻿' + runner);
  fs.writeFileSync(statusFile, JSON.stringify({ state: 'running', message: 'Запуск', at: new Date().toISOString(), from: installedRev()?.sha || '' }));
  const reg = [
    `$a = New-ScheduledTaskAction -Execute "cmd.exe" -Argument '/c powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${q(runFile)}" > "${q(logFile)}" 2>&1'`,
    `Register-ScheduledTask -TaskName "InfoKlas Update" -Action $a -User "SYSTEM" -RunLevel Highest -Force | Out-Null`,
    `Start-ScheduledTask -TaskName "InfoKlas Update"`].join('; ');
  const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(reg, 'utf16le').toString('base64')], { timeout: 60000, encoding: 'utf8' });
  if (r.status !== 0) { fs.writeFileSync(statusFile, JSON.stringify({ state: 'failed', message: (r.stderr || r.error?.message || 'помилка').slice(0, 500), at: new Date().toISOString() })); bad('Не вдалося запустити оновлення: ' + (r.stderr || r.error?.message || '').slice(0, 300)); }
  return { started: true };
}
app.get('/api/system/ping', (req, res) => res.json({ ok: true, rev: installedRev()?.sha || null, started: SERVER_STARTED }));
const SERVER_STARTED = new Date().toISOString();

// Інсталятор кіоску — одразу з GitHub (без ручного завантаження .exe)
app.post('/api/kiosk-installer/fetch', auth, teacher, ha(() => fetchKiosk()));
async function fetchKiosk() {
  const k = await latestKiosk(); if (!k?.exe) bad('На GitHub ще немає збірки кіоску (Actions → «Збірка кіоску» → Run workflow)');
  const r = await fetch(k.exe.url, { headers: { 'User-Agent': 'InfoKlas-server' }, signal: AbortSignal.timeout(10 * 60000) });
  if (!r.ok) bad('GitHub відповів ' + r.status);
  const tmp = path.join(KIOSK_DIR, 'download.tmp');
  fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  const old = setting('kiosk_installer'); if (old) { try { fs.unlinkSync(path.join(KIOSK_DIR, old.file)); } catch {} }
  fs.renameSync(tmp, path.join(KIOSK_DIR, 'kiosk-setup.exe'));
  const info = { file: 'kiosk-setup.exe', name: k.exe.name, size: fs.statSync(path.join(KIOSK_DIR, 'kiosk-setup.exe')).size, uploaded_at: new Date().toISOString(), version: k.version };
  setSetting('kiosk_installer', info);
  return info;
}
// Вчитель: «Оновити кіоск» на всіх (або вибраних) ПК — служба оновлення на ПК побачить запит протягом ~5 хв
app.post('/api/devices/update', auth, teacher, h(req => {
  const k = kioskInstaller(); if (!k?.version) bad('Спершу завантажте на сервер інсталятор кіоску (з GitHub або файлом з версією в назві)');
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : all('SELECT id FROM devices').map(d => d.id);
  let n = 0;
  for (const id of ids) {
    const d = get('SELECT kiosk_version FROM devices WHERE id=?', id); if (!d) continue;
    if (d.kiosk_version && cmpVer(d.kiosk_version, k.version) >= 0) continue;
    run("UPDATE devices SET update_wanted=1, update_state='очікує', update_at=CURRENT_TIMESTAMP WHERE id=?", id); n++;
  }
  io.to('teacher').emit('devices:changed');
  return { queued: n, version: k.version };
}));
// Перевірка оновлень щогодини: без автооновлення — повідомлення вчителю з номером версії й питанням;
// з автооновленням — сервер і кіоски оновлюються самі, коли немає уроку
async function checkUpdates() {
  const auto = !!setting('auto_update', false);
  const noLesson = !get("SELECT 1 FROM sessions WHERE status='active'");
  try {
    const head = await gh('/commits/main', 0), cur = installedRev();
    const newVer = await remoteVersion(head.sha).catch(() => null);
    const newer = cur ? cur.sha !== head.sha : cmpVer(newVer, APP_VERSION()) > 0;
    if (newer) {
      if (auto && noLesson && process.platform === 'win32' && new Date().getHours() >= 17) { try { startServerUpdate(); console.log('Автооновлення сервера до', newVer); } catch (e) { console.error('Автооновлення:', e.message); } }
      else if (setting('update_notified') !== head.sha) {
        setSetting('update_notified', head.sha);
        const label = newVer && newVer !== APP_VERSION() ? newVer : `${newVer || ''} від ${new Date(head.commit.committer.date).toLocaleDateString('uk-UA')}`;
        notifyTeachers(`🔄 Доступна нова версія ІнфоКлас ${label} (зараз ${APP_VERSION()}). Оновити? → ⚙️ Налаштування`, '#/settings');
      }
    }
  } catch (e) { console.error('Перевірка оновлень сервера:', e.message); }
  // Новий сервер: інсталятор кіоску з GitHub — одразу, щоб можна було встановлювати кіоск на ПК учнів
  if (!kioskInstaller()) { try { const k = await fetchKiosk(); console.log('Інсталятор кіоску', k.version, 'завантажено з GitHub'); } catch (e) { console.error('Інсталятор кіоску з GitHub:', e.message); } }
  try {
    const k = await latestKiosk(), have = kioskInstaller();
    const devVer = all('SELECT kiosk_version v FROM devices WHERE kiosk_version IS NOT NULL').map(d => d.v).sort(cmpVer)[0];
    if (k?.exe && cmpVer(k.version, have?.version || devVer || '0') > 0) {
      if (auto) {
        if (noLesson) {
          await fetchKiosk();
          for (const d of all('SELECT id, kiosk_version FROM devices')) if (!d.kiosk_version || cmpVer(d.kiosk_version, k.version) < 0) run("UPDATE devices SET update_wanted=2, update_state='автооновлення' WHERE id=?", d.id);
          io.to('teacher').emit('devices:changed');
        }
      } else if (setting('kiosk_update_notified') !== k.version) {
        setSetting('kiosk_update_notified', k.version);
        notifyTeachers(`🔄 Доступна нова версія кіоску ${k.version} (на сервері: ${have?.version || '—'}). Оновити кіоски на ПК?`, '#/devices');
      }
    }
  } catch (e) { console.error('Перевірка оновлень кіоску:', e.message); }
}
setTimeout(checkUpdates, 60000).unref(); setInterval(checkUpdates, 3600000).unref();

// Служба оновлення на учнівському ПК (Windows, від імені SYSTEM): звіт про версію + чи потрібно оновитись
app.get('/api/device/update', h(req => {
  const d = deviceByKey(String(req.query.key || '')); if (!d) { const e = new Error('Пристрій не зареєстровано'); e.status = 403; throw e; }
  const v = String(req.query.v || '').slice(0, 20) || null;
  if (v && v !== d.kiosk_version) { run('UPDATE devices SET kiosk_version=? WHERE id=?', v, d.id); io.to('teacher').emit('devices:changed'); }
  const k = kioskInstaller();
  const newer = !!(k?.version && v && cmpVer(k.version, v) > 0);
  if (!newer && d.update_wanted) run("UPDATE devices SET update_wanted=0, update_state=NULL WHERE id=?", d.id);
  return { version: k?.version || null, newer, now: newer && (d.update_wanted === 1 || (d.update_wanted === 2 && !get("SELECT 1 FROM sessions WHERE status='active'"))), url: newer ? '/kiosk/setup.exe?key=' + encodeURIComponent(d.key) : null };
}));
app.post('/api/device/update-result', h(req => {
  const d = deviceByKey(String(req.body.key || '')); if (!d) bad('Пристрій не зареєстровано');
  const ok = !!req.body.ok, v = String(req.body.version || '').slice(0, 20);
  if (ok) run("UPDATE devices SET update_wanted=0, update_state=NULL, kiosk_version=COALESCE(NULLIF(?,''), kiosk_version) WHERE id=?", v, d.id);
  else run("UPDATE devices SET update_state=? WHERE id=?", 'помилка: ' + String(req.body.error || '').slice(0, 200), d.id);
  if (req.body.started) { expectedExit.add(d.id); run("UPDATE devices SET update_state='оновлюється…' WHERE id=?", d.id); }
  else notifyTeachers(ok ? `⬆ ПК ${d.computer_no}: кіоск оновлено до ${v}` : `⚠️ ПК ${d.computer_no}: кіоск не оновився — ${String(req.body.error || '').slice(0, 120)}`);
  io.to('teacher').emit('devices:changed');
  return { ok: true };
}));

const unlockLimit = new Sec.Limiter({ free: 10, firstMs: 30000, maxMs: 5 * 60000, forgetMs: 30 * 60000 });
app.post('/api/device/unlock', h(req => {
  const d = deviceByKey(req.body.key); if (!d) bad('Пристрій не зареєстровано');
  tooMany(unlockLimit, d.id);
  const code = String(req.body.code || '').trim();
  const c = get('SELECT * FROM unlock_codes WHERE code=?', code);
  if (c && !c.used_at && c.expires_at > new Date().toISOString()) {
    run('UPDATE unlock_codes SET used_at=CURRENT_TIMESTAMP, used_by=? WHERE code=?', 'ПК ' + d.computer_no, code);
    run('UPDATE devices SET locked=0 WHERE id=?', d.id);
    unlockLimit.ok(d.id);
    if (c.kind === 'exit') expectedExit.add(d.id);
    notifyTeachers(`🔓 ПК ${d.computer_no} розблоковано одноразовим кодом${c.kind === 'exit' ? ' (сервісний вихід)' : ''}`);
    return { ok: true, kind: c.kind };
  }
  // Лише видані й ще не використані коди: кожен діє один раз
  for (let i = Math.max(d.hotp_used + 1, d.hotp_counter - 5); i <= d.hotp_counter; i++) {
    if (U.hotp(d.hotp_secret, i) === code) {
      run('UPDATE devices SET locked=0, hotp_used=? WHERE id=?', i, d.id);
      unlockLimit.ok(d.id);
      return { ok: true, kind: 'unlock', counter: i };
    }
  }
  unlockLimit.fail(d.id);
  bad('Код невірний, вже використаний або прострочений');
}));
app.get('/api/device/state', h(req => {
  const d = deviceByKey(req.query.key); if (!d) bad('Пристрій не зареєстровано');
  const s = get("SELECT id, mode FROM sessions WHERE status='active' ORDER BY id DESC LIMIT 1");
  return { locked: !!d.locked, computer_no: d.computer_no, mode: s ? s.mode : 'none', session_id: s?.id || null, blocked_apps: setting('blocked_apps', []), apps: appsList(), blocked_sites: blockedSites(), ai_hosts: AI.HOSTS };
}));

// ======================================================================
// Телевізори класу: підключення за кодом з екрана ТВ, стан для показу
// ======================================================================
const tvSockets = new Map();   // socketId -> tvId
let tvFrame = null;            // остання сторінка презентації (картинка) — для ТВ, що підключився посеред показу
const tvPairs = new Map();     // token -> { code, exp, key? }
const tvByKey = key => (key ? get('SELECT * FROM tvs WHERE key=?', String(key)) : null);
const tvByReq = req => tvByKey(U.parseCookies(req.headers.cookie).tvk);
const tvCookie = (req, key) => `tvk=${key}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${3600 * 24 * 3650}${req.secure ? '; Secure' : ''}`;
function cleanPairs() { const now = Date.now(); for (const [k, p] of tvPairs) if (p.exp < now) tvPairs.delete(k); }

// ТВ просить код підключення (показує його на екрані великими цифрами)
app.post('/api/tv/pair', h(() => {
  cleanPairs();
  if (tvPairs.size > 50) bad('Забагато запитів на підключення. Спробуйте за кілька хвилин.');
  let code; do { code = String(crypto.randomInt(100000, 1000000)); } while ([...tvPairs.values()].some(p => p.code === code));
  const token = crypto.randomBytes(16).toString('hex');
  tvPairs.set(token, { code, exp: Date.now() + 15 * 60 * 1000 });
  return { code, token, expires_in: 900 };
}));
// ТВ чекає, поки вчитель введе код; після підтвердження отримує постійний ключ (cookie)
app.get('/api/tv/pair/:token', (req, res) => {
  cleanPairs();
  const p = tvPairs.get(req.params.token);
  if (!p) return res.status(410).json({ error: 'Код застарів' });
  if (!p.key) return res.json({ waiting: true });
  tvPairs.delete(req.params.token);
  res.setHeader('Set-Cookie', tvCookie(req, p.key));
  res.json({ ok: true, key: p.key });
});
// Вчитель вводить код з екрана телевізора
app.post('/api/tv/claim', auth, teacher, h(req => {
  cleanPairs();
  const code = String(req.body.code || '').replace(/\D/g, '');
  const p = [...tvPairs.values()].find(x => x.code === code && !x.key);
  if (!p) bad('Код не знайдено або він застарів. Перевірте цифри на екрані телевізора.');
  const name = String(req.body.name || '').trim().slice(0, 60) || 'Телевізор ' + (get('SELECT COUNT(*) n FROM tvs').n + 1);
  p.key = crypto.randomBytes(24).toString('hex');
  const id = run('INSERT INTO tvs(name,key) VALUES(?,?)', name, p.key).lastInsertRowid;
  io.to('teacher').emit('devices:changed');
  return { ok: true, id, name };
}));
app.get('/api/tvs', auth, teacher, h(() => {
  const on = new Set(tvSockets.values());
  return all('SELECT id, name, last_seen, created_at FROM tvs ORDER BY id').map(t => ({ ...t, online: on.has(t.id) }));
}));
app.put('/api/tvs/:id', auth, teacher, h(req => {
  run('UPDATE tvs SET name=? WHERE id=?', String(req.body.name || '').trim().slice(0, 60) || 'Телевізор', req.params.id);
  return { ok: true };
}));
app.delete('/api/tvs/:id', auth, teacher, h(req => {
  run('DELETE FROM tvs WHERE id=?', req.params.id);
  io.to('tv:' + req.params.id).emit('tv:unpaired');
  for (const [sid, tid] of tvSockets) if (tid === +req.params.id) io.sockets.sockets.get(sid)?.disconnect(true);
  return { ok: true };
}));
// Що зараз показувати на телевізорі
app.get('/api/tv/state', h(req => {
  const t = tvByReq(req);
  if (!t) { const e = new Error('Телевізор не підключено'); e.status = 401; throw e; }
  const s = get(`SELECT s.id, s.mode, s.demo, c.name class_name, l.title lesson_title FROM sessions s
    JOIN classes c ON c.id=s.class_id LEFT JOIN lessons l ON l.id=s.lesson_id WHERE s.status='active' ORDER BY s.id DESC LIMIT 1`);
  if (s) {
    s.demo = JSON.parse(s.demo || '{}');
    if (s.demo.material_id) s.demo.material = get('SELECT id, kind, title, url, mime FROM materials WHERE id=?', s.demo.material_id);
  }
  const frame = s && tvFrame && tvFrame.session_id === s.id ? tvFrame : null;
  return { tv: { id: t.id, name: t.name }, session: s || null, frame };
}));
app.get('/tv', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'tv.html')));

// ======================================================================
// Статика
// ======================================================================
// Довідка всередині системи (збирає docs/build-help.py): учневі — лише його, вчителю — усі
const HELP_DIR = path.join(__dirname, 'help');
app.get('/api/guide/:name', auth, h((req, res) => {
  const n = req.params.name;
  if (!['student', 'teacher', 'admin', 'mobile'].includes(n) || (n !== 'student' && req.user.role !== 'teacher')) { res.status(404).json({ error: 'Не знайдено' }); return; }
  res.sendFile(n + '.html', { root: HELP_DIR });
}));
app.use('/help/img', auth, express.static(path.join(HELP_DIR, 'img'), { maxAge: '1d' }));
app.use('/uploads/screens', auth, teacher, express.static(path.join(UPLOADS, 'screens'), { setHeaders: Sec.uploadHeaders }));
// Телевізор (без облікового запису) може відкривати лише матеріали уроків (відео, зображення презентації)
const uploadsStatic = express.static(UPLOADS, { setHeaders: Sec.uploadHeaders });
app.use('/uploads', (req, res, next) => {
  if (U.verifyToken(U.parseCookies(req.headers.cookie).tok) || !tvByReq(req)) return next();
  let p; try { p = decodeURIComponent(req.path); } catch { return next(); }
  if (get('SELECT 1 FROM materials WHERE url=?', '/uploads' + p)) return uploadsStatic(req, res, next);
  next();
});
app.use('/uploads', auth, uploadsStatic);
app.use('/vendor/pdfjs', express.static(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build')));
app.use(express.static(path.join(__dirname, '..', 'public')));

// ======================================================================
// Реальний час (Socket.IO)
// ======================================================================
const online = new Map();        // userId -> Map(socketId -> {pc})
const deviceSockets = new Map(); // deviceId -> socketId
const expectedExit = new Set();   // кіоски, які закрито за командою вчителя (не тривога)

// Адреса клієнта сокета з тими самими правилами довіри до проксі, що й для звичайних запитів
const socketIp = socket => Sec.cleanIp(require('proxy-addr')(socket.request, app.get('trust proxy fn')));
io.use((socket, next) => { try { socketAuth(socket, next); } catch (e) { console.error(e); next(new Error('auth')); } });
function socketAuth(socket, next) {
  if (socket.handshake.auth?.tv) {
    const t = tvByKey(U.parseCookies(socket.handshake.headers.cookie).tvk || socket.handshake.auth?.tvKey);
    if (!t) return next(new Error('tv'));
    socket.tv = t; return next();
  }
  const dk = socket.handshake.auth?.deviceKey;
  if (dk) {
    const d = deviceByKey(dk); if (!d) return next(new Error('device'));
    socket.device = d; return next();
  }
  const p = U.verifyToken(U.parseCookies(socket.handshake.headers.cookie).tok || socket.handshake.auth?.token);
  if (!p) return next(new Error('auth'));
  const u = get('SELECT id, role, name, class_id, active, tok_ver, pc_logout_at FROM users WHERE id=?', p.uid);
  if (!u || !u.active || (p.v || 0) !== u.tok_ver || (p.pc && u.pc_logout_at && (p.iat || 0) <= u.pc_logout_at)) return next(new Error('auth'));
  socket.user = { id: u.id, role: u.role, name: u.name, class_id: u.class_id }; socket.pc = p.pc || null;
  next();
}

// Порушення на ПК учня: у лог уроку, вчителю — сигнал, учням за цим ПК — попередження
function violation(pc, kind, detail, host) {
  const s = get("SELECT * FROM sessions WHERE status='active' ORDER BY id DESC LIMIT 1"); if (!s) return;
  if (kind === 'ai') {
    if (aiPolicyOf(s) !== 'deny') return;
    // Посилання дав сам учитель — не порушення
    const h = String(host || '').toLowerCase().replace(/^www\./, '');
    const given = [...all('SELECT url FROM session_links WHERE session_id=?', s.id), ...all('SELECT url FROM materials WHERE lesson_id=?', s.lesson_id)].map(x => Sites.normSite(x.url).split('/')[0]).filter(x => x.includes('.'));
    if (h && AI.inHosts(h, given)) return;
  }
  const who = [...all('SELECT student_id id FROM seating WHERE session_id=? AND computer_no=?', s.id, pc).map(r => r.id)];
  for (const [id, m] of online) if (!who.includes(id) && [...m.values()].some(v => +v.pc === pc) && get('SELECT 1 FROM users WHERE id=? AND class_id=?', id, s.class_id)) who.push(id);
  const r = Violations.add(s.id, pc, who, kind, detail); if (!r) return;
  if (r.fresh && kind !== 'exit') {
    io.to('teacher').emit('violation', r.row);
    const { names, students, ...pub } = r.row;
    for (const id of who) io.to('user:' + id).emit('violation', pub);
  } else io.to('teacher').emit('live:changed', {});
}

io.on('connection', socket => {
  // Помилка в обробнику (зіпсовані або порожні дані від клієнта) — у журнал, сервер працює далі
  const on = socket.on.bind(socket);
  socket.on = (ev, fn) => on(ev, (...a) => { try { fn(...a); } catch (e) { console.error(`Сокет, подія «${ev}»:`, e.message); } });
  if (socket.tv) {
    const t = socket.tv;
    tvSockets.set(socket.id, t.id);
    socket.join('tvs'); socket.join('tv:' + t.id);
    run('UPDATE tvs SET last_seen=CURRENT_TIMESTAMP WHERE id=?', t.id);
    io.to('teacher').emit('devices:changed');
    socket.on('disconnect', () => { tvSockets.delete(socket.id); run('UPDATE tvs SET last_seen=CURRENT_TIMESTAMP WHERE id=?', t.id); io.to('teacher').emit('devices:changed'); });
    // трансляція екрана вчителя: телевізор — ще один глядач (як учнівський ПК)
    socket.on('rtc:want', () => io.to('teacher').emit('rtc:want', { sid: socket.id, tv: t.id }));
    socket.on('rtc:signal', ({ to, data } = {}) => {
      const target = io.sockets.sockets.get(to);
      if (target?.user?.role === 'teacher') target.emit('rtc:signal', { from: socket.id, data });
    });
    return;
  }
  if (socket.device) {
    const d = socket.device;
    deviceSockets.set(d.id, socket.id);
    expectedExit.delete(d.id);
    socket.join('devices'); socket.join('device:' + d.id);
    // ім'я ПК оновлюється при кожному підключенні (якщо комп'ютер перейменували)
    const host = String(socket.handshake.auth?.hostname || '').slice(0, 64);
    const kver = String(socket.handshake.auth?.version || '').slice(0, 20);
    run('UPDATE devices SET last_seen=CURRENT_TIMESTAMP, name=COALESCE(NULLIF(?, \'\'), name), kiosk_version=COALESCE(NULLIF(?, \'\'), kiosk_version), ip=? WHERE id=?', host, kver, socketIp(socket), d.id);
    // офлайн-коди, використані на ПК без зв'язку, більше не діють
    const used = Math.floor(+socket.handshake.auth?.counter) || 0;
    if (used > 0) run('UPDATE devices SET hotp_used=MAX(hotp_used, MIN(hotp_counter, ?)) WHERE id=?', used, d.id);
    io.to('teacher').emit('devices:changed');
    socket.on('disconnect', () => {
      if (deviceSockets.get(d.id) === socket.id) deviceSockets.delete(d.id);
      io.to('teacher').emit('devices:changed');
      // Учень закрив кіоск / вимкнув чи перезавантажив ПК посеред уроку? (15 с — на випадок короткого збою мережі)
      setTimeout(() => {
        if (deviceSockets.has(d.id) || expectedExit.has(d.id) || get("SELECT 1 FROM devices WHERE id=? AND update_state='оновлюється…'", d.id)) return;
        if (get("SELECT 1 FROM sessions WHERE status='active'")) { notifyTeachers(`⚠️ ПК ${d.computer_no}: кіоск зник під час уроку (закрито, перезавантаження або немає мережі)`); violation(d.computer_no, 'exit', ''); }
      }, 15000);
    });
    setTimeout(() => softScan(d.id).catch(e => console.error('Перевірка програм:', e.message)), +process.env.SOFT_START_MS || 20000).unref();   // перевірка після кожного ввімкнення ПК
    socket.on('device:locked', locked => { run('UPDATE devices SET locked=? WHERE id=?', locked ? 1 : 0, d.id); io.to('teacher').emit('devices:changed'); });
    socket.on('device:killed', name => violation(d.computer_no, 'app', name));   // кіоски до 1.8.0
    socket.on('device:violation', v => { if (['app', 'ai', 'site'].includes(v?.kind)) violation(d.computer_no, v.kind, v.detail, v.host); });
    return;
  }
  const u = socket.user;
  socket.join('user:' + u.id);
  if (u.role === 'teacher') socket.join('teacher');
  else {
    socket.join('class:' + u.class_id);
    if (!online.has(u.id)) online.set(u.id, new Map());
    online.get(u.id).set(socket.id, { pc: socket.pc });
    io.to('teacher').emit('presence', { student_id: u.id, online: true, pc: socket.pc });
  }

  socket.on('disconnect', () => {
    if (u.role !== 'student') return;
    const m = online.get(u.id); if (m) { m.delete(socket.id); if (!m.size) online.delete(u.id); }
    io.to('teacher').emit('presence', { student_id: u.id, online: online.has(u.id), pc: socket.pc });
  });

  // Учень залишив вікно під час демонстрації/блокування
  socket.on('focus', ({ lost } = {}) => {
    if (u.role !== 'student') return;
    if (lost) focusAlerts.set(u.id, new Date().toISOString()); else focusAlerts.delete(u.id);
    // Коротке мигання вікна — не порушення; понад 3 с — записуємо
    clearTimeout(socket.focusTimer);
    if (lost && socket.pc) socket.focusTimer = setTimeout(() => { if (focusAlerts.has(u.id)) violation(+socket.pc, 'focus', ''); }, 3000);
    io.to('teacher').emit('focus', { student_id: u.id, name: u.name, lost, pc: socket.pc });
  });

  // Синхронізація демонстрації (сторінка презентації, відео)
  socket.on('demo:state', data => {
    if (u.role !== 'teacher' || !data) return;
    const s = get("SELECT * FROM sessions WHERE id=?", data.session_id); if (!s) return;
    run('UPDATE sessions SET demo=? WHERE id=?', JSON.stringify(data.demo || {}), s.id);
    io.to('class:' + s.class_id).emit('demo:state', data.demo);
    io.to('tvs').emit('demo:state', data.demo);
  });
  // Сторінка PDF-презентації, яку браузер вчителя вже намалював, — картинкою на телевізори
  // (телевізорам не потрібен PDF.js: працює навіть на старих смарт-ТВ)
  socket.on('tv:frame', data => {
    if (u.role !== 'teacher' || !data || typeof data.img !== 'string' || !data.img.startsWith('data:image/') || data.img.length > 3_000_000) return;
    tvFrame = { session_id: +data.session_id, material_id: +data.material_id, page: +data.page || 1, img: data.img };
    io.to('tvs').emit('tv:frame', tvFrame);
  });

  // WebRTC-сигналізація для демонстрації екрана вчителя (1 -> багато)
  socket.on('rtc:want', () => { if (u.role === 'student') io.to('teacher').emit('rtc:want', { sid: socket.id, student_id: u.id }); });
  socket.on('rtc:signal', ({ to, data } = {}) => {
    // учень може надсилати сигнали лише вчителю, вчитель — будь-кому
    const target = io.sockets.sockets.get(to);
    if (!target) return;
    if (u.role !== 'teacher' && target.user?.role !== 'teacher') return;
    target.emit('rtc:signal', { from: socket.id, data });
  });
});

const lessonNow = () => !!get("SELECT 1 FROM sessions WHERE status='active'");
Backup.start(lessonNow); Cleanup.start(lessonNow);
server.listen(PORT, () => console.log(`Навчальна система запущена: http://localhost:${PORT}`));
