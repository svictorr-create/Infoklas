'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { hashPw, saveTeacherPw } = require('./util');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads', 'screens'), { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'school.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', criteria TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('teacher','student')),
  name TEXT NOT NULL, login TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL, pw_plain TEXT,
  class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE, active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);

-- Навчальна траєкторія: курс -> розділи (теми) -> уроки
CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  position INTEGER DEFAULT 0, title TEXT NOT NULL, goal TEXT DEFAULT '', why TEXT DEFAULT '');

CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY, unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  position INTEGER DEFAULT 0, title TEXT NOT NULL,
  objectives TEXT DEFAULT '',        -- "Сьогодні я навчуся..."
  why TEXT DEFAULT '',               -- "Навіщо це мені"
  success_criteria TEXT DEFAULT '',  -- по рядку: "Я можу..."
  theory TEXT DEFAULT '',            -- короткий конспект (markdown)
  homework TEXT DEFAULT '');         -- типове домашнє завдання

-- Інструкційна картка: кроки практичної роботи
CREATE TABLE IF NOT EXISTS steps (
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  position INTEGER DEFAULT 0, text TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, -- presentation | card | video | image | file | link
  title TEXT, filename TEXT, url TEXT, mime TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);

-- Питання для тренування (інтервальне повторення)
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  text TEXT NOT NULL, options TEXT NOT NULL, correct INTEGER NOT NULL, explain TEXT DEFAULT '');

CREATE TABLE IF NOT EXISTS training (
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  question_id INTEGER REFERENCES questions(id) ON DELETE CASCADE,
  box INTEGER DEFAULT 1, due TEXT, right_count INTEGER DEFAULT 0, wrong_count INTEGER DEFAULT 0,
  PRIMARY KEY (student_id, question_id));

-- Проведення уроку (заняття) для класу
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  date TEXT NOT NULL, status TEXT DEFAULT 'active', -- active | done | cancelled
  cancel_reason TEXT, mode TEXT DEFAULT 'work',      -- work | demo | screen | lock
  demo TEXT DEFAULT '{}', started_at TEXT DEFAULT CURRENT_TIMESTAMP, ended_at TEXT);

CREATE TABLE IF NOT EXISTS attendance (
  session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL, -- present | late | absent
  PRIMARY KEY (session_id, student_id));

-- Розсадка: хто за яким комп'ютером; role: driver (за клавіатурою) | navigator
CREATE TABLE IF NOT EXISTS seating (
  session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  computer_no INTEGER NOT NULL, role TEXT DEFAULT 'navigator', was_driver INTEGER DEFAULT 0,
  PRIMARY KEY (session_id, student_id));

-- Точна фіксація виконання кожного кроку кожним учнем
CREATE TABLE IF NOT EXISTS progress (
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  step_id INTEGER REFERENCES steps(id) ON DELETE CASCADE,
  session_id INTEGER, computer_no INTEGER,
  via TEXT DEFAULT 'self',  -- self (сам за клавіатурою / вдома) | group (у групі, спостерігав)
  place TEXT DEFAULT 'class', -- class | home
  clicked_by INTEGER, done_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (student_id, step_id));

-- Підсумок уроку для учня: завершення, самооцінювання, рефлексія, підтвердження вчителя
CREATE TABLE IF NOT EXISTS lesson_status (
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
  finished_at TEXT, screenshot TEXT, self_assess TEXT, reflection TEXT,
  mastery INTEGER, -- NULL не перевірено | 0 не вміє | 1 вміє (підтверджує вчитель)
  PRIMARY KEY (student_id, lesson_id));

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY, student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  lesson_id INTEGER, session_id INTEGER, homework_id INTEGER,
  kind TEXT NOT NULL, -- finish | homework
  text TEXT, file TEXT, group_ids TEXT, seen INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS homework (
  id INTEGER PRIMARY KEY, class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  text TEXT NOT NULL, due TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS grades (
  id INTEGER PRIMARY KEY, student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  kind TEXT DEFAULT 'Практична робота', value TEXT NOT NULL, comment TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);

-- Пояснення від вчителя до конкретного кроку (бачать усі, оцінюють зірочками)
CREATE TABLE IF NOT EXISTS explanations (
  id INTEGER PRIMARY KEY, step_id INTEGER REFERENCES steps(id) ON DELETE CASCADE,
  text TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS stars (
  explanation_id INTEGER REFERENCES explanations(id) ON DELETE CASCADE,
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE, value INTEGER NOT NULL,
  PRIMARY KEY (explanation_id, student_id));
CREATE TABLE IF NOT EXISTS help_requests (
  id INTEGER PRIMARY KEY, student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  step_id INTEGER REFERENCES steps(id) ON DELETE CASCADE, session_id INTEGER, computer_no INTEGER,
  question TEXT DEFAULT '', status TEXT DEFAULT 'open', explanation_id INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, answered_at TEXT);

CREATE TABLE IF NOT EXISTS login_log (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  at TEXT DEFAULT CURRENT_TIMESTAMP, ip TEXT, computer_no INTEGER, client TEXT, place TEXT);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL, link TEXT, read INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);

-- Комп'ютери класу з кіоск-клієнтом
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY, computer_no INTEGER NOT NULL, name TEXT, key TEXT UNIQUE NOT NULL,
  hotp_secret TEXT NOT NULL, hotp_counter INTEGER DEFAULT 0, locked INTEGER DEFAULT 1,
  last_seen TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS unlock_codes (
  code TEXT PRIMARY KEY, kind TEXT DEFAULT 'unlock', -- unlock | exit
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL, used_at TEXT, used_by TEXT);
`);

const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function setting(key, def = null) {
  const r = get('SELECT value FROM settings WHERE key=?', key);
  return r ? JSON.parse(r.value) : def;
}
function setSetting(key, value) {
  run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}

// ---------- Секрет і перший запуск ----------
if (!setting('secret')) setSetting('secret', crypto.randomBytes(32).toString('hex'));
db.exec(`
-- Результати роботи учня (файли з його робочої папки)
CREATE TABLE IF NOT EXISTS student_files (
  id INTEGER PRIMARY KEY, student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE, session_id INTEGER, submission_id INTEGER,
  name TEXT NOT NULL, stored TEXT NOT NULL, size INTEGER, group_ids TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
-- Посилання, які вчитель відкрив на комп'ютерах учнів
CREATE TABLE IF NOT EXISTS session_links (
  id INTEGER PRIMARY KEY, session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
  url TEXT NOT NULL, title TEXT, lock INTEGER DEFAULT 0, pcs TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, closed_at TEXT);
`);
fs.mkdirSync(path.join(DATA_DIR, 'uploads', 'work'), { recursive: true });
db.exec(`CREATE TABLE IF NOT EXISTS enroll_tokens (
  token TEXT PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL, uses INTEGER DEFAULT 0, revoked INTEGER DEFAULT 0)`);
fs.mkdirSync(path.join(DATA_DIR, 'kiosk'), { recursive: true });
for (const [col, type] of [['code', 'TEXT'], ['autologin', 'INTEGER DEFAULT 0'], ['student_pw', 'TEXT'], ['kiosk_for', "TEXT DEFAULT 'student'"], ['student_name', 'TEXT']]) {
  if (!all('PRAGMA table_info(enroll_tokens)').some(c => c.name === col)) db.exec(`ALTER TABLE enroll_tokens ADD COLUMN ${col} ${type}`);
}
// Міграція: версія кіоску на ПК і запит на оновлення від вчителя
for (const [col, type] of [['kiosk_version', 'TEXT'], ['update_wanted', 'INTEGER DEFAULT 0'], ['update_state', 'TEXT'], ['update_at', 'TEXT']]) {
  if (!all('PRAGMA table_info(devices)').some(c => c.name === col)) db.exec(`ALTER TABLE devices ADD COLUMN ${col} ${type}`);
}
// Міграція: ім'я комп'ютера (Windows/Linux) у журналі входів
if (!all('PRAGMA table_info(login_log)').some(c => c.name === 'host')) db.exec('ALTER TABLE login_log ADD COLUMN host TEXT');
// Міграція: кількість комп'ютерів зберігається окремо для кожного уроку
if (!all("PRAGMA table_info(sessions)").some(c => c.name === 'computers')) db.exec('ALTER TABLE sessions ADD COLUMN computers INTEGER');
// Нотатки вчителя: на кожного учня на кожен урок (бачить лише вчитель)
db.exec(`CREATE TABLE IF NOT EXISTS teacher_notes (
  student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
  text TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (student_id, lesson_id))`);
// Міграція: правило використання ШІ (урок — типове, заняття — змінене вчителем під час уроку)
if (!all('PRAGMA table_info(lessons)').some(c => c.name === 'ai_policy')) db.exec("ALTER TABLE lessons ADD COLUMN ai_policy TEXT DEFAULT 'deny'");
if (!all('PRAGMA table_info(sessions)').some(c => c.name === 'ai_policy')) db.exec('ALTER TABLE sessions ADD COLUMN ai_policy TEXT');
// Міграція: PIN-код учня для входу в класі (4 цифри, унікальний у межах класу; вчитель бачить його на картці)
if (!all('PRAGMA table_info(users)').some(c => c.name === 'pin')) db.exec('ALTER TABLE users ADD COLUMN pin TEXT');
function newPin(classId, exceptId) {
  for (let i = 0; i < 2000; i++) {
    const p = String(crypto.randomInt(10000)).padStart(4, '0');
    if (/^(\d)\1{3}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p)) continue; // без 1111, 1234, 4321
    if (!get("SELECT 1 FROM users WHERE role='student' AND class_id IS ? AND pin=? AND id<>?", classId, p, exceptId || 0)) return p;
  }
  throw new Error('Не вдалося підібрати унікальний PIN');
}
if (setting('computers') == null) setSetting('computers', 10);
const LINUX_APPS = ['chrome', 'chromium', 'chromium-browser', 'firefox', 'firefox-bin', 'opera', 'brave', 'vivaldi-bin', 'yandex_browser',
  'steam', 'discord', 'telegram-desktop', 'minetest', 'supertuxkart'];
if (setting('blocked_apps') == null) {
  setSetting('blocked_apps', ['chrome.exe', 'msedge.exe', 'firefox.exe', 'opera.exe', 'browser.exe',
    'steam.exe', 'epicgameslauncher.exe', 'minecraft.exe', 'javaw.exe', 'robloxplayerbeta.exe', 'discord.exe', 'telegram.exe', ...LINUX_APPS]);
  setSetting('blocked_apps_linux', true);
}
// Назви процесів у Linux (кіоск обрізає назву до 15 символів, ".exe" ігнорується)
if (!setting('blocked_apps_linux')) {
  const cur = setting('blocked_apps', []);
  setSetting('blocked_apps', [...new Set([...cur, ...LINUX_APPS])]);
  setSetting('blocked_apps_linux', true);
}

if (!get("SELECT id FROM users WHERE role='teacher'")) {
  const login = process.env.TEACHER_LOGIN || 'teacher';
  const pw = process.env.TEACHER_PASSWORD || 'teacher123';
  run("INSERT INTO users(role,name,login,pw_hash) VALUES('teacher',?,?,?)", 'Вчитель', login, hashPw(pw));
  saveTeacherPw(DATA_DIR, pw);
  console.log(`\n  Створено обліковий запис вчителя: ${login} / ${pw}  (змініть пароль у Налаштуваннях!)\n`);
  require('./seed')({ all, get, run, tx });
}

// Міграція: коли вчитель закрив сесії учнів на ПК класу (вхід з класу, зроблений раніше, більше не діє)
if (!all('PRAGMA table_info(users)').some(c => c.name === 'pc_logout_at')) db.exec('ALTER TABLE users ADD COLUMN pc_logout_at INTEGER');
// Версія входу: зростає після зміни пароля — усі попередні входи перестають діяти
if (!all('PRAGMA table_info(users)').some(c => c.name === 'tok_ver')) db.exec('ALTER TABLE users ADD COLUMN tok_ver INTEGER NOT NULL DEFAULT 0');
// Адреса, з якої востаннє підключався кіоск (для серверів поза школою: звідси — «ПК класу»)
if (!all('PRAGMA table_info(devices)').some(c => c.name === 'ip')) db.exec('ALTER TABLE devices ADD COLUMN ip TEXT');
// Останній використаний офлайн-код (HOTP): він і всі попередні більше не діють
if (!all('PRAGMA table_info(devices)').some(c => c.name === 'hotp_used')) {
  db.exec('ALTER TABLE devices ADD COLUMN hotp_used INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE devices SET hotp_used=MAX(hotp_counter-1, 0)');   // останній виданий код ще можна використати
}
// Індивідуальна програма учня (індивідуальна / сімейна форма навчання): власний курс замість курсу класу
if (!all('PRAGMA table_info(users)').some(c => c.name === 'course_id')) db.exec('ALTER TABLE users ADD COLUMN course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL');
if (!all('PRAGMA table_info(users)').some(c => c.name === 'study_form')) db.exec("ALTER TABLE users ADD COLUMN study_form TEXT DEFAULT 'class'");
// Файл конспекту (презентація, документ): PDF-версія для перегляду в браузері
if (!all('PRAGMA table_info(materials)').some(c => c.name === 'view_url')) db.exec('ALTER TABLE materials ADD COLUMN view_url TEXT');
// Учень прочитав конспект уроку
db.exec(`CREATE TABLE IF NOT EXISTS notes_read (student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE, read_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(student_id, lesson_id))`);
// Телевізори класу (Android TV / смарт-ТВ): показують презентацію й екран вчителя
db.exec(`CREATE TABLE IF NOT EXISTS tvs (id INTEGER PRIMARY KEY, name TEXT, key TEXT UNIQUE NOT NULL, last_seen TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
// PIN-коди учням, у яких їх ще немає (наявні бази, демо-дані)
for (const u of all("SELECT id, class_id FROM users WHERE role='student' AND (pin IS NULL OR pin='')")) run('UPDATE users SET pin=? WHERE id=?', newPin(u.class_id, u.id), u.id);
module.exports = { db, all, get, run, tx, setting, setSetting, DATA_DIR, newPin };
