'use strict';
// Пошук і видалення програм на справжній ОС (у збірці кіоску): node test/software.js
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { spawnSync, spawn } = require('child_process');
const S = require('../software'), isWin = process.platform === 'win32', H = os.homedir();
const write = (p, t = 'x', mode) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t, { mode }); return p; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const PS = path.join(process.env.SystemRoot || '', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const ps = c => { const r = spawnSync(PS, ['-NoProfile', '-Command', "$ErrorActionPreference='Stop';" + c], { encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout.trim(); };
const UN = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

async function win() {
  const L = process.env.LOCALAPPDATA, PF = process.env.ProgramFiles, game = path.join(L, 'Programs', 'ТестГра'), docs = path.join(H, 'Documents');
  const reg = (root, key, v) => ps(`$k='${root}:\\${UN}\\${key}'; New-Item -Force $k | Out-Null; ${Object.entries(v).map(([n, x]) => `Set-ItemProperty $k '${n}' '${x}'`).join('; ')}`);
  const has = (root, key) => ps(`Test-Path '${root}:\\${UN}\\${key}'`) === 'True';
  // 1. Програма в профілі учня: працює, є в автозапуску, деінсталятора немає
  fs.mkdirSync(game, { recursive: true }); fs.copyFileSync(path.join(process.env.SystemRoot, 'System32/PING.EXE'), path.join(game, 'testgame.exe')); write(path.join(game, 'data', 'a.txt')); fs.chmodSync(path.join(game, 'data', 'a.txt'), 0o444);
  reg('HKCU', 'TestGame', { DisplayName: 'Тест гра', DisplayIcon: path.join(game, 'testgame.exe') + ',0', InstallLocation: game });
  ps(`$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; if (-not (Test-Path $k)) { New-Item -Force $k | Out-Null }; Set-ItemProperty $k 'TestGame' '"${path.join(game, 'testgame.exe')}" -min'`);
  spawn(path.join(game, 'testgame.exe'), ['-n', '100', '127.0.0.1'], { stdio: 'ignore', detached: true }).unref();
  // 2. Запис реєстру, що вказує на теку документів: стирати її не можна
  const keep = write(path.join(docs, 'важливе.txt')); reg('HKCU', 'TestTrap', { DisplayName: 'Пастка', InstallLocation: docs });
  // 3. Завантажений файл без встановлення
  const dl = write(path.join(H, 'Downloads', 'гра', 'testportable.exe'));
  const t = Date.now(), r = await S.scan(['testportable.exe', 'testgame.exe']); console.log(`Програм: ${r.items.length}, ${Date.now() - t} мс, адміністратор: ${r.admin}, неповна: ${r.partial}`);
  for (const i of r.items.slice(0, 200)) if (/тест|пастка|portable|firefox|chrome|edge|7-zip/i.test(i.name)) console.log(JSON.stringify(i));
  const g = r.items.find(i => i.id === 'reg:HKCU:TestGame'); assert(g, 'програму з профілю не знайдено'); assert.strictEqual(g.name, 'Тест гра'); assert.strictEqual(g.scope, 'user'); assert(g.autostart, 'автозапуск не помічено'); assert(g.exes.includes('testgame.exe'));
  assert(r.items.some(i => i.id === 'file:' + dl), 'завантажений файл не знайдено'); assert(!r.items.some(i => i.id === 'file:' + path.join(game, 'testgame.exe')), 'файл встановленої програми показано двічі');
  assert(r.items.some(i => i.scope === 'machine'), 'немає програм для всіх користувачів'); assert.strictEqual(r.admin, true);
  const x = await S.remove(['reg:HKCU:TestGame', 'reg:HKCU:TestTrap', 'file:' + dl, 'reg:HKLM:Anything', 'щось']); console.log(JSON.stringify(x));
  assert.deepStrictEqual(x.map(i => i.ok), [true, false, true, false, false]);
  assert(!fs.existsSync(game) && !has('HKCU', 'TestGame'), 'програма лишилася'); assert(fs.existsSync(keep), 'стерто документи!'); assert(!fs.existsSync(dl));
  assert.strictEqual(ps(`[bool](Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').TestGame`), 'False');
  assert(fs.readdirSync(path.join(L, 'InfoKlas', 'quarantine')).some(n => n.endsWith('testportable.exe.blocked')));

  // 4. Служба від імені SYSTEM: програма для всіх користувачів
  const good = path.join(PF, 'InfoKlas Test'), bad = path.join(PF, 'InfoKlas Weak'), src = key => `using Microsoft.Win32; public class P { public static void Main(string[] a) { using (var b = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64)) b.DeleteSubKeyTree(@"${UN}\\${key}"); System.IO.File.WriteAllText(@"${good}\\who.txt", System.Security.Principal.WindowsIdentity.GetCurrent().Name + "|" + string.Join(" ", a)); } }`;
  for (const [dir, key] of [[good, 'TestGood'], [bad, 'TestWeak']]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 's.cs'), src(key));
    ps(`Add-Type -TypeDefinition ([IO.File]::ReadAllText('${path.join(dir, 's.cs')}')) -OutputAssembly '${path.join(dir, 'unins000.exe')}' -OutputType ConsoleApplication; icacls '${dir}' /setowner '*S-1-5-32-544' /T /Q | Out-Null`);
    reg('HKLM', key, { DisplayName: key, UninstallString: `"${path.join(dir, 'unins000.exe')}"` });
  }
  reg('HKLM', 'TestOther', { DisplayName: 'Потрібна програма', UninstallString: `"${path.join(good, 'unins000.exe')}"` });   // учень підмінив назву в списку
  ps(`icacls '${bad}' /grant '*S-1-5-32-545:(OI)(CI)M' /T /Q | Out-Null`);   // як у Steam: тека доступна для запису всім
  const got = {}; let asked = 0;
  const srv = http.createServer((q, s) => { let b = ''; q.on('data', c => b += c); q.on('end', () => { s.setHeader('content-type', 'application/json; charset=utf-8'); if (q.url.startsWith('/api/device/service?')) { asked++; s.end(JSON.stringify({ items: asked > 1 ? [] : [['reg:HKLM:TestGood', 'TestGood'], ['reg:HKLM:TestWeak', 'TestWeak'], ['reg:HKCU:TestTrap', 'Пастка'], ['reg:HKLM:TestOther', 'Roblox']].map(([id, name]) => ({ id, name })) })); } else { const j = JSON.parse(b); got[j.id] = j; s.end('{}'); } }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const pd = path.join(process.env.ProgramData, 'InfoKlas'); write(path.join(pd, 'updater.json'), JSON.stringify({ server: `http://127.0.0.1:${srv.address().port}`, key: 'k' }));
  // так само захищає теку справжній скрипт підготовки ПК
  const prot = /function Protect-ProgData[^{]*\{[\s\S]*?\n\}/.exec(fs.readFileSync(path.join(__dirname, '../windows/setup-student.ps1'), 'utf8'))[0];
  const tmp = path.join(os.tmpdir(), 'prot.ps1'); fs.writeFileSync(tmp, `\ufeff$ProgData='${pd}'; $UpdConfig=Join-Path $ProgData 'updater.json'; $usersGroup=(Get-LocalGroup -SID 'S-1-5-32-545').Name\n${prot}\nProtect-ProgData; (Get-Acl $UpdConfig).Owner`);
  console.log('власник:', ps(`& '${PS}' -NoProfile -ExecutionPolicy Bypass -File '${tmp}'`));
  const script = path.join(__dirname, '..', 'windows', 'software.ps1');
  ps(`& '${PS}' -NoProfile -ExecutionPolicy Bypass -File '${script}' -Mode install; Start-ScheduledTask -TaskName 'InfoKlas Kiosk Service'`);
  for (let i = 0; i < 90 && Object.keys(got).length < 4; i++) await wait(1000);
  console.log(JSON.stringify(got)); console.log(fs.existsSync(path.join(good, 'who.txt')) && fs.readFileSync(path.join(good, 'who.txt'), 'utf8'));
  assert(got['reg:HKLM:TestGood']?.ok, 'служба не видалила програму'); assert(!has('HKLM', 'TestGood')); assert(/SYSTEM\|.*VERYSILENT/.test(fs.readFileSync(path.join(good, 'who.txt'), 'utf8')));
  assert.strictEqual(got['reg:HKLM:TestWeak']?.ok, false); assert(/доступ/.test(got['reg:HKLM:TestWeak'].error), 'кирилиця зіпсована'); assert(has('HKLM', 'TestWeak'), 'запущено файл, який міг підмінити учень');
  assert.strictEqual(got['reg:HKCU:TestTrap']?.ok, false);
  ps(`& '${PS}' -NoProfile -ExecutionPolicy Bypass -File '${script}' -Mode uninstall; if (Get-ScheduledTask 'InfoKlas Kiosk Service' -ErrorAction SilentlyContinue) { throw 'завдання лишилося' }`);
  assert.strictEqual(got['reg:HKLM:TestOther']?.ok, false); assert(/не збігається/.test(got['reg:HKLM:TestOther'].error)); assert(has('HKLM', 'TestOther'), 'видалено не ту програму');
  srv.close();
}
async function linux() {
  const app = write(path.join(H, 'Games', 'TestGame.AppImage'), '#!/bin/sh\n', 0o755), bin = write(path.join(H, 'Games', 'testgame2'), '#!/bin/sh\n', 0o755);
  const d = write(path.join(H, '.local/share/applications', 'testgame2.desktop'), `[Desktop Entry]\nType=Application\nName=Тест гра\nExec=${bin} %U\n`);
  const r = await S.scan(['testgame']); console.log(`Програм: ${r.items.length}`, JSON.stringify(r.items.filter(i => i.scope === 'user')));
  assert(r.items.some(i => i.id === 'file:' + app)); assert(r.items.some(i => i.id === 'desktop:' + d && i.name === 'Тест гра' && i.exes[0] === 'testgame2'));
  const x = await S.remove(['file:' + app, 'desktop:' + d, 'file:/etc/hostname', 'desktop:/usr/share/applications/x.desktop']); console.log(JSON.stringify(x));
  assert.deepStrictEqual(x.map(i => i.ok), [true, true, false, false]); assert(!fs.existsSync(app) && !fs.existsSync(bin) && !fs.existsSync(d) && fs.existsSync('/etc/hostname'));
}
(isWin ? win() : linux()).then(() => { console.log('OK'); process.exit(0); }).catch(e => { console.error(e); process.exit(1); });
