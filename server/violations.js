'use strict';
/*
 * Порушення на уроці: заборонена програма, ШІ (коли його заборонено), заборонений сайт, вихід з вікна під час пояснення.
 * Записуються лише під час уроку, показуються вчителю й тим учням, що сидять за цим ПК.
 */
const { all, get, run, db } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS violations (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  computer_no INTEGER, students TEXT NOT NULL DEFAULT '[]', kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL DEFAULT 1,
  at TEXT DEFAULT CURRENT_TIMESTAMP, last_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX IF NOT EXISTS violations_session ON violations(session_id)`);

const KINDS = {
  app: { icon: '⛔', label: 'Заборонена програма' },
  ai: { icon: '🤖', label: 'Використання ШІ, коли його заборонено' },
  site: { icon: '🌐', label: 'Заборонений сайт' },
  focus: { icon: '👀', label: 'Вихід з вікна під час пояснення вчителя' },
  exit: { icon: '📴', label: 'Кіоск зник з мережі (закрито, перезавантаження або збій)' },   // може бути й не виною учня — йому не показуємо
};
const NAMES = { chrome: 'Google Chrome', msedge: 'Microsoft Edge', firefox: 'Mozilla Firefox', opera: 'Opera', browser: 'Яндекс Браузер', brave: 'Brave', steam: 'Steam', epicgameslauncher: 'Epic Games', robloxplayerbeta: 'Roblox', minecraft: 'Minecraft', minecraftlauncher: 'Minecraft', telegram: 'Telegram', discord: 'Discord', viber: 'Viber', cs2: 'Counter-Strike 2', dota2: 'Dota 2' };
const appName = n => { const s = String(n).trim(), nice = NAMES[s.toLowerCase().replace(/\.exe$/, '')]; return nice ? `${nice} (${s})` : s; };

const MERGE_SEC = 60;   // те саме порушення протягом хвилини — один випадок
const view = v => {
  const ids = JSON.parse(v.students), k = KINDS[v.kind];
  const names = ids.map(id => get('SELECT name FROM users WHERE id=?', id)?.name).filter(Boolean);
  return { id: v.id, session_id: v.session_id, pc: v.computer_no, students: ids, names, kind: v.kind, icon: k.icon, label: k.label, detail: v.detail, count: v.count, at: v.at, last_at: v.last_at };
};
/** Записати порушення. Повертає { row, fresh }: fresh — новий випадок, про який треба сповістити */
function add(sessionId, pc, students, kind, detail) {
  if (!KINDS[kind]) return null;
  detail = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (kind === 'app') detail = appName(detail);
  const ids = JSON.stringify([...new Set(students)].sort((a, b) => a - b));
  const old = get(`SELECT *, (julianday('now')-julianday(last_at))*86400 ago FROM violations WHERE session_id=? AND computer_no IS ? AND kind=? AND detail=? AND students=? ORDER BY id DESC LIMIT 1`, sessionId, pc, kind, detail, ids);
  const fresh = !old || old.ago > MERGE_SEC;
  let id = old?.id;
  if (old) run('UPDATE violations SET last_at=CURRENT_TIMESTAMP, count=count+? WHERE id=?', fresh ? 1 : 0, id);
  else id = Number(run('INSERT INTO violations(session_id,computer_no,students,kind,detail) VALUES(?,?,?,?,?)', sessionId, pc, ids, kind, detail).lastInsertRowid);
  return { row: view(get('SELECT * FROM violations WHERE id=?', id)), fresh };
}
const ofSession = id => all('SELECT * FROM violations WHERE session_id=? ORDER BY last_at DESC, id DESC', id).map(view);
const mine = (studentId, sessionId) => all(`SELECT * FROM violations WHERE session_id=? AND kind<>'exit' AND EXISTS (SELECT 1 FROM json_each(students) WHERE value=?) ORDER BY last_at DESC, id DESC`, sessionId, studentId)
  .map(view).map(({ names, students, ...v }) => v);
const ofStudent = studentId => all(`SELECT v.*, x.date, l.title lesson_title FROM violations v JOIN sessions x ON x.id=v.session_id LEFT JOIN lessons l ON l.id=x.lesson_id
  WHERE EXISTS (SELECT 1 FROM json_each(v.students) WHERE value=?) ORDER BY v.id DESC LIMIT 100`, studentId).map(v => ({ ...view(v), date: v.date, lesson_title: v.lesson_title }));
function remove(id) { const v = get('SELECT * FROM violations WHERE id=?', id); if (v) run('DELETE FROM violations WHERE id=?', id); return v ? view(v) : null; }

module.exports = { KINDS, add, ofSession, mine, ofStudent, remove };
