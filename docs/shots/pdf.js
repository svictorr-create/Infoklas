// PDF-версії інструкцій (docs/pdf) з готової довідки server/help.  Спершу: python3 docs/build-help.py, потім: node docs/shots/pdf.js
'use strict';
const fs = require('fs'), path = require('path'), { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', '..'), HELP = path.join(ROOT, 'server', 'help');
const BOOKS = { admin: 'адміністратора', teacher: 'вчителя', mobile: 'мобільного додатка', student: 'учня' };
const css = `body{font:11pt/1.5 system-ui,"Segoe UI",sans-serif;color:#1d2433;margin:0}h1{color:#3b5bdb;font-size:22pt;margin:0 0 6pt}h2{font-size:16pt;border-bottom:2px solid #dbe1f0;padding-bottom:3pt;margin:20pt 0 8pt}h3{font-size:13pt;margin:14pt 0 6pt}
h1,h2,h3{break-after:avoid}img{display:block;max-width:100%;max-height:200mm;margin:8pt auto;border:1px solid #dbe1f0;border-radius:6px}p:has(>img){break-inside:avoid}a{color:#3b5bdb;text-decoration:none}hr{display:none}
code{font:9.5pt ui-monospace,Consolas,monospace;background:#eef1f7;padding:1px 4px;border-radius:4px;overflow-wrap:anywhere}pre{background:#eef1f7;padding:8pt;border-radius:6px;white-space:pre-wrap}pre code{padding:0}
blockquote{margin:8pt 0;padding:4pt 12pt;background:#fff9db;border-left:4px solid #ffd43b;break-inside:avoid}table{border-collapse:collapse;width:100%;font-size:10pt}th,td{border:1px solid #cfd5e3;padding:4pt 7pt;text-align:left;vertical-align:top}th{background:#f1f3f9}tr{break-inside:avoid}`;
(async () => {
  const br = await chromium.launch();
  await Promise.all(Object.entries(BOOKS).map(async ([b, who]) => {
    const p = await br.newPage(), title = `ІнфоКлас — Інструкція ${who}`, tmp = path.join(HELP, `.${b}-print.html`);
    // у PDF немає сторінки довідки, що обробляє посилання, — повертаємо звичайні якорі
    const body = fs.readFileSync(path.join(HELP, b + '.html'), 'utf8').replace(/help\/img\/([\w-]+\.webp)/g, (m, f) => 'data:image/webp;base64,' + fs.readFileSync(path.join(HELP, 'img', f)).toString('base64')).replaceAll('loading="lazy"', '')
      .replace(/<a ([^>]*)>/g, (m, a) => { const t = /data-anchor="([^"]+)"/.exec(a); return t ? `<a href="#${t[1]}">` : /#\/guide\//.test(a) ? '<a>' : m; });
    fs.writeFileSync(tmp, `<!doctype html><html lang="uk"><meta charset="utf-8"><title>${title}</title><style>${css}</style>${body}`);
    try {
      await p.goto('file://' + tmp, { waitUntil: 'load' });
      const bad = await p.evaluate(() => [...document.images].filter(i => !i.naturalWidth).map(i => i.src)); if (bad.length) throw new Error('немає малюнків: ' + bad);
      // JPEG іде в PDF без перетворення — файл у кілька разів менший
      await p.evaluate(async () => { for (const i of document.images) { const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext('2d').drawImage(i, 0, 0); i.src = c.toDataURL('image/jpeg', 0.82); await i.decode(); } });
      await p.pdf({ path: path.join(ROOT, 'docs', 'pdf', title + '.pdf'), format: 'A4', margin: { top: '15mm', bottom: '16mm', left: '15mm', right: '15mm' }, printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>',
        footerTemplate: `<div style="font:8pt sans-serif;color:#868e96;width:100%;padding:0 15mm;display:flex;justify-content:space-between"><span>${title}</span><span class="pageNumber"></span></div>` });
    } finally { fs.rmSync(tmp, { force: true }); }
  }));
  await br.close(); console.log('PDF готові');
})().catch(e => { console.error(e); process.exit(1); });
