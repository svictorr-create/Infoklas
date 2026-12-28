'use strict';
// Щоденна резервна копія бази: data/backup/auto/РРРР-ММ-ДД/school.db (14 останніх).
// VACUUM INTO робить цілісну копію без зупинки сервера. Файли уроків і робіт (uploads) сюди не входять —
// повний архів робить install-server.bat, пункт 6.
const fs = require('fs');
const path = require('path');
const { db, DATA_DIR } = require('./db');

const DIR = path.join(DATA_DIR, 'backup', 'auto');
const KEEP = 14, DAY = 24 * 3600000;
const list = () => { try { return fs.readdirSync(DIR).filter(n => /^\d{4}-\d\d-\d\d$/.test(n)).sort(); } catch { return []; } };
const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function backupNow() {
  const dir = path.join(DIR, stamp()), file = path.join(dir, 'school.db'), tmp = path.join(DIR, 'tmp-school.db');
  if (fs.existsSync(file)) return null;
  fs.mkdirSync(DIR, { recursive: true });
  fs.rmSync(tmp, { force: true });
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(tmp, file);   // недороблена копія ніколи не з'явиться під справжньою назвою
  for (const old of list().slice(0, -KEEP)) fs.rmSync(path.join(DIR, old), { recursive: true, force: true });
  return file;
}
// Перевірка щогодини. Під час уроку не копіюємо, хіба що копії немає вже понад дві доби (забутий урок).
function start(busy) {
  const check = () => {
    try {
      const last = list().filter(n => fs.existsSync(path.join(DIR, n, 'school.db'))).pop();
      if (last === stamp()) return;
      if (busy() && last && Date.now() - new Date(last + 'T00:00:00').getTime() < 3 * DAY) return;
      const f = backupNow(); if (f) console.log('Резервна копія бази:', f);
    } catch (e) { console.error('Резервна копія бази не вдалася:', e.message); }
  };
  setTimeout(check, 10000).unref();
  setInterval(check, 3600000).unref();
}
module.exports = { start, backupNow };
