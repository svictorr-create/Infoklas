'use strict';
/*
 * Пароль вчителя для скрипта встановлення сервера (deploy/windows/install-server.ps1).
 *   node server/teacher-password.js show   -> JSON { exists, login, password | null }
 *   node server/teacher-password.js set    -> пароль зі змінної INFOKLAS_NEW_PW; створює обліковий запис вчителя, якщо його ще немає
 *   node server/teacher-password.js adopt  -> якщо INFOKLAS_NEW_PW — чинний пароль, запам'ятати його для show
 * Пароль зберігається у data/teacher-password.txt (доступ лише адміністраторам і службі), щоб
 * скрипт міг показати його вчителю, якщо той забув.
 */
const path = require('path');
const fs = require('fs');
const U = require('./util');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'school.db');
const out = o => process.stdout.write(JSON.stringify(o) + '\n');

function teacherRow() {
  if (!fs.existsSync(DB_FILE)) return null;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DB_FILE);
  try { return db.prepare("SELECT id, login, pw_hash FROM users WHERE role='teacher' ORDER BY id LIMIT 1").get() || null; }
  catch { return null; }
  finally { db.close(); }
}

const cmd = process.argv[2];
if (cmd === 'show') {
  const t = teacherRow();
  if (!t) { out({ exists: false }); process.exit(0); }
  const saved = U.readTeacherPw(DATA_DIR);
  const password = saved && U.verifyPw(saved, t.pw_hash) ? saved : U.verifyPw('teacher123', t.pw_hash) ? 'teacher123' : null;
  out({ exists: true, login: t.login, password });
} else if (cmd === 'set') {
  const pw = process.env.INFOKLAS_NEW_PW || '';
  if (pw.length < 6) { out({ ok: false, error: 'Пароль має бути не коротший за 6 символів' }); process.exit(1); }
  const t = teacherRow();
  if (!t) {
    // перший запуск: база створюється, обліковий запис вчителя — одразу з цим паролем (та демо-курс)
    process.env.TEACHER_PASSWORD = pw;
    const log = console.log; console.log = () => {};
    const D = require('./db');
    console.log = log;
    D.db.close?.();
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(DB_FILE);
    db.prepare('UPDATE users SET pw_hash=? WHERE id=?').run(U.hashPw(pw), t.id);
    try { db.prepare('UPDATE users SET tok_ver=tok_ver+1 WHERE id=?').run(t.id); } catch { /* база старішої версії — колонки ще немає */ }
    db.close();
  }
  U.saveTeacherPw(DATA_DIR, pw);
  out({ ok: true, login: (teacherRow() || {}).login || 'teacher' });
} else if (cmd === 'adopt') {
  // пароль із попереднього встановлення: якщо підходить — запам'ятовуємо, щоб показувати його
  const pw = process.env.INFOKLAS_NEW_PW || '', t = teacherRow();
  const ok = !!(t && pw && U.verifyPw(pw, t.pw_hash));
  if (ok) U.saveTeacherPw(DATA_DIR, pw);
  out({ ok });
} else {
  console.error('Використання: node server/teacher-password.js show | set');
  process.exit(2);
}
