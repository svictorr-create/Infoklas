'use strict';
/*
 * Встановлені програми на ПК класу: звіряємо з «Забороненими програмами», повідомляємо вчителя, видаляємо.
 *  - профіль учня (сюди учень може встановити сам): видаляє кіоск, за бажанням — автоматично;
 *  - для всіх користувачів (ставив адміністратор): лише за кнопкою вчителя, видаляє служба на ПК (Windows).
 */
const { db, all, get, run, tx, setting, setSetting } = require('./db');
const { KNOWN, COMMON, fold, exeKey, canBlock } = require('./guard');

db.exec(`CREATE TABLE IF NOT EXISTS software (id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE, item TEXT NOT NULL,
  kind TEXT NOT NULL, scope TEXT NOT NULL, name TEXT NOT NULL, publisher TEXT, version TEXT, exes TEXT NOT NULL DEFAULT '[]', path TEXT, autostart INTEGER DEFAULT 0,
  baseline INTEGER DEFAULT 0, notified INTEGER DEFAULT 0, wanted TEXT, error TEXT, tries INTEGER DEFAULT 0, tried_at TEXT, first_seen TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(device_id, item));
  CREATE TABLE IF NOT EXISTS software_log (id INTEGER PRIMARY KEY, computer_no INTEGER, name TEXT, who TEXT, ok INTEGER, error TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP)`);
for (const [c, t] of [['software_at', 'TEXT'], ['software_error', 'TEXT'], ['software_admin', 'INTEGER DEFAULT 0'], ['service_at', 'TEXT']])
  if (!all('PRAGMA table_info(devices)').some(x => x.name === c)) db.exec(`ALTER TABLE devices ADD COLUMN ${c} ${t}`);

const BROWSERS = new Set(['chrome', 'chromium', 'chromium-browser', 'firefox', 'firefox-bin', 'opera', 'browser', 'brave', 'vivaldi', 'vivaldi-bin', 'yandex_browser']);
const IGNORE = /^microsoft edge/i;                       // частина Windows, видалити неможливо
const NOT_GAME = /education|studio|server|sdk|redistributable/i;   // Minecraft Education, Roblox Studio — навчальні
const generic = k => COMMON.test(k) && !BROWSERS.has(k);     // java.exe чи game.exe самі по собі нічого не означають
const blockedKeys = () => new Set(setting('blocked_apps', []).map(exeKey).filter(k => k && canBlock(k) && !generic(k)));
const allowed = () => setting('software_allowed', []);
const auto = () => !!setting('software_auto', false), autoNew = () => !!setting('software_auto_new', false);
const plain = n => n.replace(/ \(.*/, '');

// Браузери впізнаємо й за назвою: після встановлення з MSI файл програми в реєстрі не вказано
const BY_NAME = [[/^google chrome/i, 'chrome'], [/^mozilla firefox/i, 'firefox'], [/^chromium/i, 'chromium'], [/^opera\b/i, 'opera'], [/^(yandex|яндекс)/i, 'browser'], [/^brave/i, 'brave'], [/^vivaldi/i, 'vivaldi']];
/** Для перевірки багатьох програм: списки читаємо один раз. lessonApps — програми для практичних робіт */
function matcher(lessonApps = []) {
  const keys = blockedKeys(), ok = new Set(allowed()), lesson = new Set(lessonApps.flatMap(a => [...(a.win || []), ...(a.linux || [])]).map(c => exeKey((/([^\\/]+?\.exe)/i.exec(c) || [, String(c).split(/\s/)[0].split('/').pop()])[1])));
  const known = KNOWN.map(k => ({ name: plain(k.name), words: fold(plain(k.name)), keys: [...k.win, ...(k.linux || [])].map(exeKey).filter(x => !generic(x)) }));
  const banned = known.filter(k => k.keys.some(x => keys.has(x)) || (/^TLauncher/.test(k.name) && keys.has('minecraft')));
  return it => {
    if (IGNORE.test(it.name)) return { skip: true };
    const ex = [...it.exes, ...BY_NAME.filter(([r]) => r.test(it.name)).map(b => b[1])].map(exeKey), words = ` ${fold(it.name)} `;
    let hit = NOT_GAME.test(it.name) ? null : banned.find(k => words.includes(` ${k.words} `));
    let title = hit?.name;
    if (!hit) { const e = ex.find(x => keys.has(x)); if (e) { hit = true; title = it.kind === 'file' ? plain(known.find(k => k.keys.includes(e))?.name || it.name) : it.name; } }
    const key = fold(title || it.name), useful = ex.some(x => lesson.has(x));
    return { key, title: title || it.name, allowed: ok.has(key), useful, forbidden: !!hit && !ok.has(key), browser: ex.some(x => BROWSERS.has(x)) };
  };
}
const rows = where => all(`SELECT s.*, d.computer_no, d.software_admin FROM software s JOIN devices d ON d.id=s.device_id ${where || ''} ORDER BY d.computer_no, s.name`).map(r => ({ ...r, exes: JSON.parse(r.exes) }));
const microsoft = r => /^microsoft/i.test(r.publisher || '') || /^microsoft /i.test(r.name);
/** Встановлено після першої перевірки ПК і не з відомих корисних — «нове, що поставив учень» */
const isNew = (r, m) => r.scope === 'user' && !r.baseline && !m.forbidden && !m.allowed && !m.useful && !m.skip && !microsoft(r) && !r.software_admin;

/** Що шукати серед файлів, завантажених без встановлення */
const files = () => [...blockedKeys()].filter(k => k !== 'browser').flatMap(k => [k + '.exe', k]).slice(0, 2000);

/** Зберегти результат перевірки ПК. Повертає { found: нові заборонені, remove: що видалити зараз } */
function ingest(dev, r, lessonApps) {
  const s = (x, n) => String(x ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const list = (Array.isArray(r.items) ? r.items : []).slice(0, 1500).map(i => ({ item: String(i?.id || '').slice(0, 600), kind: s(i?.kind, 20), scope: i?.scope === 'user' ? 'user' : 'machine', name: s(i?.name, 160), publisher: s(i?.publisher, 120), version: s(i?.version, 60), exes: (Array.isArray(i?.exes) ? i.exes : []).slice(0, 60).map(e => s(e, 120)), path: s(i?.path, 400), autostart: i?.autostart ? 1 : 0 })).filter(i => i.item && i.name);
  const first = !get('SELECT software_at FROM devices WHERE id=?', dev.id)?.software_at;
  tx(() => {
    const now = new Set(list.map(i => i.item));
    for (const o of all('SELECT id, item FROM software WHERE device_id=?', dev.id)) if (!now.has(o.item) && !(r.partial && /^(file|appx):/.test(o.item))) run('DELETE FROM software WHERE id=?', o.id);
    for (const i of list) run(`INSERT INTO software(device_id,item,kind,scope,name,publisher,version,exes,path,autostart,baseline) VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(device_id,item) DO UPDATE SET name=excluded.name, publisher=excluded.publisher, version=excluded.version, exes=excluded.exes, path=excluded.path, autostart=excluded.autostart, scope=excluded.scope`,
    dev.id, i.item, i.kind, i.scope, i.name, i.publisher, i.version, JSON.stringify(i.exes), i.path, i.autostart, first ? 1 : 0);
    run('UPDATE devices SET software_at=CURRENT_TIMESTAMP, software_error=NULL, software_admin=? WHERE id=?', r.admin ? 1 : 0, dev.id);
  });
  return review(dev.id, lessonApps);
}
/** Що на цьому ПК потребує уваги за нинішніми правилами */
function review(devId, lessonApps) {
  const match = matcher(lessonApps), found = [], remove = [];
  for (const r of rows(`WHERE s.device_id=${+devId}`)) {
    const m = match(r); if (m.skip) continue;
    // Самі видаляємо лише з профілю учня; у записі адміністратора й програми для практичних — ніколи
    const may = r.scope === 'user' && !r.software_admin && !m.useful && ((auto() && m.forbidden) || (autoNew() && isNew(r, m)));
    const rest = r.tries >= 3 && Date.now() - Date.parse((r.tried_at || '').replace(' ', 'T') + 'Z') < 6 * 3600000;   // не вийшло тричі — пауза
    if (r.wanted ? r.scope === 'user' : may && !rest) remove.push({ id: r.id, item: r.item, title: m.title, who: r.wanted || 'auto' });
    const worth = (m.forbidden && !(r.scope === 'machine' && m.browser)) || (isNew(r, m) && !r.wanted);
    if (worth && !r.notified) { run('UPDATE software SET notified=1 WHERE id=?', r.id); if (!may) found.push({ title: m.title, fresh: !m.forbidden }); }
  }
  return { found, remove };
}
function result(id, ok, error, who, pc, title) {
  error = ok ? null : String(error || 'невідома помилка').slice(0, 300);
  if (ok) run('DELETE FROM software WHERE id=?', id);
  else run('UPDATE software SET wanted=NULL, error=?, tries=tries+1, tried_at=CURRENT_TIMESTAMP WHERE id=?', error, id);
  run('INSERT INTO software_log(computer_no,name,who,ok,error) VALUES(?,?,?,?,?)', pc, title, who, ok ? 1 : 0, error);
  run("DELETE FROM software_log WHERE at < datetime('now','-1 year')");
}

/** Дані для сторінки «Комп'ютери» */
function overview(lessonApps) {
  const match = matcher(lessonApps), groups = new Map(), sys = new Map(), fresh = new Map();
  for (const r of rows()) {
    const m = match(r); if (m.skip) continue;
    const to = m.forbidden ? (r.scope === 'machine' && m.browser ? sys : groups) : isNew(r, m) ? fresh : null; if (!to) continue;
    if (!to.has(m.key)) to.set(m.key, { key: m.key, title: m.title, items: [] });
    to.get(m.key).items.push({ id: r.id, device_id: r.device_id, pc: r.computer_no, name: r.name, exe: r.exes[0] || '', scope: r.scope, kind: r.kind, path: r.path, autostart: !!r.autostart, wanted: r.wanted, error: r.error, since: r.baseline ? null : r.first_seen });
  }
  const sort = m => [...m.values()].sort((a, b) => b.items.length - a.items.length || a.title.localeCompare(b.title));
  return { auto: auto(), auto_new: autoNew(), forbidden: sort(groups), browsers: sort(sys), fresh: sort(fresh), allowed: allowed(), log: all('SELECT * FROM software_log ORDER BY id DESC LIMIT 60') };
}
const ofDevice = (id, lessonApps) => { const match = matcher(lessonApps); return rows(`WHERE s.device_id=${+id}`).map(r => { const m = match(r); return { id: r.id, name: r.name, publisher: r.publisher, version: r.version, scope: r.scope, kind: r.kind, path: r.path, exe: r.exes[0] || '', exes: r.exes, autostart: !!r.autostart, wanted: r.wanted, error: r.error, forbidden: m.forbidden, fresh: isNew(r, m), fixed: !!m.skip }; }); };
function allow(title, on) { const k = fold(title); if (!k) return; const l = allowed().filter(x => x !== k); if (on) { l.push(k); } setSetting('software_allowed', l); }
const want = id => run("UPDATE software SET wanted='teacher', error=NULL, tries=0 WHERE id=?", id);

module.exports = { files, ingest, review, result, overview, ofDevice, allow, want, matcher, rows, auto, autoNew };
