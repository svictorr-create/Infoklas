'use strict';
// Windows: програма, якої немає в реєстрі App Paths і PATH, має знайтися за ярликом меню «Пуск». Запуск: npx electron test/links.js
const { app, shell } = require('electron'), fs = require('fs'), path = require('path'), assert = require('assert');
const P = require('../platform');
app.whenReady().then(() => {
  const dir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'InfoKlasTest'), exe = path.join(app.getPath('temp'), 'ik test', 'IkTestApp.exe');
  let code = 0;
  try {
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.copyFileSync(path.join(process.env.WINDIR, 'System32', 'where.exe'), exe);
    assert.strictEqual(P.resolveApp({ win: ['iktestapp.exe'], linux: ['a'] }), null);
    assert(shell.writeShortcutLink(path.join(dir, 'Ik Test.lnk'), 'create', { target: exe }));
    P.setLinkReader(f => shell.readShortcutLink(f)); const t = Date.now();
    const r = P.resolveApp({ win: ['iktestapp.exe --x'], linux: ['b'] }); console.log(r, Date.now() - t, 'мс');
    assert(r, 'програму за ярликом не знайдено'); assert.strictEqual(fs.realpathSync.native(r.file).toLowerCase(), fs.realpathSync.native(exe).toLowerCase()); assert.deepStrictEqual(r.args, ['--x']);
    assert.strictEqual(P.resolveApp({ win: ['nema-takoi.exe'], linux: ['c'] }), null);
    console.log('OK');
  } catch (e) { console.error(e); code = 1; }
  fs.rmSync(dir, { recursive: true, force: true }); app.exit(code);
});
