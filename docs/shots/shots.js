// Знімки екрана для інструкцій (docs/img). Запускає окремий сервер з демо-класом, проводить «урок» і фотографує всі сторінки.
//   node docs/shots/shots.js            усі знімки
//   node docs/shots/shots.js s-finish   лише ті, чиї назви містять цей текст (сам «урок» проходить повністю)
// Далі: python3 docs/build-help.py && node docs/shots/pdf.js
// Потрібні: playwright (Chromium), порт 3000 вільний. Справжні дані сервера не зачіпаються: база тимчасова.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.join(__dirname, '..', '..'), IMG = path.join(ROOT, 'docs', 'img');
const ioc = require(require.resolve('socket.io-client', { paths: [path.join(ROOT, 'kiosk'), ROOT, process.env.SIO || ROOT] }));
const only = process.argv.slice(2);
const HOST = '192.168.1.10', URL0 = `http://${HOST}:3000`, LOCAL = 'http://127.0.0.1:3000', TPW = 'infoklas-demo';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ik-shots-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let br, db;

// ---------- Позначки з номерами ----------
async function shoot(page, name, { clip, pad = 0, marks = [], fit = false, max = 9000 } = {}) {
  if (only.length && !only.some(o => name.includes(o))) return;
  await page.evaluate(() => { document.querySelector('#toasts')?.remove(); document.activeElement?.blur?.(); });
  await page.waitForTimeout(120);
  const vp = page.viewportSize();
  if (fit) {   // уся сторінка або все вікно діалогу
    const h = await page.evaluate(() => { const m = document.querySelector('.modal'); return m ? m.scrollHeight + 80 : document.documentElement.scrollHeight; });
    await page.setViewportSize({ width: vp.width, height: Math.min(max, Math.max(h, vp.height)) }); await page.waitForTimeout(250);
  }
  // закріплена шапка не повинна закривати розділ, який знімаємо
  if (clip && !clip.startsWith('.modal')) await page.addStyleTag({ content: '.topbar{position:static!important}' });
  if (clip) { const l = page.locator(clip).first(); await l.waitFor(); await l.scrollIntoViewIfNeeded(); const b = await l.boundingBox();
    if (b.height + 2 * pad + 90 > page.viewportSize().height) { await page.setViewportSize({ width: vp.width, height: Math.ceil(b.height + 2 * pad + 180) }); await page.waitForTimeout(250); await l.scrollIntoViewIfNeeded(); } }
  for (const [sel, n] of marks) {
    const b = await page.locator(sel).first().boundingBox();
    if (!b) throw new Error(`${name}: немає «${sel}»`);
    await page.evaluate(([b, n]) => {
      const d = document.createElement('div'); d.className = 'shot-mark';
      const x = Math.max(3, b.x - 4), y = Math.max(3, b.y - 4), w = Math.min(innerWidth - 3, b.x + b.width + 4) - x;
      d.style.cssText = `position:fixed;z-index:99999;pointer-events:none;box-sizing:border-box;left:${x}px;top:${y}px;width:${w}px;height:${b.height + 8}px;border:3px solid #f76707;border-radius:9px;box-shadow:0 0 0 2px #fff8,0 2px 10px #f7670755`;
      const left = Math.max(-x, -13), top = Math.max(-y, -13);
      d.innerHTML = `<span style="position:absolute;left:${left}px;top:${top}px;width:22px;height:22px;border-radius:50%;background:#f76707;color:#fff;font:700 13px/22px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff">${n}</span>`;
      document.documentElement.append(d);
    }, [b, n]);
  }
  const o = { path: path.join(IMG, name) };
  if (/\.jpg$/.test(name)) { o.type = 'jpeg'; o.quality = 85; }
  if (clip) {
    const b = await page.locator(clip).first().boundingBox(), v = page.viewportSize(), x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad);
    o.clip = { x, y, width: Math.min(v.width, b.x + b.width + pad) - x, height: Math.min(v.height, b.y + b.height + pad) - y };
  }
  await page.screenshot(o);
  await page.evaluate(() => document.querySelectorAll('.shot-mark').forEach(x => x.remove()));
  if (page.viewportSize().height !== vp.height) await page.setViewportSize(vp);
  console.log('✓', name);
}
const M = { clip: '.modal', fit: true };
// текст у редакторі «як у Word» усередині вікна
const rich = async (p, t) => { await p.locator('.modal [contenteditable]').first().click(); await p.keyboard.insertText(t.replace(/\*\*/g, '')); };
const closeModal = p => p.evaluate(() => document.querySelectorAll('.modal-bg').forEach(x => x.querySelector('.modal-x').click()));

// ---------- Кіоск (імітація: папка, програми, знімок екрана) ----------
function fakeKiosk({ pc, host, files, shot }) {
  const nop = () => {};
  window.kiosk = { computerNo: pc, hostname: host, isKiosk: true, openUrl: nop, closeUrl: nop, setLayout: nop, loggedIn: nop, loggedOut: nop,
    capture: async () => shot,
    apps: { list: async () => [{ id: 'w', icon: '📝', name: 'Word' }, { id: 'lw', icon: '📄', name: 'LibreOffice Writer' }, { id: 's', icon: '🐱', name: 'Scratch' }, { id: 'p', icon: '🎨', name: 'Paint' }], launch: async () => ({ ok: true }), openFile: async () => ({ ok: true }) },
    folder: { info: async o => ({ path: ['Documents', 'InfoKlas', o.student, o.lesson].join('/'), files: [] }), write: async () => ({}), open: async () => ({}), markSent: async () => ({}),
      collect: async () => (files || []).map(f => ({ name: f.name, size: f.b64.length, mtimeMs: 1, sent: false, data: Uint8Array.from(atob(f.b64), c => c.charCodeAt(0)) })) } };
}
async function open(o = {}) {
  const c = await br.newContext({ viewport: o.vp || { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: 'uk-UA', timezoneId: 'Europe/Kyiv', reducedMotion: 'reduce', hasTouch: !!o.app, isMobile: !!o.app });
  c.setDefaultTimeout(8000);
  const p = await c.newPage(); p.on('pageerror', e => console.log('  ПОМИЛКА СТОРІНКИ:', e.message)); p.on('dialog', d => d.accept());
  await p.addInitScript(() => { try { const g = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return /guide|seen/i.test(k) ? '1' : g.call(this, k); }; } catch {} });
  if (o.kiosk) await p.addInitScript(fakeKiosk, o.kiosk);
  if (o.app) await p.addInitScript(u => { window.InfoKlasApp = { server: () => u, notify() {}, reload() {}, changeServer() {}, saveServer() {}, saveFile() {} }; }, URL0);
  await p.goto(URL0 + '/#/login'); await p.waitForSelector('.login-card');
  if (o.login) {
    const r = await p.evaluate(b => fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(x => x.json()), { login: o.login, password: o.pw, pc: o.kiosk?.pc || null, host: o.kiosk?.host || null, client: o.kiosk ? 'kiosk' : 'web' });
    if (!r.ok) throw new Error(JSON.stringify(r));
    await p.goto('about:blank'); await p.goto(URL0 + '/#/'); await p.waitForSelector('.topbar');
  }
  p.api = (url, body, method) => p.evaluate(async ([u, b, m]) => { const r = await fetch('/api' + u, { method: m || (b ? 'POST' : 'GET'), headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (j.error) throw new Error(u + ': ' + j.error); return j; }, [url, body, method]);
  p.go = async (h, sel) => { await closeModal(p); await p.goto('about:blank'); await p.goto(URL0 + '/#' + h); await p.waitForSelector(sel); await p.waitForTimeout(350); };
  return p;
}

// ---------- Матеріали уроку ----------
const writer = (hl, big) => `<style>body{margin:0;font:15px Arial,sans-serif;background:#e9ebee}.b{background:#f6f7f9;border-bottom:1px solid #ccd;padding:8px 12px;display:flex;gap:8px}.b span{border:1px solid #bcc3cf;border-radius:4px;padding:3px 9px;background:#fff}.b .o{outline:3px solid #f76707}.p{background:#fff;margin:22px auto 0;width:${big ? 760 : 480}px;height:${big ? 620 : 190}px;padding:${big ? 70 : 26}px;box-sizing:border-box;box-shadow:0 1px 5px #0003;line-height:1.6}h3{font-size:${big ? 24 : 21}px;margin:0 0 12px}mark{background:#9fd0ff}</style>
  <div class="b"><span class="${hl === 5 ? 'o' : ''}">Arial ▾</span><span class="${hl === 5 ? 'o' : ''}">16 ▾</span><span class="${hl === 5 ? 'o' : ''}"><b>Ж</b></span><span><i>К</i></span><span><u>П</u></span></div>
  <div class="p"><h3>${hl === 4 ? '<mark>Моє улюблене заняття</mark>' : 'Моє улюблене заняття'}</h3>${big ? 'Я люблю малювати комікси. Мої герої — <b style="color:#e03131">кіт-супергерой</b> і його друг робот. Щовихідних я малюю нову сторінку, а потім показую друзям.' : 'Я люблю малювати комікси…'}</div>`;
async function assets() {
  const p = await (await br.newContext({ viewport: { width: 640, height: 270 }, deviceScaleFactor: 2 })).newPage(), out = {};
  for (const k of [4, 5]) { await p.setContent(writer(k)); fs.writeFileSync(path.join(DATA, 'uploads', `step${k}.png`), await p.screenshot()); }
  await p.setViewportSize({ width: 1200, height: 720 }); await p.setContent(writer(0, true));
  out.shot = 'data:image/jpeg;base64,' + (await p.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
  const sl = (h, li) => `<section><h1>${h}</h1><ul>${li.map(x => `<li>${x}</li>`).join('')}</ul></section>`;
  await p.setContent(`<style>@page{size:1280px 720px;margin:0}body{margin:0}section{box-sizing:border-box;width:1280px;height:720px;padding:80px 90px;break-inside:avoid;font:36px/1.7 Arial,sans-serif;background:#fff}h1{font-size:64px;margin:0 0 30px}</style>`
    + sl('Форматування шрифту', ['Інформатика, 6 клас', 'Навчимося оформлювати текст'])
    + sl('Властивості шрифту', ['<b>Гарнітура</b> — назва шрифту (Arial, Times New Roman)', '<b>Розмір</b> — висота літер у пунктах', '<b>Накреслення</b> — <b>жирний</b>, <i>курсив</i>, <u>підкреслений</u>', '<b>Колір</b> тексту'])
    + sl('Спробуй!', ['Виділи заголовок', 'Обери Arial, 16, жирний']));
  fs.writeFileSync(path.join(DATA, 'uploads', 'pres.pdf'), await p.pdf({ width: '1280px', height: '720px', printBackground: true }));
  // .docx: найменший правильний документ
  const { makeZip } = require(path.join(ROOT, 'server', 'zip.js'));
  const para = (t, b) => `<w:p><w:r>${b ? '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>' : ''}<w:t>${t}</w:t></w:r></w:p>`;
  const zip = makeZip([
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${para('Моє улюблене заняття', 1)}${para('Я люблю малювати комікси. Мої герої — кіт-супергерой і його друг робот.')}${para('Щовихідних я малюю нову сторінку, а потім показую друзям.')}</w:body></w:document>`],
  ].map(([name, t]) => ({ name, data: Buffer.from(t) })));
  out.docx = zip.toString('base64'); fs.writeFileSync(path.join(DATA, 'uploads', 'start.docx'), zip); fs.writeFileSync(path.join(DATA, 'uploads', 'sample.xlsx'), zip);
  await p.context().close(); return out;
}

async function main() {
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'server', 'index.js')], { env: { ...process.env, SOFT_START_MS: 9e6, SOFT_NOTIFY_MS: 9e6, DATA_DIR: DATA, TEACHER_PASSWORD: TPW, PORT: '3000' }, stdio: ['ignore', 'ignore', 'inherit'] });
  const socks = [];
  try {
    for (let i = 0; ; i++) { if (srv.exitCode !== null) throw new Error('сервер не запустився (порт 3000 зайнятий?)'); try { await fetch(LOCAL + '/api/system/ping'); break; } catch { if (i > 50) throw new Error('сервер не відповідає'); await sleep(200); } }
    br = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--no-proxy-server', '--lang=uk'], env: { ...process.env, LANGUAGE: 'uk' } });
    db = new DatabaseSync(path.join(DATA, 'school.db')); db.exec('PRAGMA busy_timeout=4000');
    const A = await assets();
    const sql = (q, ...a) => db.prepare(q).run(...a), one = (q, ...a) => db.prepare(q).get(...a);

    // ---------- дані ----------
    const T = await open({ login: 'teacher', pw: TPW });
    await T.api('/classes/1/students', { names: 'Гончаренко Дмитро\nЗінченко Вероніка\nЛитвиненко Назар\nОстапенко Дарина\nПетренко Олександр\nСавченко Анна' });
    const course = one('SELECT id FROM courses').id;
    await T.api('/classes', { name: '7-Б', course_id: course });
    const id = n => one('SELECT id FROM users WHERE name LIKE ?', n + '%').id;
    const login = n => { const u = one('SELECT login, pw_plain pw FROM users WHERE name LIKE ?', n + '%'); return { login: u.login, pw: u.pw }; };
    const step = n => one('SELECT id FROM steps WHERE lesson_id=1 AND position=?', n).id;
    for (const [k, cap] of [[4, 'Заголовок виділено синім'], [5, 'Шрифт Arial, розмір 16, кнопка «Ж»']]) sql('UPDATE steps SET text=text||? WHERE id=?', `\n![${cap}](/uploads/step${k}.png)`, step(k));
    const mat = (kind, title, file, mime) => sql('INSERT INTO materials(lesson_id,kind,title,filename,url,mime) VALUES(1,?,?,?,?,?)', kind, title, file, /^http/.test(file) ? file : '/uploads/' + file, mime);
    mat('presentation', 'Презентація: Форматування шрифту', 'pres.pdf', 'application/pdf'); mat('workfile', 'Заготовка — Моє хобі.docx', 'start.docx', ''); mat('workfile', 'Приклад оформлення.xlsx', 'sample.xlsx', ''); mat('link', 'Відео: як змінити шрифт', 'https://www.youtube.com/@infoklas', '');
    const today = new Date().toLocaleDateString('sv', { timeZone: 'Europe/Kyiv' });
    await T.api('/sessions/missed', { class_id: 1, lesson_id: 3, date: today, reason: 'Повітряна тривога' });
    [['Андрієнко', 9], ['Бондар', 7], ['Гончаренко', 11], ['Зінченко', 8], ['Ковальчук', 6], ['Литвиненко', 10], ['Мельник', 12], ['Остапенко', 8]].forEach(([n, v]) => sql("INSERT INTO grades(student_id,lesson_id,kind,value,comment) VALUES(?,2,'Домашня робота',?,'')", id(n), String(v)));
    const due = new Date(Date.now() + 6 * 864e5).toISOString().slice(0, 10);

    const names = ['PC01', 'PC02', 'PC03', 'PC04', 'PC05', 'PC06'];
    for (let i = 1; i <= 6; i++) {
      const d = await fetch(LOCAL + '/api/device/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'teacher', password: TPW, computer_no: i, name: 'KAB12-' + names[i - 1] }) }).then(r => r.json());
      if (i < 6) socks.push(ioc.io(LOCAL, { auth: { deviceKey: d.key, hostname: 'KAB12-' + names[i - 1], version: '1.9.0' }, transports: ['websocket'] }));
      if (i < 6) {   // програми, «встановлені» на ПК
        const soft = (id, scope, name, exe, o) => ({ id, scope, kind: 'program', name, publisher: '', version: '', exes: [exe], path: '', autostart: false, ...o });
        const have = [soft('reg:HKLM:Chrome', 'machine', 'Google Chrome', 'chrome.exe'), ...(i % 2 ? [soft('reg:HKCU:roblox', 'user', 'Roblox Player', 'RobloxPlayerBeta.exe', { autostart: true })] : []), ...(i === 4 ? [soft('file:C:\\d.exe', 'user', 'Discord.exe', 'discord.exe', { kind: 'file' })] : [])];
        socks[socks.length - 1].on('device:software-scan', (o, cb) => cb({ items: have, admin: false, partial: false }));
      }
    }
    const kiosk = (pc, files) => ({ pc, host: 'KAB12-' + names[pc - 1], shot: A.shot, files });

    // ---------- до уроку: вхід, блокування, реєстрація ----------
    const fill = async (p, l, w) => { await p.fill('[name=login]', l); await p.fill('[name=password]', w); };
    let p = await open(); await fill(p, 'teacher', 'xxxxxxxxxx');
    await shoot(p, 'a-login-teacher.jpg', { marks: [['[name=login]', 1], ['[name=password]', 2], ['.login-card .btn.primary', 3]] });
    await fill(p, '', ''); await shoot(p, 's-login-home.jpg', { marks: [['.pc-home', 1]] });
    const html = async (file, vp, init, q = '') => { const c = await br.newContext({ viewport: vp, deviceScaleFactor: 2 }), x = await c.newPage(); await x.addInitScript(init.fn, init.arg); await x.goto('file://' + path.join(ROOT, file) + q); return x; };
    const D = { width: 1280, height: 800 }, PH = { width: 412, height: 839 };
    p = await html('kiosk/lock.html', D, { fn: fakeKiosk, arg: kiosk(2) }, '?pc=2'); await shoot(p, 'k-lock.jpg', { marks: [['#code', 1]] });
    p = await html('kiosk/setup.html', D, { fn: fakeKiosk, arg: kiosk(3) });
    await p.fill('[name=server]', URL0); await p.fill('[name=computer_no]', '3'); await fill(p, 'teacher', 'xxxxxxxxxx');
    await shoot(p, 'k-setup.png', { marks: [['[name=server]', 1], ['[name=computer_no]', 2], ['[name=login]', 3], ['button', 4]] });
    const app = { fn: u => { window.InfoKlasApp = { server: () => u }; }, arg: HOST + ':3000' };
    p = await html('android/app/src/main/assets/setup.html', PH, app); await shoot(p, 'p-setup.png', { marks: [['#u', 1], ['button', 2]] });
    p = await html('android/app/src/main/assets/offline.html', PH, app, `?server=${encodeURIComponent(URL0)}&err=net::ERR_CONNECTION_REFUSED`); await shoot(p, 'p-offline.png', { marks: [['button.p', 1], ['button:not(.p)', 2]] });
    p = await open({ kiosk: kiosk(2) }); await fill(p, login('Мельник').login, 'xxxxxxx');
    await shoot(p, 's-login.jpg', { marks: [['.pc-big', 1], ['[name=login]', 2], ['[name=password]', 3], ['.login-card .btn.primary', 4]] });

    // ---------- урок: розсадка, кроки, запитання ----------
    const sid = (await T.api('/sessions', { class_id: 1, lesson_id: 1, computers: 5 })).id;
    await T.api(`/sessions/${sid}/attendance/all`, { status: 'present' });
    const seats = [['Зінченко', 'Бондар', 'Гончаренко'], ['Мельник', 'Петренко', 'Савченко'], ['Литвиненко', 'Остапенко'], ['Шевченко', 'Ковальчук'], ['Андрієнко', 'Ткаченко']];
    for (const [i, g] of seats.entries()) for (const [k, n] of g.entries()) await T.api(`/sessions/${sid}/seating`, { student_id: id(n), computer_no: i + 1, role: k ? 'navigator' : 'driver' }, 'PUT');
    await T.api('/homework', { class_id: 1, lesson_id: 1, text: one('SELECT homework FROM lessons WHERE id=1').homework, due });
    const files = [{ name: 'Моє хобі.docx', b64: A.docx }, { name: 'нотатки.txt', b64: Buffer.from('Ідеї: кіт-супергерой, робот.').toString('base64') }];
    const P = []; const done = [5, 6, 3, 2, 8];
    for (let i = 0; i < 5; i++) { P[i] = await open({ ...login(seats[i][0]), kiosk: kiosk(i + 1, i === 4 ? files.slice(0, 1) : []) }); for (let k = 1; k <= done[i]; k++) await P[i].api('/progress', { step_id: step(k), done: true }); }
    const [, artem, nazar, , maria] = P;
    const ex = (await T.api('/explanations', { step_id: step(5), text: 'Розмір — це **число поруч із назвою шрифту** на панелі «Форматування» (зазвичай там стоїть 11 або 12). Спочатку **виділи текст**, потім клацни на це число і вибери **16**.' })).id;
    for (const n of ['Бондар', 'Ткаченко', 'Шевченко', 'Мельник', 'Зінченко']) sql('INSERT INTO stars(explanation_id,student_id,value) VALUES(?,?,5)', ex, id(n));
    await T.api(`/sessions/${sid}/open-url`, { url: 'https://naurok.com.ua/test/join?gamecode=123456', title: 'Тест: форматування тексту', lock: true });

    // ---------- учень ----------
    p = await open({ kiosk: kiosk(2), vp: { width: 1280, height: 900 } }); await p.waitForSelector('[data-n="2"]'); await p.click('[data-n="2"]'); await p.locator('.pin-in').first().fill('1234');
    await shoot(p, 's-login-pin.jpg', { marks: [['.pin-count', 1], ['#pins', 2], ['#pgo', 3]] });
    await nazar.go('/', '.now-card');
    await shoot(nazar, 's-home.png', { marks: [['.now-card .btn', 1], ['.progress.big', 2], ['.grid2 .card:nth-child(2)', 3]] });
    await shoot(nazar, 's-path.png', { clip: '.path', pad: 16, marks: [['.unit-head', 1], ['.lessons li', 2]] });
    await shoot(nazar, 's-legend.png', { clip: '.legend', pad: 4 });
    await nazar.go('/lesson/1', '#steps .step.current'); await nazar.waitForSelector('.app-btn');
    await shoot(nazar, 's-lesson-top.png', { marks: [['.group-bar', 1], ['.goals', 2]] });
    // посилання й папка — два сусідні розділи
    await nazar.evaluate(() => { const a = document.querySelector('.link-row').closest('.card'), w = document.createElement('div'); w.id = 'shot-lf'; a.before(w); w.append(a, document.querySelector('#workbox')); });
    await shoot(nazar, 's-links-folder.png', { clip: '#shot-lf', pad: 14, marks: [['.link-row', 1], ['#open-folder', 2], ['#workbox .files', 3], ['#send-folder', 4]] });
    await shoot(nazar, 's-steps.png', { clip: '.work', pad: 12, marks: [['.step.current .chk', 1], ['.step.current .help-btn', 2], ['#pin', 3], ['.done-list', 4]] });
    await nazar.click('.step.current .help-btn'); await nazar.waitForSelector('#ask');
    await shoot(nazar, 's-help-popup.png', { ...M, marks: [['#q', 1], ['#ask', 2]] }); await closeModal(nazar);
    await P[1].go('/lesson/1', '#steps .step.current');
    await P[0].go('/lesson/1', '#steps .step.current'); await P[0].api('/progress', { step_id: step(5), done: false }); await P[0].go('/lesson/1', '#steps .step.current');
    await P[0].click('.step.current .help-btn'); await P[0].waitForSelector('.ex');
    await shoot(P[0], 's-explanations.png', { ...M, marks: [['.ex', 1], ['.ex .stars', 2]] }); await closeModal(P[0]); await P[0].api('/progress', { step_id: step(5), done: true });
    const mini = await open({ ...login('Литвиненко'), kiosk: kiosk(3), vp: { width: 390, height: 250 } }); await mini.go('/mini/1', '.mini-actions'); await shoot(mini, 's-mini.png');
    await artem.api('/help', { step_id: step(7), question: 'Не можу знайти, де вибрати колір' });

    // завершення роботи — Марія, ПК 5
    await maria.go('/lesson/1', '#fin:not([disabled])');
    for (const [i, v] of [[0, 2], [1, 2], [2, 1]]) await maria.click(`.tl[data-i="${i}"] [data-v="${v}"]`);
    await maria.fill('#refl', 'Найскладніше було знайти, де змінюється колір');
    await shoot(maria, 's-finish.png', { clip: '#finish', pad: 14, marks: [['.self', 1], ['#refl', 2], ['#fin', 3]] });
    await maria.click('#fin'); await maria.click('#shot'); await maria.waitForSelector('#send'); await maria.waitForTimeout(400);
    await shoot(maria, 's-finish-shot.png', { ...M, marks: [['#fin-files', 1], ['#send', 2]] });
    await maria.click('#send'); await maria.waitForSelector('#refinish');
    await maria.evaluate(async b64 => { const f = new FormData(); f.append('files', new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))]), 'нотатки.txt'); f.append('quiet', '1'); await fetch('/api/lessons/1/my-files', { method: 'POST', body: f }); }, files[1].b64);
    await T.api('/grades', { student_id: id('Андрієнко'), lesson_id: 1, kind: 'Практична робота', value: '10', comment: 'Чудова робота! Наступного разу додай більше тексту.' });
    sql("UPDATE grades SET comment='Охайно оформлено, усі кроки на місці.' WHERE student_id=? AND lesson_id=2", id('Андрієнко'));
    // порушення на ПК 4: заборонена програма
    socks[3].emit('device:violation', { kind: 'app', detail: 'RobloxPlayerBeta.exe' }); await sleep(400);

    const home = await open(login('Андрієнко'));
    await home.go('/homework', '.hw-row, form'); await shoot(home, 's-homework.png', { marks: [['main textarea', 1], ['main input[type=file]', 2], ['main form .btn', 3]] });
    await home.go('/grades', 'main table'); await shoot(home, 's-grades.png');
    await home.go('/training', '.opt'); await home.evaluate(() => 0);
    await home.click('.opt >> nth=2'); await home.waitForSelector('#nx'); await shoot(home, 's-training.png');
    await home.go('/criteria', 'main .prose'); await shoot(home, 's-criteria.png', { fit: true });
    const anna = await open(login('Савченко')); await anna.go('/lesson/1', '#up-form');
    await shoot(anna, 's-home-folder.png', { clip: '#workbox', pad: 14, marks: [['.files', 1], ['#up-form input', 2], ['#up-form .btn', 3]] });

    // ---------- вчитель: урок ----------
    const live = '/live/' + sid;
    await T.go('/', '.class-card');
    await shoot(T, 't-classes.png', { marks: [['#addc', 1], ['[data-start]', 2], ['a[href^="#/live"]', 3], ['a[href="#/class/1"]', 4], ['a[href="#/journal/1"]', 5]] });
    await T.click('[data-start]'); await T.fill('#pcs', '10');
    await shoot(T, 't-start-lesson.png', { ...M, marks: [['#ls', 1], ['#pcs', 2], ['#go', 3], ['#miss', 4]] });
    await T.go(live, '.pc'); await T.waitForSelector('.hq');
    await shoot(T, 't-live.png', { fit: true, marks: [['#modes', 1], ['#pcn', 2], ['#seat', 3], ['#rot', 4], ['#url', 5], ['#pushf', 6], ['.pc[data-pc="2"]', 7], ['.hq', 8], ['.fin-row', 9], ['#att', 10], ['#end', 11], ['#alarm', 12]] });
    await shoot(T, 't-violations.png', { clip: '.viol-card', pad: 10 });
    await shoot(T, 't-live-pc.png', { clip: '.pc[data-pc="2"]', pad: 3 });
    await T.click(`.chip[data-sid="${id('Мельник')}"]`); await shoot(T, 't-student-chip.png', { ...M, marks: [['#drv', 1], ['.modal [data-m="1"]', 2]] }); await closeModal(T);
    await T.click('#url'); await T.fill('#lu', 'https://naurok.com.ua/test/join?gamecode=123456'); await T.fill('#lt', 'Тест: форматування тексту'); await T.check('#lk');
    await shoot(T, 't-open-url.png', { ...M, marks: [['#lu', 1], ['#lk', 2], ['.pcs-pick', 3], ['#lsend', 4]] }); await closeModal(T);
    await T.click('#pushf'); await shoot(T, 't-push-files.png', M); await closeModal(T);
    await T.click('.fin-row'); await T.waitForSelector('.modal .shot-full'); await T.waitForTimeout(300); await shoot(T, 't-finished.png', M); await closeModal(T);
    const answer = 'Виділи слово, потім на панелі знайди кнопку з літерою **«А»** і кольоровою смужкою під нею — це **колір шрифту**.';
    await T.click('.hq'); await rich(T, answer);
    const am = [['.modal .quote', 1], ['.modal .rte', 2], ['#send', 3]];
    await shoot(T, 't-help-answer.png', { ...M, marks: am }); await closeModal(T);

    // ---------- телефон ----------
    const phone = await open({ app: true, vp: PH }); await fill(phone, 'teacher', 'xxxxxxxxxx');
    await shoot(phone, 'p-login.png', { marks: [['[name=login]', 1], ['[name=password]', 2], ['.login-card .btn.primary', 3]] });
    const F = await open({ app: true, vp: PH, login: 'teacher', pw: TPW });
    await F.go('/', '.class-card'); await shoot(F, 'p-classes.png', { marks: [['.topbar nav', 1], ['#bell', 2], ['a[href^="#/live"]', 3], ['[data-start]', 4]] });
    await F.click('[data-start]'); await F.fill('#pcs', '10'); await shoot(F, 'p-start.png', { marks: [['#ls', 1], ['#pcs', 2], ['#go', 3]] });
    const top = (pg, sel, dy = 110) => pg.evaluate(([s, dy]) => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, document.querySelector(s).getBoundingClientRect().top + scrollY - dy); }, [sel, dy]);
    await F.go(live, '.hq'); await shoot(F, 'p-live-top.png', { marks: [['#modes', 1], ['#allp', 2], ['#seat', 3], ['#url', 4], ['#end', 5]] });
    await top(F, '#grid'); await shoot(F, 'p-live-grid.png', { marks: [['.pc[data-pc="1"]', 1], ['.pc[data-pc="1"] .chip', 2]] });
    // бічні розділи: запитання й завершені роботи в один кадр
    await F.evaluate(() => { document.querySelector('.viol-card').style.order = 9; }); await top(F, '.live-side');
    await F.evaluate(() => { document.querySelector('.viol-card').style.display = 'none'; }); await shoot(F, 'p-live-side.png', { marks: [['.hq', 1], ['.fin-row', 2]] });
    await F.evaluate(() => { document.querySelector('.viol-card').style = ''; });
    await F.locator(`.chip[data-sid="${id('Мельник')}"]`).click(); await shoot(F, 'p-student.png', { marks: [['#mvpc', 1], ['#drv', 2], ['.modal a[href^="#/folder"]', 3], ['.modal [data-m="1"]', 4]] }); await closeModal(F);
    await F.locator('.hq').click(); await rich(F, answer); await shoot(F, 'p-help.png', { marks: am }); await closeModal(F);
    await F.evaluate(() => scrollTo(0, 0)); await F.click('#url'); await F.fill('#lu', 'https://naurok.com.ua/test/join?gamecode=123456'); await F.check('#lk');
    await shoot(F, 'p-url.png', { marks: [['#lu', 1], ['#lk', 2], ['#lsend', 3]] }); await closeModal(F);
    const W = await open({ app: true, vp: { width: 541, height: 1101 }, login: 'teacher', pw: TPW });
    await W.go(live, '.hq'); await shoot(W, 'm-live.png', { fit: true });
    await W.locator(`.chip[data-sid="${id('Ковальчук')}"]`).click(); await shoot(W, 'm-student.png'); await closeModal(W);
    await W.go('/settings', '#app-srv'); await W.waitForTimeout(500); await W.evaluate(() => scrollTo(0, 1e6)); await shoot(W, 'm-settings.png');

    // ---------- відповідь, презентація, увага ----------
    const hid = one("SELECT id FROM help_requests WHERE status='open'").id;
    await T.api(`/help/${hid}/answer`, { text: answer }); await artem.waitForSelector('.modal .stars.big');
    await shoot(artem, 's-answer.png', { ...M, marks: [['.stars.big', 1]] }); await closeModal(artem);
    await artem.api('/help', { step_id: step(7), question: 'Не можу знайти, де вибрати колір' });
    await T.go(live, '#modes'); await T.click('[data-mode=demo]'); await T.waitForSelector('#pstage canvas'); await T.click('#pnx');
    await artem.waitForSelector('#demo-stage canvas'); await T.waitForTimeout(1200);
    await shoot(artem, 's-demo-presentation.jpg');
    await shoot(T, 't-presenter.png', { marks: [['[data-mode=demo]', 1], ['#pm', 2], ['#pnx', 3], ['#pfs', 4]] });
    await F.go(live, '#pstage canvas'); await F.waitForTimeout(800); await top(F, '#demo-panel'); await shoot(F, 'p-presenter.png', { marks: [['#pp', 1], ['#pnx', 2], ['#pm', 3]] });
    await T.click('[data-mode=lock]'); await artem.waitForSelector('.demo-lock'); await shoot(artem, 's-attention.jpg'); await T.click('[data-mode=work]'); await sleep(500);

    // ---------- журнал, папка, роботи ----------
    const cell = `[data-s="${id('Андрієнко')}"][data-l="1"]`;
    await T.go('/journal/1', '.journal');
    await shoot(T, 't-journal.png', { marks: [['#csv', 1], [cell, 2], ['.lth:nth-child(3)', 3], ['.journal td.sticky a[href^="#/folder"]', 4]] });
    await T.click('#nzx'); await T.waitForSelector('#nzt table'); await shoot(T, 't-nz-export.png', { ...M, marks: [['#nzl', 1], ['#nzm', 2], ['#nzc1', 3], ['#nzcsv', 4]] }); await closeModal(T);
    await T.click(cell); await T.waitForSelector('.modal .shot-prev'); await T.waitForTimeout(300);
    await shoot(T, 't-journal-cell.png', { ...M, marks: [['.modal .files', 1], ['.modal [data-m="1"]', 2], ['#gv', 3], ['#ag', 4]] });
    await shoot(T, 't-journal-cell-folder.png', { ...M, marks: [['.modal a[href^="#/folder"]', 1]] }); await closeModal(T);
    const folder = `/folder/${id('Андрієнко')}`;
    await T.go(folder, '[data-prev]'); await shoot(T, 't-folder.png', { marks: [['.folder-path', 1], ['[data-prev]', 2], ['.row-actions a', 3], ['.page-head > a', 4]] });
    await T.click('[data-name$=".docx"]'); await T.waitForTimeout(900); await shoot(T, 't-folder-preview.png', M); await closeModal(T);
    await T.go('/submissions', '.sub'); await shoot(T, 't-submissions.png');
    await T.go('/homework', '#add'); await T.click('#add'); await T.waitForSelector('#hl option[value="1"]', { state: 'attached' }); await T.selectOption('#hl', '1'); await T.waitForTimeout(300); await T.fill('#hd', due); await shoot(T, 't-homework-add.png', M); await closeModal(T);
    await T.go('/student/' + id('Андрієнко'), '.grid2'); await shoot(T, 't-student-profile.png', { fit: true });

    // ---------- клас, програма, ПК, налаштування ----------
    await T.go('/class/1', '#add'); await shoot(T, 't-students.png', { marks: [['#add', 1], ['#print', 2], ['tbody tr:nth-child(2) .pw', 3], ['tbody tr:nth-child(2) [data-reset]', 4]] });
    await T.click('#add'); await T.fill('#names', '№\tПІБ\tДата народження\n1\tПетренко Олена Василівна\t12.03.2013\n2\tСидоренко Іван Петрович\t01.09.2012\n3\tКравчук Марко\t'); await T.click('#nparse'); await T.waitForSelector('#nfinal');
    await shoot(T, 't-add-students.png', { ...M, marks: [['#names', 1], ['label:has(#nfile)', 2], ['#nfinal', 3], ['#ok', 4]] }); await closeModal(T);
    await T.emulateMedia({ media: 'print' }); await T.setViewportSize({ width: 800, height: 800 });
    await T.evaluate(() => [...document.querySelectorAll('.pcard')].slice(9).forEach(x => x.remove())); await T.evaluate(() => scrollTo(0, 0)); await shoot(T, 't-print-cards.png', { clip: '#print-area' });
    await T.emulateMedia({ media: 'screen' }); await T.setViewportSize(D);
    await T.go('/course/' + course, '.unit-edit'); await shoot(T, 't-course.png', { fit: true, marks: [['label:has(#ccr)', 1], ['label:has(.ug)', 2], ['label:has(.uw)', 3], ['[data-addl]', 4]] });
    await T.go('/lesson-edit/1', '.step-ed'); await T.waitForTimeout(500);
    await shoot(T, 't-lesson-edit-top.png', { marks: [['label:has(#ob)', 1], ['label:has(#wh)', 2], ['label:has(#sc)', 3], ['#sv, #save, .page-head .btn.primary', 4]] });
    await shoot(T, 't-lesson-steps.png', { clip: '.card:has(#steps-ed)', pad: 14, marks: [['label:has(#imp)', 1], ['#bulk', 2], ['.media-ed', 3], ['.step-ed:nth-child(4) .step-tools', 4], ['.step-ed:nth-child(1) .col', 5], ['#adds', 6]] });
    await shoot(T, 't-lesson-materials.png', { clip: '.card:has(#upf)', pad: 14, marks: [['#upf [name=kind]', 1], ['#upf [name=file]', 2], ['#upf .btn', 3], ['#lnk', 4]] });
    await shoot(T, 't-lesson-questions.png', { clip: '.card:has(#qs)', pad: 14 });
    await T.go('/devices', '#gen'); await T.click('#gen'); await T.waitForSelector('#code *'); await T.waitForTimeout(500);
    if (await T.$('#sw-scan:not([disabled])')) { await T.click('#sw-scan'); await T.waitForSelector('.sw-row'); }
    await shoot(T, 't-software.png', { clip: '#software', pad: 8 });
    await shoot(T, 't-devices.png', { fit: true, marks: [['#gen', 1], ['#code', 2], ['#exitall', 3], ['.card:has(> h3:text("Запуск кіоску"))', 4], ['.host-big', 5]] });
    await T.go('/settings', '#ba'); await T.waitForTimeout(2500);
await shoot(T, 't-settings.png', { clip: '.card:has(#ba)', pad: 14, marks: [['#ba', 1], ['label:has(#cke)', 2]] });
    await T.evaluate(() => { const w = document.createElement('div'); w.id = 'shot-more'; const g = document.querySelector('#guard'); g.before(w); while (w.nextElementSibling) w.append(w.nextElementSibling); });
    await shoot(T, 't-settings-more.png', { clip: '#shot-more', pad: 14, marks: [['#np', 3]] });

    // ---------- телефон: журнал, папка, налаштування ----------
    await F.go('/journal/1', '.journal'); await shoot(F, 'p-journal.png', { marks: [['#csv', 1], [cell, 2], ['.journal td.sticky a[href^="#/folder"]', 3]] });
    await F.locator(cell).click(); await F.waitForSelector('#ag'); await F.waitForTimeout(300); await F.evaluate(() => document.querySelector('#ag').scrollIntoView({ block: 'end' }));
    await shoot(F, 'p-cell.png', { marks: [['.modal [data-m="1"]', 1], ['#gv', 2], ['#gc', 3], ['#ag', 4]] }); await closeModal(F);
    await F.go(folder, '[data-prev]'); await shoot(F, 'p-folder.png', { marks: [['[data-prev]', 1], ['.row-actions a', 2]] });
    await F.go('/settings', '#app-srv'); await F.waitForTimeout(1500); await F.evaluate(() => scrollTo(0, 1e6)); await shoot(F, 'p-settings.png', { marks: [['#app-srv', 1], ['#app-rl', 2]] });

    // ---------- після уроку: наздогнати вдома ----------
    await T.api(`/sessions/${sid}/end`, { close_sessions: false }); await anna.go('/', '.debts');
    await shoot(anna, 's-home-debts.png', { marks: [['.grid2 .card:nth-child(2)', 1]] });
  } finally {
    socks.forEach(s => s.close()); await br?.close(); db?.close(); srv.kill(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true });
  }
}
main().then(() => console.log('Готово'), e => { console.error(e); process.exit(1); });
