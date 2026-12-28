'use strict';
const test = require('node:test'), assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { spawnSync } = require('child_process'), JSZip = require('jszip');
const { ROOT } = require('./helper'), { sendZip } = require('../server/zip');
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'infoklas-test-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const serve = async (t, fn) => { const s = http.createServer((q, r) => { r.status = c => { r.statusCode = c; return r; }; r.json = j => r.end(JSON.stringify(j)); fn(r); }); await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.close()); return `http://127.0.0.1:${s.address().port}`; };

test('архів робіт: вміст, кирилиця, порожній файл', async t => {
  const d = tmp(t), data = { 'Андрієнко Марія/Моє хобі.docx': crypto.randomBytes(300000), 'Бондар/порожній.txt': Buffer.alloc(0), 'Бондар/a.txt': Buffer.from('привіт') };
  const list = Object.entries(data).map(([name, b], i) => { const p = path.join(d, 'f' + i); fs.writeFileSync(p, b); return { name, path: p, date: new Date() }; });
  const r = await fetch(await serve(t, res => sendZip(res, list))), buf = Buffer.from(await r.arrayBuffer()); assert.strictEqual(+r.headers.get('content-length'), buf.length);
  const z = await JSZip.loadAsync(buf, { checkCRC32: true }); assert.deepStrictEqual(Object.keys(z.files).filter(n => !z.files[n].dir).sort(), Object.keys(data).sort());
  for (const [n, b] of Object.entries(data)) assert(b.equals(await z.file(n).async('nodebuffer')), n);
});
test('великий архів не займає пам\'ять, обрив не валить сервер, понад 4 ГБ — зрозуміла відмова', async t => {
  const d = tmp(t), big = path.join(d, 'big'); fs.writeFileSync(big, ''); fs.truncateSync(big, 150 * 1024 * 1024);
  const url = await serve(t, res => sendZip(res, [1, 2, 3].map(i => ({ name: i + '.bin', path: big })))), was = process.memoryUsage().rss; let max = 0, n = 0;
  for await (const c of (await fetch(url)).body) { n += c.length; max = Math.max(max, process.memoryUsage().rss - was); }
  assert(n > 450 * 1024 * 1024); assert(max < 200 * 1024 * 1024, `пам'ять зросла на ${Math.round(max / 1048576)} МБ`);
  const ac = new AbortController(), r = await fetch(url, { signal: ac.signal }); await r.body.getReader().read(); ac.abort(); await new Promise(r => setTimeout(r, 300));
  fs.truncateSync(big, 2 ** 31); assert.strictEqual((await fetch(url)).status, 413);
});
test('старі записи журналу й сповіщень прибираються', t => {
  const d = tmp(t), code = `const {run,all}=require('./server/db'),{trimLogs}=require('./server/cleanup');
    const u=(l)=>Number(run("INSERT INTO users(role,name,login,pw_hash) VALUES('student',?,?,'x')",l,l).lastInsertRowid),a=u('a1'),b=u('b1');
    for(const [x,ago] of [[a,'-800 days'],[a,'-500 days'],[b,'-500 days'],[b,'-5 days']]) run("INSERT INTO login_log(user_id,at) VALUES(?,datetime('now',?))",x,ago);
    for(const [r,ago] of [[1,'-70 days'],[0,'-70 days'],[0,'-200 days'],[1,'-1 days']]) run("INSERT INTO notifications(user_id,text,read,created_at) VALUES(?,'t',?,datetime('now',?))",a,r,ago);
    const n=trimLogs(); console.log(JSON.stringify([n,all('SELECT user_id FROM login_log ORDER BY id').map(r=>r.user_id===a?'a':'b'),all('SELECT read FROM notifications ORDER BY id').map(r=>r.read)]));`;
  const r = spawnSync(process.execPath, ['--no-warnings', '-e', code], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATA_DIR: d } });
  assert.strictEqual(r.status, 0, r.stderr); assert.deepStrictEqual(JSON.parse(r.stdout.trim().split('\n').pop()), [4, ['a', 'b'], [0, 1]]);
});
