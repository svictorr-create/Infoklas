'use strict';
const test = require('node:test'), assert = require('assert'), { io } = require('socket.io-client');
const { start, wait, until, PW } = require('./helper');
const it = (id, scope, name, exes = [], o = {}) => ({ id, scope, kind: 'program', name, publisher: '', version: '1', exes, path: '', autostart: false, ...o });
test('встановлені програми: пошук, сповіщення, видалення', async t => {
  const s = await start({ SOFT_START_MS: 50, SOFT_NOTIFY_MS: 300 }), { api } = s.teacher, pcs = {}, removed = [], socks = [];
  t.after(() => { socks.forEach(x => x.close()); return s.stop(); });
  const pc = async (no, items, { version = '2.0.0', admin = false } = {}) => {
    const { key } = await api('/device/register', { login: 'teacher', password: PW, computer_no: no, name: 'PC' + no });
    const k = io(s.base, { auth: { deviceKey: key, version }, transports: ['websocket'] }), p = pcs[no] = { key, items, files: null }; socks.push(k);
    k.on('device:software-scan', (o, cb) => { p.files = o.files; cb({ items: p.items, admin, partial: false }); });
    k.on('device:software-remove', ({ ids: [id] }, cb) => { removed.push(`${no} ${id}`); const bad = /Stuck/.test(id); if (!bad) p.items = p.items.filter(i => i.id !== id); cb({ results: [{ id, ok: !bad, error: bad ? 'зайнято' : undefined }] }); });
  };
  await pc(1, [it('reg:HKCU:roblox', 'user', 'Roblox Player for student', ['RobloxPlayerBeta.exe']), it('reg:HKLM:Chrome', 'machine', 'Google Chrome'), it('reg:HKLM:Edge', 'machine', 'Microsoft Edge', ['msedge.exe']), it('reg:HKLM:Java', 'machine', 'Java 8', ['javaw.exe']), it('reg:HKCU:edu', 'user', 'Minecraft Education', ['Minecraft.Windows.exe']), it('reg:HKLM32:Steam', 'machine', 'Steam', ['steam.exe'])]);
  await pc(2, [it('file:C:\\d\\RobloxPlayerBeta.exe', 'user', 'RobloxPlayerBeta.exe', ['RobloxPlayerBeta.exe'], { kind: 'file' }), it('reg:HKCU:Discord', 'user', 'Discord', ['Discord.exe']), it('reg:HKCU:Old', 'user', 'Стара програма', ['old.exe'])]);
  await pc(3, [it('reg:HKCU:Discord', 'user', 'Discord', ['Discord.exe'])], { admin: true });
  await pc(4, [], { version: '1.8.0' }); await pc(5, [it('reg:HKLM32:Steam', 'machine', 'Steam', ['steam.exe'])], { version: '1.9.0' });
  const view = l => l.map(g => `${g.title}: ${g.items.map(i => i.pc)}`).sort(), ov = () => api('/software');
  await until(async () => (await ov()).pcs.filter(p => p.software_at).length === 4); let o = await ov();
  assert.deepStrictEqual(view(o.forbidden), ['Discord: 2,3', 'Roblox: 1,2', 'Steam: 1,5']); assert.deepStrictEqual(view(o.browsers), ['Google Chrome: 1']); assert.strictEqual(o.fresh.length, 0);
  assert.deepStrictEqual(removed, [], 'без дозволу вчителя нічого не видаляємо'); assert(pcs[1].files.includes('robloxplayerbeta.exe') && !pcs[1].files.includes('javaw.exe')); assert.strictEqual(pcs[4].files, null);
  await wait(600); const note = JSON.stringify(await api('/notifications')); assert(/ПК 1[^"]*Roblox/.test(note)); assert(!/Chrome|Java|Education/.test(note));

  // Для всіх користувачів: служба отримує назву, щоб звірити її з реєстром; старому кіоску таке не доручаємо
  const steam = o.forbidden.find(g => g.title === 'Steam').items; await api('/software/remove', { ids: steam.map(i => i.id) });
  const svc = n => fetch(`${s.base}/api/device/service?key=${pcs[n].key}`).then(r => r.json());
  assert.deepStrictEqual(await svc(1), { items: [{ id: 'reg:HKLM32:Steam', name: 'Steam' }] }); assert.deepStrictEqual(await svc(5), { items: [] });
  assert.match((await ov()).forbidden.find(g => g.title === 'Steam').items.find(i => i.pc === 5).error, /2\.0\.0/);
  await api('/device/service-result', { key: pcs[1].key, id: 'reg:HKLM32:Steam', ok: false, error: 'назва не збігається' }); assert.deepStrictEqual(await svc(1), { items: [] });
  assert.strictEqual((await fetch(`${s.base}/api/device/service?key=x`)).status, 403);

  // Сервісний режим: лише профіль учня, не запис адміністратора і не винятки
  await api('/software/allow', { title: 'Discord' }); await api('/software', { auto: true }, 'PUT'); await until(() => removed.length === 2);
  assert.deepStrictEqual([...removed].sort(), ['1 reg:HKCU:roblox', '2 file:C:\\d\\RobloxPlayerBeta.exe']);
  await until(async () => !(await ov()).pcs.some(p => p.busy));
  pcs[2].items.push(it('reg:HKCU:Stuck', 'user', 'Roblox'), it('reg:HKCU:New', 'user', 'Якась гра', ['newgame.exe'])); await api('/software', { auto: true, auto_new: true }, 'PUT');
  for (let i = 0; i < 5; i++) { await api('/software/scan', {}); await until(async () => !(await ov()).pcs.some(p => p.busy)); }
  assert.strictEqual(removed.filter(r => /Stuck/.test(r)).length, 3, 'невдале видалення не повторюємо без кінця'); assert(removed.includes('2 reg:HKCU:New')); assert(!removed.some(r => /Old|edu|Discord/.test(r)));
  await api('/guard/block', { apps: ['old.exe'], title: 'x' }); await until(() => removed.includes('2 reg:HKCU:Old'), 9000);
});
