'use strict';
// ШІ у звичайному браузері кіоск упізнає за заголовком вікна. Запуск: npx electron test/titles.js (Linux — у сеансі з віконним менеджером)
const { app, desktopCapturer } = require('electron'), fs = require('fs'), path = require('path'), assert = require('assert'), { spawn } = require('child_process');
const P = require('../platform');
app.whenReady().then(async () => {
  let code = 0;
  try {
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'ikt-')), page = path.join(dir, 'p.html');
    fs.writeFileSync(page, '<meta charset="utf-8"><title>ChatGPT</title>test');
    const exe = P.isWin ? path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe') : 'google-chrome';
    const c = spawn(exe, ['--no-first-run', '--no-default-browser-check', ...(P.isWin ? [] : ['--no-sandbox']), '--user-data-dir=' + path.join(dir, 'u'), '--new-window', 'file://' + (P.isWin ? '/' + page.replace(/\\/g, '/') : page)], { stdio: 'ignore' });
    let names = [], hit = null;
    for (let i = 0; i < 20 && !hit; i++) {
      await new Promise(r => setTimeout(r, 1500));
      names = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).map(w => w.name);
      hit = names.map(P.aiInTitle).find(Boolean);
    }
    console.log(names); assert.strictEqual(hit, 'ChatGPT');
    if (P.isWin) assert.deepStrictEqual(await P.openedByUser([{ name: 'msedge.exe' }]), ['msedge.exe'], 'браузер з вікном має бути порушенням');
    c.kill(); console.log('OK');
  } catch (e) { console.error(e); code = 1; }
  app.exit(code);
});
