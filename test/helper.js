'use strict';
// Справжній сервер з порожньою базою на окремому порту — для перевірок
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const ROOT = path.join(__dirname, '..'), PW = 'Test12345!';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('не дочекалися: ' + fn); await wait(60); } }
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function start(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infoklas-test-')), port = await freePort(), base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'server', 'index.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, TEACHER_PASSWORD: PW, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = ''; srv.stderr.on('data', d => { log += d; });
  await until(async () => { try { return (await fetch(base)).ok; } catch { return false; } }, 20000);
  const client = () => {
    let cookie = '';
    const raw = async (u, body, method) => { const r = await fetch(base + '/api' + u, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }), cookie }, body: body instanceof FormData ? body : body && JSON.stringify(body) }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return r; };
    const api = async (...a) => { const r = await raw(...a), j = await r.json().catch(() => null); if (!r.ok) throw Object.assign(new Error(`${a[0]}: ${r.status} ${j?.error}`), { status: r.status }); return j; };
    return { raw, api, get cookie() { return cookie; } };
  };
  const teacher = client(); await teacher.api('/login', { login: 'teacher', password: PW });
  return { base, dir, client, teacher, log: () => log, stop: () => new Promise(r => { srv.once('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Windows ще тримає базу */ } r(); }); srv.kill(); }) };
}
module.exports = { start, wait, until, ROOT, PW };
