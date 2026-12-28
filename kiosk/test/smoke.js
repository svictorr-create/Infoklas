'use strict';
// Справжній кіоск + справжній сервер: node test/smoke.js (у корені потрібні залежності сервера)
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { start, until, wait, PW } = require('../../test/helper');
const DBG = 9391, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-smoke-'));
const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).filter(p => p.type === 'page'); } catch { return []; } };
const evalIn = (p, js) => new Promise((ok, no) => { const w = new WebSocket(p.webSocketDebuggerUrl); w.onopen = () => w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: js, awaitPromise: true, returnByValue: true } })); w.onmessage = e => { const m = JSON.parse(e.data); if (m.id !== 1) return; w.close(); const x = m.result; if (x?.exceptionDetails) no(new Error(JSON.stringify(x.exceptionDetails).slice(0, 400))); else ok(x?.result?.value); }; w.onerror = no; });
const page = re => until(async () => (await pages()).find(p => re.test(p.url)), 30000);
let s, k, log = '';
(async () => {
  s = await start({ SOFT_START_MS: 500 }); const { api } = s.teacher;
  const ext = 'https://game.example/';
  await api('/settings', { blocked_apps: ['testgame.exe'], sites_text: 'game.example' }, 'PUT');
  k = spawn(require('electron'), [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--remote-debugging-port=${DBG}`, `--user-data-dir=${dir}`, path.join(__dirname, '..')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  k.stdout.on('data', d => { log += d; }); k.stderr.on('data', d => { log += d; });
  // перше налаштування → блокування
  const setup = await page(/setup\.html/); await wait(500);
  const r = await evalIn(setup, `kiosk.register(${JSON.stringify({ server: s.base, login: 'teacher', password: PW, computer_no: 7 })})`); assert(!r || r.ok, r?.error);   // сторінка може перемкнутися раніше за відповідь
  const lock = await page(/lock\.html/); await wait(800); const dev = () => api('/devices').then(l => l.find(d => d.computer_no === 7));
  await until(async () => (await dev())?.online); console.log('кіоск', (await dev()).kiosk_version, await evalIn(lock, 'navigator.userAgent'));
  assert.strictEqual((await evalIn(lock, "kiosk.unlock('000000')")).ok, false);
  // одноразовий код відкриває вхід учня; сторінка бачить кіоск
  const { code } = await api('/unlock-codes', {}); evalIn(lock, `kiosk.unlock('${code}')`).catch(() => {});
  let app = await page(new RegExp('^' + s.base)); await until(async () => (await evalIn(app, 'document.body?.innerText.length || 0')) > 30);
  assert.deepStrictEqual(await evalIn(app, '[kiosk.isKiosk, kiosk.computerNo]'), [true, 7]); assert.strictEqual((await dev()).locked, 0);
  assert.match(await evalIn(app, 'kiosk.capture()'), /^data:image\/jpeg;base64,.{1000}/, 'немає знімка екрана');
  const f = await evalIn(app, "kiosk.folder.write({student:'Тест',lesson:'Урок',name:'а.txt',data:new Uint8Array([49]).buffer}).then(()=>kiosk.folder.info({student:'Тест',lesson:'Урок'}))"); assert(f.files.includes('а.txt')); fs.rmSync(path.dirname(f.path), { recursive: true, force: true });
  // дочірнє вікно з кроками і заблокований сайт
  await evalIn(app, "void window.open('/#/mini/1','steps','width=400,height=300')"); await until(async () => (await pages()).filter(p => p.url.startsWith(s.base)).length === 2, 15000);
  await evalIn(app, `kiosk.openUrl({id:'x',url:${JSON.stringify(ext)}})`); const b = await page(/^data:text\/html/); await until(async () => /заблоковано/.test(await evalIn(b, "document.body?.innerText || ''"))); await evalIn(app, "kiosk.closeUrl('x')");
  // програми й процеси
  await until(async () => (await api('/software')).pcs[0].software_at, 110000); assert((await api(`/devices/${(await dev()).id}/software`)).items.length > 0, 'немає списку програм');
  assert((await api(`/devices/${(await dev()).id}/processes`)).procs.length > 0);
  await api('/devices/command', { cmd: 'lock' }); await page(/lock\.html/);
  const gone = new Promise(r => k.once('exit', r)); await api('/devices/command', { cmd: 'exit' }); await Promise.race([gone, wait(15000).then(() => { throw new Error('кіоск не закрився'); })]);
  const bad = log.split('\n').filter(l => /Uncaught|UnhandledPromise|TypeError|ReferenceError|Unable to load preload/.test(l)); assert.deepStrictEqual(bad, []);
  console.log('OK', log.split('\n').filter(l => /DIAG/.test(l)).join('\n'));
})().catch(e => { console.error(e, '\n', log.split('\n').filter(l => /DIAG/.test(l)).join('\n'), 'exitCode', k && k.exitCode); process.exitCode = 1; }).finally(async () => { if (k && k.exitCode === null) k.kill(); await s?.stop(); await wait(800); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ще зайнято */ } process.exit(); });
