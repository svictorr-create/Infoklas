'use strict';
// Перевірка диспетчера завдань на справжній ОС (запускається у збірці кіоску): node test/procs.js
const assert = require('assert'), { spawn } = require('child_process');
const P = require('../platform');
const wait = ms => new Promise(r => setTimeout(r, ms));
const list = () => new Promise(r => P.details(r)), kill = o => new Promise(r => P.killByTeacher(o, r));
(async () => {
  for (const [t, w] of [['ChatGPT - Google Chrome', 'ChatGPT'], ['Google Gemini - Mozilla Firefox', 'Google Gemini'], ['Розвʼязок задачі - Claude - Google Chrome', 'Claude'], ['Microsoft Copilot: Your AI companion - Profile 1 - Microsoft\u200b Edge', 'Microsoft Copilot'], ['ChatGPT', 'ChatGPT'],
    ['chatgpt - Пошук Google - Google Chrome', null], ['Claude Monet - Google Chrome', null], ['ChatGPT — Вікіпедія - Mozilla Firefox', null], ['Реферат про ChatGPT - Word', null], ['Конспект - Claude - Блокнот', null], ['', null]]) assert.strictEqual(P.aiInTitle(t), w, t);
  const [cmd, args, name] = P.isWin ? ['notepad.exe', [], 'notepad.exe'] : ['sleep', ['100'], 'sleep'];
  const c = spawn(cmd, args, { stdio: 'ignore' }); await wait(4000);
  const t = Date.now(), l = await list(); console.log(`Процесів: ${l.length}, за ${Date.now() - t} мс`);
  for (const p of l.slice(0, 200).filter(p => p.title || p.name.toLowerCase() === name)) console.log(JSON.stringify(p));
  const p = l.find(x => x.name.toLowerCase() === name); if (P.isWin) { const bg = await P.openedByUser([{ name: 'msedge.exe' }, { name: 'notepad.exe' }]); assert.deepStrictEqual(bg, ['notepad.exe'], 'фоновий браузер без вікна не має бути порушенням'); } assert(p, 'запущену програму не знайдено у списку');
  assert(p.mem > 0, "немає обсягу пам'яті (спрацював запасний спосіб?)"); assert(!p.system);
  if (P.isWin) { const e = l.find(x => /^(svchost|dwm|csrss|winlogon|conhost)\.exe$/i.test(x.name)); if (e) { assert(e.system); assert((await kill(e)).error, 'системний процес не захищено'); } }
  assert((await kill({ pid: p.pid, name: 'інша' })).error);
  assert.deepStrictEqual(await kill(p), { ok: true }); await wait(1500);
  assert(!(await list()).some(x => x.pid === p.pid), 'процес не завершено');
  await wait(1500);
  assert((await list()).some(x => x.cpu !== null), 'немає навантаження процесора');
  console.log('OK'); c.unref(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
