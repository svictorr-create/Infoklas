'use strict';
// Прибирання файлів, на які в базі вже ніхто не посилається (видалений учень, урок, матеріал, стара версія ДЗ).
// Файли не стираються одразу, а переносяться в data/backup/trash/РРРР-ММ-ДД і лежать там 30 днів —
// довше, ніж зберігаються щоденні копії бази, тому для відновленої копії їх можна повернути.
const fs = require('fs');
const path = require('path');
const { db, all, DATA_DIR } = require('./db');
const { today } = require('./util');

const UPLOADS = path.join(DATA_DIR, 'uploads'), TRASH = path.join(DATA_DIR, 'backup', 'trash');
const DAY = 24 * 3600000, GRACE = 7 * DAY, KEEP = 30 * DAY;   // GRACE — урок ще можуть редагувати, не зберігши
// Назва, яку сервер дає кожному завантаженому файлу: <час у мс>-<8 hex>. Інші файли не чіпаємо.
const STEM = /\d{13}-[0-9a-f]{8}/g;

// Усі назви файлів, згадані будь-де в базі (у кожному стовпці кожної таблиці)
function usedStems() {
  const used = new Set();
  for (const { name } of all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) {
    for (const row of db.prepare(`SELECT * FROM "${name}"`).iterate())
      for (const v of Object.values(row)) if (typeof v === 'string') for (const m of v.matchAll(STEM)) used.add(m[0]);
  }
  return used;
}
function cleanNow(now = Date.now()) {
  const used = usedStems(), dest = path.join(TRASH, today());
  let moved = 0;
  for (const e of fs.readdirSync(UPLOADS, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const stem = /^(\d{13})-[0-9a-f]{8}(?=\.|$)/.exec(e.name);
    if (!stem || now - +stem[1] < GRACE || used.has(stem[0])) continue;
    const from = path.join(e.parentPath, e.name), to = path.join(dest, path.relative(UPLOADS, from));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to); moved++;
  }
  let dirs = []; try { dirs = fs.readdirSync(TRASH); } catch { /* ще нічого не прибирали */ }
  for (const d of dirs) if (/^\d{4}-\d\d-\d\d$/.test(d) && now - new Date(d).getTime() > KEEP) fs.rmSync(path.join(TRASH, d), { recursive: true, force: true });
  return moved;
}
function start(busy) {
  let last = '';
  const check = () => {
    if (last === today() || busy()) return;
    try { const n = cleanNow(); last = today(); if (n) console.log('Прибрано файлів, що більше не використовуються:', n); }
    catch (e) { console.error('Прибирання файлів:', e.message); }
  };
  setTimeout(check, 5 * 60000).unref();
  setInterval(check, 3600000).unref();
}
module.exports = { start, cleanNow };
