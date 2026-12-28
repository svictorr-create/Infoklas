'use strict';
/*
 * Встановлені програми на ПК: список для вчителя і видалення заборонених (команди дає сервер).
 *  Windows — windows/software.ps1 (реєстр, Microsoft Store, завантажені файли);
 *  Linux   — ярлики меню, Flatpak користувача, AppImage та файли заборонених програм у домашній теці.
 * Кіоск працює від імені учня, тож видаляє лише те, що учень поставив собі сам. Програми «для всіх користувачів» у Windows видаляє служба.
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFile } = require('child_process');
const isWin = process.platform === 'win32';

let tail = Promise.resolve();   // лише одна робота за раз
const queued = fn => { const r = tail.then(fn, fn); tail = r.catch(() => {}); return r; };

// ---------- Windows ----------
const script = () => { const p = path.join(process.resourcesPath || '', 'software.ps1'); return fs.existsSync(p) ? p : path.join(__dirname, 'windows', 'software.ps1'); };
function ps(mode, arg, timeout) {
  return new Promise((ok, no) => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script(), '-Mode', mode],
    { windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, INFOKLAS_ARG: Buffer.from(JSON.stringify(arg)).toString('base64') } }, (e, out, err) => {
      try { ok(JSON.parse(out.replace(/^\uFEFF/, '').trim())); } catch { no(new Error(e?.killed ? 'ПК працює надто повільно — перевірка не встигла' : 'PowerShell: ' + (String(err || e?.message || 'немає відповіді').trim().slice(0, 200)))); }
    }));
}

// ---------- Linux ----------
const HOME = os.homedir(), QUAR = path.join(HOME, '.local/share/infoklas/quarantine');
const sh = (cmd, args, timeout = 60000) => new Promise(r => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => r({ e, out: String(out || ''), err: String(err || '') })));
function desktops(dir) {
  let l; try { l = fs.readdirSync(dir); } catch { return []; }
  return l.filter(n => n.endsWith('.desktop')).map(n => {
    try {
      const t = fs.readFileSync(path.join(dir, n), 'utf8').split(/\n\[(?!Desktop Entry)/)[0], v = k => (new RegExp(`^${k}=(.*)$`, 'm').exec(t) || [])[1]?.trim() || '';
      if (v('Type') !== 'Application' || v('NoDisplay') === 'true' || !v('Exec')) return null;
      const exec = v('Exec').replace(/^env\s+(\S+=\S+\s+)*/, ''), file = (/^"([^"]+)"|^(\S+)/.exec(exec) || []).slice(1).find(Boolean) || '';
      return { file: path.join(dir, n), name: v('Name') || n, exec: file, app: v('X-Flatpak') };
    } catch { return null; }
  }).filter(Boolean);
}
function findFiles(names) {
  const want = new Set(names.map(n => String(n).toLowerCase())), out = [], q = [[HOME, 5]], end = Date.now() + 20000; let partial = false;
  const hit = n => { const l = n.toLowerCase(); return want.has(l) || (l.endsWith('.appimage') && [...want].some(w => w.length > 3 && l.startsWith(w.replace(/\.exe$/, '')))); };
  while (q.length) {
    if (Date.now() > end) { partial = true; break; }
    const [d, depth] = q.shift(); let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of l) {
      const p = path.join(d, e.name);
      if (e.isFile() && hit(e.name) && out.length < 60) { let x = 0; try { x = fs.statSync(p).mode & 0o111; } catch { /* зник */ } if (x || /\.(exe|appimage)$/i.test(e.name)) out.push(p); }
      else if (e.isDirectory() && depth > 0 && p !== QUAR && !/^(\.cache|node_modules|\.git|\.mozilla|flatpak)$/.test(e.name)) q.push([p, depth - 1]);
    }
  }
  return { out, partial };
}
async function scanLinux(files) {
  const items = [], auto = desktops(path.join(HOME, '.config/autostart')).map(d => path.basename(d.exec));
  const add = (d, scope) => { const exe = path.basename(d.exec); items.push({ id: d.app ? `flatpak:${scope}:${d.app}` : `desktop:${d.file}`, kind: d.app ? 'flatpak' : 'program', scope, name: d.name, publisher: '', version: '', exes: d.app ? [d.app.split('.').pop().toLowerCase(), d.app.toLowerCase()] : [exe], path: d.app || d.exec, autostart: !d.app && auto.includes(exe) }); };
  for (const dir of ['/usr/share/applications', '/usr/local/share/applications', '/var/lib/flatpak/exports/share/applications']) desktops(dir).forEach(d => add(d, 'machine'));
  desktops(path.join(HOME, '.local/share/flatpak/exports/share/applications')).forEach(d => add(d, 'user'));
  // Ярлики в профілі учня: програма справді його, лише якщо й сам файл у домашній теці
  for (const d of desktops(path.join(HOME, '.local/share/applications'))) if (d.exec.startsWith(HOME + '/')) add(d, 'user');
  const f = findFiles(files), have = new Set(items.map(i => i.path));
  for (const p of f.out) if (!have.has(p)) items.push({ id: 'file:' + p, kind: 'file', scope: 'user', name: path.basename(p), publisher: '', version: '', exes: [path.basename(p)], path: p, autostart: false });
  const g = await sh('id', ['-nG'], 5000);
  return { items, partial: f.partial, admin: /\b(sudo|admin|wheel)\b/.test(g.out) };
}
function quarantine(p) {
  if (!path.resolve(p).startsWith(HOME + '/')) throw new Error('файл поза домашньою текою учня');
  if (!fs.existsSync(p)) return;
  fs.mkdirSync(QUAR, { recursive: true });
  const to = path.join(QUAR, `${Date.now()}-${path.basename(p)}.blocked`); fs.renameSync(p, to); fs.chmodSync(to, 0o600); fs.utimesSync(to, new Date(), new Date());
  for (const n of fs.readdirSync(QUAR)) { const x = path.join(QUAR, n); if (Date.now() - fs.statSync(x).mtimeMs > 30 * 86400000) fs.unlinkSync(x); }
}
async function removeLinux(id) {
  let m;
  if ((m = /^flatpak:user:([\w.-]+)$/.exec(id))) {
    await sh('flatpak', ['kill', m[1]], 10000);
    const r = await sh('flatpak', ['uninstall', '--user', '-y', '--noninteractive', m[1]], 180000); if (r.e) throw new Error((r.err || r.e.message).trim().slice(0, 200)); return;
  }
  if (id.startsWith('file:')) return quarantine(id.slice(5));
  if (id.startsWith('desktop:' + path.join(HOME, '.local/share/applications') + '/')) {
    const f = id.slice(8), d = desktops(path.dirname(f)).find(x => x.file === f); if (!d) return;
    quarantine(d.exec); fs.unlinkSync(f); return;
  }
  throw new Error('встановлено для всіх користувачів — видаліть з Менеджера програм (запис адміністратора)');
}

/** Список програм. files — назви файлів заборонених програм, які шукаємо в теках учня */
const scan = (files = []) => queued(() => isWin ? ps('scan', { files }, 100000) : scanLinux(files));
/** Видалити програми з профілю учня → [{ id, ok, error }] */
const remove = ids => queued(async () => {
  if (isWin) { const r = await ps('remove', { ids }, 120000 * Math.max(1, ids.length)); return [].concat(r.results || []); }
  const out = []; for (const id of ids) { try { await removeLinux(id); out.push({ id, ok: true }); } catch (e) { out.push({ id, ok: false, error: e.message }); } } return out;
});
module.exports = { scan, remove };
