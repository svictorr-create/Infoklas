'use strict';
/*
 * Залежні від ОС частини кіоску: Windows і Linux (Linux Mint: Cinnamon, Xfce, MATE).
 *  - processes(): список процесів поточного користувача
 *  - kill(): закрити процес
 *  - setAutostart(): запуск разом із входом у систему
 *  - shortcuts.disable()/restore(): вимкнути/повернути системні комбінації клавіш (Alt+Tab, меню, термінал…) — лише Linux
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';

// "chrome.exe" і "chrome" — одна програма. У Linux назва процесу обрізана до 15 символів.
function normName(n) {
  n = String(n || '').trim().toLowerCase();
  if (n.endsWith('.exe')) n = n.slice(0, -4);
  return isLinux ? n.slice(0, 15) : n;
}

// Розбір виводу `ps -o pid=,comm=` (винесено окремо для тестів)
function parsePs(out) {
  return out.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^(\d+)\s+(.+)$/.exec(l);
    return m ? { pid: +m[1], name: m[2].trim() } : null;
  }).filter(Boolean);
}
function parseTasklist(out) {
  return out.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const c = l.split('","').map(x => x.replace(/"/g, ''));
    return { pid: +c[1], name: c[0] };
  }).filter(p => p.name && p.pid);
}

function processes(cb) {
  if (isWin) return execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true }, (e, out) => cb(e ? [] : parseTasklist(out)));
  if (isLinux) return execFile('ps', ['-u', String(os.userInfo().uid), '-o', 'pid=,comm='], (e, out) => cb(e ? [] : parsePs(out)));
  cb([]);
}

// ---------- Диспетчер завдань для вчителя ----------
// Без цих процесів ПК, кіоск або Veyon перестануть працювати — вчитель їх бачить, але завершити не може
const SYSTEM = /^(system|registry|idle|memory compression|csrss|winlogon|wininit|services|lsass|smss|svchost|dwm|explorer|fontdrvhost|sihost|taskhostw|ctfmon|conhost|runtimebroker|searchhost|searchapp|startmenuexperiencehost|shellexperiencehost|textinputhost|applicationframehost|dllhost|securityhealthsystray|veyon.*|systemd.*|\(sd-pam\)|dbus-.*|x?init|xorg|xvfb|xwayland|cinnamon.*|csd-.*|xfce4-.*|xfwm4|xfdesktop|mate-.*|marco|nemo-desktop|lightdm|gnome-keyring.*|gvfs.*|pipewire.*|wireplumber|pulseaudio|at-spi.*)$/i;
const bare = n => String(n || '').trim().toLowerCase().replace(/\.exe$/, '');
const isSelf = p => p.pid === process.pid || bare(p.name).slice(0, 15) === bare(path.basename(process.execPath)).slice(0, 15);
let lastCpu = { at: 0, by: new Map() };
// Навантаження процесора між двома оновленнями списку, % від усього процесора
function withCpu(list) {
  const now = Date.now(), dt = (now - lastCpu.at) / 1000, by = new Map(), cores = os.cpus().length || 1;
  for (const p of list) {
    const old = lastCpu.by.get(p.pid + p.name);
    p.cpu = p.sec != null && old != null && dt > 0.5 && dt < 120 ? Math.max(0, Math.round((p.sec - old) / dt / cores * 1000) / 10) : null;
    if (p.sec != null) by.set(p.pid + p.name, p.sec);
  }
  if (dt > 0.5) lastCpu = { at: now, by };
  return list;
}
function parsePsJson(out) {
  const j = JSON.parse(out.replace(/^\uFEFF/, '').trim());
  return (Array.isArray(j) ? j : [j]).map(p => ({ pid: p.Id, name: p.ProcessName + '.exe', title: p.MainWindowTitle || '', desc: p.Description || '', mem: Math.round((p.WorkingSet64 || 0) / 1048576), sec: p.CPU ?? null }));
}
function parsePsFull(out) {
  return out.split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(l)).filter(Boolean).map(m => ({ pid: +m[1], name: m[4].trim(), title: '', desc: '', mem: Math.round(m[3] / 1024), sec: +m[2] }));
}
// Лише процеси сеансу учня. PowerShell дає заголовки вікон; якщо він заборонений — простий tasklist
const PS_LIST = "try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}; $s = (Get-Process -Id $PID).SessionId; Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $s -and $_.Id -ne $PID } | Select-Object Id, ProcessName, MainWindowTitle, Description, WorkingSet64, CPU | ConvertTo-Json -Compress";
function details(cb) {
  const done = list => cb(withCpu(list.filter(p => !isSelf(p))).map(({ sec, ...p }) => ({ ...p, system: SYSTEM.test(bare(p.name)) })));
  const opt = { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 12000 };
  if (isWin) {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', PS_LIST], opt, (e, out) => {
      try { const l = parsePsJson(out); if (l.length > 1) return done(l); } catch { /* далі — tasklist */ }
      processes(list => done(list.map(p => ({ ...p, title: '', desc: '', mem: null, sec: null }))));
    });
  }
  if (!isLinux) return cb([]);
  execFile('ps', ['-u', String(os.userInfo().uid), '-o', 'pid=,cputimes=,rss=,comm='], opt, (e, out) => {
    const list = e ? [] : parsePsFull(out);
    execFile('wmctrl', ['-lp'], { timeout: 3000 }, (e2, w) => {   // заголовки вікон — якщо wmctrl встановлено
      if (!e2) for (const l of w.split('\n')) { const m = /^\S+\s+-?\d+\s+(\d+)\s+\S+\s+(.*)$/.exec(l), p = m && list.find(x => x.pid === +m[1]); if (p) p.title = m[2]; }
      done(list);
    });
  });
}
/** Завершити процес на прохання вчителя: лише якщо під цим номером досі та сама програма */
function killByTeacher({ pid, name } = {}, cb) {
  processes(list => {
    const p = list.find(x => x.pid === +pid);
    if (!p || normName(p.name) !== normName(name)) return cb({ error: 'Цей процес уже завершено. Оновіть список.' });
    if (isSelf(p) || SYSTEM.test(bare(p.name))) return cb({ error: `«${p.name}» потрібен для роботи ПК — завершувати його не можна` });
    if (isWin) return execFile('taskkill', ['/f', '/t', '/pid', String(p.pid)], { windowsHide: true }, () => processes(l => cb(l.some(x => x.pid === p.pid && x.name === p.name) ? { error: `Windows не дозволила завершити «${p.name}» (процес іншого користувача або адміністратора)` } : { ok: true })));
    try { process.kill(p.pid, 'SIGKILL'); cb({ ok: true }); } catch (e) { cb({ error: `Не вдалося завершити «${p.name}»: ${e.code || e.message}` }); }
  });
}

function kill(p) {
  if (isWin) return execFile('taskkill', ['/f', '/pid', String(p.pid)], { windowsHide: true }, () => {});
  try { process.kill(p.pid, 'SIGKILL'); } catch {}
}

// Які процеси з запущених заборонені (крім самого кіоску)
function findBlocked(list, blocked) {
  const want = new Set(blocked.map(normName).filter(Boolean));
  const self = normName(path.basename(process.execPath));
  return list.filter(p => p.pid !== process.pid && normName(p.name) !== self && want.has(normName(p.name)));
}

// Edge, Chrome та інші браузери тримають у фоні процеси без вікон — їх запустив не учень
const BACKGROUND = /^(msedge|chrome|opera|brave|browser|vivaldi|firefox)$/;
/** Назви заборонених програм, які справді відкрив учень (Windows: браузер рахуємо лише з вікном) */
async function openedByUser(found) {
  const names = [...new Set(found.map(p => p.name))];
  if (!isWin || !names.some(n => BACKGROUND.test(normName(n)))) return names;
  const titled = async () => {
    const l = await new Promise(r => details(r)); if (l.every(p => p.mem === null)) return null;   // заголовки недоступні
    return new Set(l.filter(p => p.title).map(p => normName(p.name)));
  };
  let t = await titled();
  if (t && names.some(n => BACKGROUND.test(normName(n)) && !t.has(normName(n)))) { await new Promise(r => setTimeout(r, 1500)); const t2 = await titled(); if (t2) t = new Set([...t, ...t2]); }   // вікно могло ще не відкритися
  return names.filter(n => !BACKGROUND.test(normName(n)) || !t || t.has(normName(n)));
}
/** Назва ШІ-сервісу, якщо заголовок вікна — це його сторінка чи програма (а не пошук або стаття про нього) */
const AI_NAMES = 'ChatGPT|Google Gemini|Gemini|Microsoft Copilot|Copilot|Claude|Perplexity|DeepSeek|Grok|Le Chat|Qwen Chat|Qwen|Kimi|NotebookLM|Poe';
const BROWSER = /\s+[-–—]\s+(?:(?:[^-–—]+\s+[-–—]\s+)?Microsoft\u200b? ?Edge|Google Chrome|Chromium|Mozilla Firefox|Firefox|Opera|Brave|Vivaldi|Yandex Browser|Яндекс[ .]Браузер)[^-–—]*$/i;
function aiInTitle(title) {
  const t = String(title || '').trim(), page = t.replace(BROWSER, '').trim(), inBrowser = page !== t;
  if (/пошук|поиск|search|вікіпедія|wikipedia|youtube/i.test(page)) return null;
  const m = new RegExp(`^(${AI_NAMES})$`, 'i').exec(page) || (inBrowser && (new RegExp(`^(${AI_NAMES})\\s*[-–—|:]\\s`, 'i').exec(page) || new RegExp(`\\s[-–—|]\\s(${AI_NAMES})$`, 'i').exec(page)));
  return m ? m[1] : null;
}

// ---------- Автозапуск ----------
function setAutostart(app, enable = true, appName = 'infoklas-kiosk') {
  if (!isLinux) { app.setLoginItemSettings({ openAtLogin: enable, args: ['--from-login'] }); return; }
  // AppImage передає свій шлях у $APPIMAGE; для .deb — шлях до виконуваного файлу
  const exec = process.env.APPIMAGE || process.execPath;
  const file = path.join(os.homedir(), '.config', 'autostart', appName + '.desktop');
  if (!enable) { try { fs.unlinkSync(file); } catch {} return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    '[Desktop Entry]', 'Type=Application', 'Name=InfoKlas Kiosk', `Exec="${exec}" --from-login`,
    'X-GNOME-Autostart-enabled=true', 'X-GNOME-Autostart-Delay=2', 'NoDisplay=true', 'Terminal=false', '',
  ].join('\n'));
}

// ---------- Системні комбінації клавіш (Linux) ----------
// Поки екран заблоковано або йде демонстрація, вимикаємо Alt+Tab, Super (меню), Ctrl+Alt+T (термінал),
// Ctrl+Alt+Del (вихід), Alt+F4, перемикання робочих столів. Значення зберігаються і потім повертаються.
const CINNAMON = {
  'org.cinnamon.desktop.keybindings.wm': ['switch-windows', 'switch-windows-backward', 'switch-applications', 'switch-applications-backward',
    'switch-group', 'switch-group-backward', 'switch-panels', 'switch-panels-backward', 'cycle-windows', 'cycle-windows-backward', 'cycle-group',
    'panel-run-dialog', 'minimize', 'close', 'show-desktop', 'switch-to-workspace-left', 'switch-to-workspace-right', 'switch-to-workspace-up',
    'switch-to-workspace-down', 'move-to-workspace-left', 'move-to-workspace-right', 'begin-move', 'begin-resize', 'toggle-maximized', 'unmaximize'],
  'org.cinnamon.desktop.keybindings.media-keys': ['terminal', 'logout', 'shutdown', 'screensaver', 'home', 'search', 'www', 'email', 'calculator'],
  'org.cinnamon.desktop.keybindings': ['looking-glass-keybinding'],
};
const CINNAMON_STR = { 'org.cinnamon.muffin': ['overlay-key'] }; // клавіша Super -> меню
const MATE = {
  'org.mate.Marco.global-keybindings': ['switch-windows', 'switch-windows-backward', 'switch-applications', 'switch-panels', 'cycle-windows',
    'cycle-panels', 'panel-main-menu', 'panel-run-dialog', 'run-command-terminal', 'show-desktop', 'switch-to-workspace-left', 'switch-to-workspace-right',
    'switch-to-workspace-up', 'switch-to-workspace-down'],
  'org.mate.Marco.window-keybindings': ['close', 'minimize', 'begin-move', 'begin-resize', 'toggle-maximized'],
};
const XFCE_PROPS = /^\/(xfwm4|commands)\/custom\/.*(Tab|F4|F2|F1|Delete|<Super>|Super_L|Super_R|Escape|<Primary><Alt>(t|d|l|Left|Right|Up|Down)|<Alt>F\d)/;

function desktop() {
  const d = (process.env.XDG_CURRENT_DESKTOP || process.env.DESKTOP_SESSION || '').toLowerCase();
  if (d.includes('cinnamon')) return 'cinnamon';
  if (d.includes('xfce')) return 'xfce';
  if (d.includes('mate')) return 'mate';
  return 'other';
}
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim(); } catch { return null; } };

/**
 * backup — об'єкт, що зберігається в config.json. Якщо кіоск аварійно завершився з вимкненими клавішами,
 * при наступному restore() значення все одно повернуться з цієї копії.
 */
function disableShortcuts(backup) {
  if (!isLinux || backup.saved) return backup;
  const d = desktop(); const saved = [];
  if (d === 'cinnamon' || d === 'mate') {
    const arr = d === 'cinnamon' ? CINNAMON : MATE;
    const empty = d === 'cinnamon' ? '[]' : "'disabled'";
    for (const [schema, keys] of Object.entries(arr)) for (const k of keys) {
      const v = sh('gsettings', ['get', schema, k]);
      if (v === null) continue; // ключа немає в цій версії
      saved.push(['g', schema, k, v]); sh('gsettings', ['set', schema, k, empty]);
    }
    if (d === 'cinnamon') for (const [schema, keys] of Object.entries(CINNAMON_STR)) for (const k of keys) {
      const v = sh('gsettings', ['get', schema, k]);
      if (v !== null) { saved.push(['g', schema, k, v]); sh('gsettings', ['set', schema, k, "''"]); }
    }
  } else if (d === 'xfce') {
    const out = sh('xfconf-query', ['-c', 'xfce4-keyboard-shortcuts', '-l', '-v']) || '';
    for (const line of out.split('\n')) {
      const m = /^(\S+)\s+(.*)$/.exec(line.trim());
      if (!m || !XFCE_PROPS.test(m[1])) continue;
      saved.push(['x', m[1], m[2]]); sh('xfconf-query', ['-c', 'xfce4-keyboard-shortcuts', '-p', m[1], '-s', '']);
    }
  }
  return { saved, desktop: d };
}
function restoreShortcuts(backup) {
  if (!isLinux || !backup?.saved) return {};
  for (const s of backup.saved) {
    if (s[0] === 'g') sh('gsettings', ['set', s[1], s[2], s[3]]);
    else sh('xfconf-query', ['-c', 'xfce4-keyboard-shortcuts', '-p', s[1], '-s', s[2]]);
  }
  return {};
}

// ---------- Програми для практичних робіт («🧰 Програми» в кіоску) ----------
// Команда: "winword.exe", "soffice.exe --writer", "C:\Program Files\X\x.exe --arg", "libreoffice --calc"
function splitCommand(cmd) {
  const s = String(cmd || '').trim().replace(/%([^%]+)%/g, (m, v) => process.env[v] ?? m);
  const exe = /^(.*?\.exe)(\s+.*)?$/i.exec(s);
  if (exe) return { file: exe[1].replace(/^"|"$/g, ''), args: (exe[2] || '').trim().split(/\s+/).filter(Boolean) };
  const [file, ...args] = s.split(/\s+/);
  return { file, args };
}
const fs_ = require('fs');
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000, windowsHide: true }); } catch { return ''; } };
function whereWin(exe) {
  // як «Пуск»: реєстр App Paths (Office, LibreOffice), потім PATH (notepad, mspaint, calc)
  for (const root of ['HKLM\\SOFTWARE', 'HKCU\\SOFTWARE', 'HKLM\\SOFTWARE\\WOW6432Node']) {
    const out = run('reg', ['query', `${root}\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, '/ve']);
    const m = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(out);
    if (m) { const p = m[1].trim().replace(/^"|"$/g, '').replace(/%([^%]+)%/g, (x, v) => process.env[v] ?? x); if (fs_.existsSync(p)) return p; }
  }
  const w = run('where', [exe]).split(/\r?\n/).find(Boolean);
  return w ? w.trim() : startMenu().get(exe.toLowerCase()) || null;
}
// Багато програм (GIMP, Blender, Audacity…) у реєстрі App Paths немає — шукаємо їх за ярликами меню «Пуск»
let readLink = null, menu = null, menuAt = 0;
const setLinkReader = fn => { readLink = fn; menu = null; };   // main.js передає shell.readShortcutLink
function startMenu() {
  if (menu && Date.now() - menuAt < 60000) return menu;
  menu = new Map(); menuAt = Date.now();
  const scan = (dir, depth) => {
    let l; try { l = fs_.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of l) {
      const p = require('path').join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) scan(p, depth + 1); continue; }
      if (!/\.lnk$/i.test(e.name) || /uninstall|видал/i.test(e.name)) continue;
      try { const t = readLink(p).target, n = t.split(/[\\/]/).pop().toLowerCase(); if (/\.exe$/.test(n) && !menu.has(n) && fs_.existsSync(t)) menu.set(n, t); } catch { /* зіпсований ярлик */ }
    }
  };
  if (readLink) for (const r of [process.env.ProgramData, process.env.APPDATA]) if (r) scan(r + '\\Microsoft\\Windows\\Start Menu\\Programs', 0);
  return menu;
}
const appCache = new Map();
/** Перша доступна на цьому ПК команда з переліку або null */
function resolveApp(app) {
  const key = JSON.stringify([app.win, app.linux]);
  if (appCache.has(key)) return appCache.get(key);
  let found = null;
  for (const c of (isWin ? app.win : app.linux) || []) {
    const { file, args } = splitCommand(c);
    if (!file) continue;
    let full = null;
    if (isWin) full = /[\\/]/.test(file) ? (fs_.existsSync(file) ? file : null) : whereWin(file);
    else full = file.startsWith('/') ? (fs_.existsSync(file) ? file : null) : (run('which', [file]).trim() || null);
    if (full) { found = { file: full, args }; break; }
  }
  appCache.set(key, found);
  return found;
}
function launchApp(app, extraArgs = []) {
  const r = resolveApp(app);
  if (!r) return false;
  const { spawn } = require('child_process');
  spawn(r.file, [...r.args, ...extraArgs], { detached: true, stdio: 'ignore', windowsHide: false, ...(isWin && /\\Program Files|\\AppData\\/i.test(r.file) ? { cwd: require('path').dirname(r.file) } : {}) }).unref();   // OBS та інші запускаються лише зі своєї папки
  return true;
}

module.exports = { isWin, isLinux, normName, parsePs, parseTasklist, processes, details, killByTeacher, parsePsJson, parsePsFull, kill, findBlocked, openedByUser, aiInTitle, setAutostart, disableShortcuts, restoreShortcuts, desktop, splitCommand, setLinkReader, resolveApp, launchApp };
