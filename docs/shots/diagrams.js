// Схеми зі словами програми: docs/img/d-student-flow.png і d-mobile-notify.png.  Запуск: node docs/shots/diagrams.js
'use strict';
const path = require('path'), { chromium } = require('playwright');
const D = {
  'd-student-flow': { color: '#3b5bdb', w: 118, items: [['🔑', 'Увійди', 'PIN з картки, вдома — логін і пароль'], ['🚀', '«До роботи»', 'відкрий урок'], ['☑️', 'Крок за кроком', 'крок зроблено — постав ✓'], ['❓', 'Не зрозуміло?', 'натисни «Пояснення»'], ['💾', 'Збережи у папку', 'Документи › InfoKlas'], ['✅', '«Роботу виконано»', 'оціни себе і надішли']] },
  'd-mobile-notify': { color: '#7048e8', w: 160, foot: 'Якщо Android закрив додаток у фоні, сповіщення не прийде — події видно в 🔔 після відкриття додатку',
    items: [['🙋', 'Учень питає', 'кнопка «❓ Пояснення» або «Роботу виконано»'], ['📳', 'Телефон вібрує', 'якщо додаток відкритий — підказка вгорі екрана'], ['🔔', 'Сповіщення Android', 'якщо додаток згорнутий'], ['👆', 'Торкніться', 'відкриється урок із запитанням'], ['📤', 'Відповідь', 'учень одразу бачить пояснення']] },
};
(async () => {
  const br = await chromium.launch(), p = await br.newPage({ viewport: { width: 1200, height: 400 }, deviceScaleFactor: 2 });
  for (const [name, d] of Object.entries(D)) {
    await p.setContent(`<style>body{margin:0;background:#fff;font:14px/1.2 system-ui,sans-serif;color:#1d2433}#r{padding:28px}.f{display:flex;align-items:stretch;justify-content:space-between}
      .c{box-sizing:border-box;width:${d.w + 24}px;border:2px solid #dbe1f0;border-radius:14px;padding:14px 8px;text-align:center}.n{width:34px;height:34px;border-radius:50%;background:${d.color};color:#fff;font:700 16px/34px system-ui;margin:0 auto 6px}
      .i{font-size:36px;line-height:46px}b{display:block;font-size:15px;margin:6px 0 5px}small{font-size:13px;color:#56607a}.a{align-self:center;font-size:26px;color:#868e96}p{text-align:center;color:#56607a;margin:16px 0 0}</style>
      <div id="r"><div class="f">${d.items.map(([i, t, s], k) => `${k ? '<span class="a">→</span>' : ''}<div class="c"><div class="n">${k + 1}</div><div class="i">${i}</div><b>${t}</b><small>${s}</small></div>`).join('')}</div>${d.foot ? `<p>${d.foot}</p>` : ''}</div>`);
    await p.locator('#r').screenshot({ path: path.join(__dirname, '..', 'img', name + '.png') });
  }
  await br.close(); console.log('Схеми готові');
})();
