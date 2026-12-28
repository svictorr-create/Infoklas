'use strict';
const test = require('node:test'), assert = require('assert'), fs = require('fs'), path = require('path');
const { start, ROOT } = require('./helper');
// Кожен маршрут учителя має бути закритий для гостя й учня — зокрема й той, що додадуть згодом
test('права доступу і заголовки', async t => {
  const s = await start(); t.after(() => s.stop());
  const { api } = s.teacher, courses = await api('/courses'), cls = await api('/classes', { name: '6-А', course_id: courses[0]?.id });
  const id = cls.id || (await api('/classes'))[0].id, [st] = await api(`/classes/${id}/students`, { names: 'Андрієнко Марія\nБондар Олег' });
  const pupil = s.client(); await pupil.api('/login', { login: st.login, password: st.password });
  assert.strictEqual((await pupil.api('/me')).user.role, 'student');
  const routes = [...fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8').matchAll(/^app\.(get|post|put|delete|patch)\('\/api(\/[^']+)',(.*)$/gm)].map(m => ({ method: m[1].toUpperCase(), url: m[2].replace(/:\w+/g, '1'), auth: /^\s*auth,/.test(m[3]), teacher: /^\s*auth, teacher,/.test(m[3]) }));
  assert(routes.filter(r => r.teacher).length > 100, 'маршрути не розпізнано');
  const open = [], guest = s.client();
  for (const r of routes) for (const [who, c] of [['гість', guest], ['учень', pupil]]) {
    if (who === 'гість' ? !r.auth : !r.teacher) continue;
    const x = await c.raw(r.url, r.method === 'GET' ? undefined : {}, r.method); await x.arrayBuffer();
    if (![401, 403].includes(x.status)) open.push(`${who} ${r.method} ${r.url} → ${x.status}`);
  }
  assert.deepStrictEqual(open, []);
  // Без входу — лише те, що потрібне для входу, кіоску й телевізора
  assert.deepStrictEqual(routes.filter(r => !r.auth).map(r => r.url.split('/')[1]).filter(x => !['login', 'logout', 'pin-login', 'device', 'tv', 'system'].includes(x)), []);
  const h = (await fetch(s.base)).headers; assert.strictEqual(h.get('x-content-type-options'), 'nosniff'); assert.strictEqual(h.get('x-frame-options'), 'SAMEORIGIN'); assert.strictEqual(h.get('x-powered-by'), null);
  for (const r of routes.filter(r => r.teacher && r.method === 'GET')) { const x = await s.teacher.raw(r.url); await x.arrayBuffer(); assert(x.status < 500, `${r.url} → ${x.status}`); }
});
