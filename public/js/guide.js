// Довідка: для вчителя й адміністратора (інструкції з малюнками) і для учня (як працювати на уроці, що означають кнопки)
import { state, $, $$, esc, modal, onLeave, STATES } from './core.js';

const loadBook = async name => { const r = await fetch('/api/guide/' + name); if (!r.ok) throw new Error('Довідку не знайдено. Оновіть сервер.'); return r.text(); };

// ---------- Вчитель: 📘 ----------
const BOOKS = { teacher: '👩‍🏫 Довідка вчителя', admin: '🛠 Довідка адміністратора', mobile: '📱 Мобільний додаток', student: '🎒 Довідка учня' };
// З якого розділу починати на кожній сторінці системи
const HERE = [[/^#\/live/, 'teacher/7'], [/^#\/journal/, 'teacher/14'], [/^#\/lesson-edit/, 'teacher/5'], [/^#\/course/, 'teacher/4'], [/^#\/help/, 'teacher/12'],
  [/^#\/(submissions|homework|student|folder)/, 'teacher/15'], [/^#\/devices/, 'admin/10'], [/^#\/settings/, 'admin/10'], [/^#\/class/, 'teacher/3']];
export const guideLink = () => '#/guide/' + (HERE.find(([re]) => re.test(location.hash))?.[1] || 'teacher');

export async function guidePage(shell, book, section) {
  if (!BOOKS[book]) book = 'teacher';
  const main = shell(`<div class="guide-tabs">${Object.entries(BOOKS).map(([k, t]) => `<a class="btn ${k === book ? 'primary' : 'ghost'}" href="#/guide/${k}">${t}</a>`).join('')}
      ${book === 'student' ? '<button class="btn ghost" id="g-kid">👀 Коротка довідка, як її бачить учень</button>' : ''}</div>
    <div class="guide"><aside><input type="search" id="gq" placeholder="🔎 Пошук у довідці" aria-label="Пошук у довідці"><nav id="gt"></nav></aside><article class="card prose" id="gb"><p class="muted">Завантаження…</p></article></div>`, '#/guide');
  const box = $('#gb', main);
  try { box.innerHTML = await loadBook(book); } catch (e) { box.innerHTML = `<p class="warn-text">${esc(e.message)}</p>`; return; }
  $('#g-kid', main)?.addEventListener('click', () => studentGuide('lesson'));
  $$('table', box).forEach(t => { const w = document.createElement('div'); w.className = 'g-table'; t.replaceWith(w); w.append(t); });
  // Розділи: заголовок 2-го рівня з усім, що під ним (для змісту й пошуку)
  const secs = []; let cur = null;
  for (const n of [...box.children]) {
    if (n.tagName === 'H2') { cur = document.createElement('section'); n.before(cur); secs.push({ el: cur, title: n.textContent, n: n.dataset.n, id: n.id }); }
    if (cur) cur.append(n);
  }
  const go = el => el?.scrollIntoView({ block: 'start' });
  const q = $('#gq', main);
  const toc = () => {
    const w = q.value.trim().toLowerCase(); let shown = 0;
    $('#gt', main).innerHTML = secs.map((s, i) => { const hit = !w || s.el.textContent.toLowerCase().includes(w); s.el.hidden = !hit; shown += hit; return hit ? `<a href="#" data-s="${i}">${esc(s.title)}</a>` : ''; }).join('') || '<p class="muted">Нічого не знайдено. Спробуйте інше слово.</p>';
    $$('[data-s]', main).forEach(a => a.onclick = e => { e.preventDefault(); go(secs[a.dataset.s].el); });
    if (globalThis.CSS?.highlights) {   // підсвітити знайдені слова
      CSS.highlights.delete('guide');
      if (w.length > 1) {
        const rs = [], tw = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        while (tw.nextNode()) { const t = tw.currentNode.data.toLowerCase(); for (let p = t.indexOf(w); p >= 0; p = t.indexOf(w, p + w.length)) { const r = new Range(); r.setStart(tw.currentNode, p); r.setEnd(tw.currentNode, p + w.length); rs.push(r); } }
        CSS.highlights.set('guide', new Highlight(...rs));
      }
    }
  };
  q.oninput = toc; toc();
  $$('[data-anchor]', box).forEach(a => a.onclick = e => { e.preventDefault(); q.value = ''; toc(); go(document.getElementById(a.dataset.anchor)); });
  onLeave(() => globalThis.CSS?.highlights?.delete('guide'));
  if (section) go(secs.find(s => s.n === section)?.el); else window.scrollTo(0, 0);
}

// ---------- Учень: 📘 Довідка ----------
// Кнопки намальовано так само, як у системі, — щоб дитина впізнала їх на екрані
const B = (t, cls = '') => `<span class="btn ${cls}">${t}</span>`;
const STEPS = [
  ['🔢', 'Увійди', 'Натисни, скільки вас за комп\'ютером, і введи свій PIN з картки.', B('Увійти', 'primary')],
  ['🚀', 'Відкрий урок', 'На сторінці «Мій шлях» угорі є картка «🔴 Зараз урок».', B('До роботи →', 'primary')],
  ['📖', 'Прочитай', 'Відкрий конспект і матеріали: там пояснено тему уроку.', B('✅ Конспект прочитано', 'primary')],
  ['☑️', 'Виконуй кроки', 'Прочитай крок до кінця. Зроби. Постав ✓ — і з\'явиться наступний крок.', '<span class="g-chk">✓</span>'],
  ['💾', 'Збережи роботу', 'У програмі: Файл → Зберегти як → твоя папка InfoKlas. Так вчитель її отримає.', B('📂 Відкрити папку', 'primary')],
  ['🏁', 'Надішли вчителю', 'Оціни себе кружечками, відкрий свою роботу на екрані й надішли.', B('✅ Роботу виконано — надіслати вчителю', 'primary')],
];
const BUTTONS = [
  ['На уроці', [
    ['<span class="g-chk">✓</span>', 'Квадратик біля кроку. Постав ✓, коли крок <b>уже зроблено</b>. Помилка? Натисни ще раз, і позначка зникне.'],
    [B('❓ Пояснення'), 'Крок незрозумілий? Тут є підказки. Цифра на кнопці — скільки їх.'],
    [B('🙋 Запитати вчителя', 'primary'), 'Кнопка всередині «❓ Пояснення». Вчитель побачить твоє запитання й відповість на екрані.'],
    [B('★ ★ ★ ★ ★'), 'Оціни, чи допомогло пояснення.'],
    [B('🧠 Перевір себе'), 'Кілька запитань за конспектом. Помилятися тут можна.'],
    [B('📌 Поверх усіх вікон'), 'Крок стане маленьким віконцем, яке видно над Word, Scratch та іншими програмами.'],
    ['<span class="g-link">☐ усі кроки</span>', 'Показати всі кроки одразу, а не по одному.'],
    [B('🔗 Посилання'), 'Сайт, потрібний для роботи. Відкривай його саме звідси.'],
  ]],
  ['Маленьке віконце з кроком', [
    [B('✓ Виконано', 'primary'), 'Крок зроблено, покажи наступний.'],
    [B('❓'), 'Відкрити пояснення до цього кроку.'],
    [B('↶', 'ghost'), 'Повернутися на один крок назад.'],
    [B('⤢', 'ghost'), 'Знову відкрити велику сторінку уроку.'],
  ]],
  ['Програми й твоя папка', [
    [B('📝 Word', 'app-btn'), 'Розділ «🧰 Програми»: натисни, щоб запустити програму. Почекай кілька секунд, не натискай двічі.'],
    [B('Відкрити', 'primary'), 'Біля файлу для роботи: відкриває заготовку від учителя.'],
    [B('📂 Відкрити папку', 'primary'), 'Твоя папка для цього уроку. Зберігай роботу сюди.'],
    [B('📤 Надіслати нові файли з папки'), 'Показати вчителю збережене, не чекаючи кінця уроку.'],
    [B('📤 Надіслати вчителю'), 'Удома: вибери свій файл і надішли його.'],
  ]],
  ['Кінець роботи', [
    [B('🟢') + B('🟡') + B('🔴'), 'Оціни себе чесно: 🟢 можу, 🟡 маю сумніви, 🔴 ще не можу. Це не оцінка в журнал.'],
    [B('✅ Роботу виконано — надіслати вчителю', 'primary'), 'Здати роботу. Кнопка працює, коли біля всіх кроків стоїть ✓.'],
    [B('📸 Зробити знімок', 'primary'), 'Сфотографувати екран із твоєю роботою. Спершу відкрий роботу!'],
    [B('✅ Надіслати вчителю', 'primary'), 'Останній крок: робота піде вчителю.'],
    [B('Надіслати ще раз', 'ghost'), 'Є виправлення після здачі? Здай роботу знову.'],
  ]],
  ['Меню вгорі', [
    [B('🧭 Мій шлях', 'ghost'), 'Головна сторінка: урок, який іде зараз, і всі твої уроки.'],
    [B('🏠 Домашнє', 'ghost'), 'Домашні завдання. Тут їх і здають.'],
    [B('📝 Оцінки', 'ghost'), 'Твої оцінки й коментарі вчителя.'],
    [B('🧠 Тренування', 'ghost'), 'Короткі запитання, щоб пригадати пройдене.'],
    [B('📏 Критерії', 'ghost'), 'За що ставлять оцінку.'],
    [B('🔔', 'ghost'), 'Повідомлення для тебе. Цифра — скільки нових.'],
    [B('Вийти', 'ghost'), 'Завершити свою роботу за цим комп\'ютером. Натисни, якщо вгорі написано чуже ім\'я.'],
  ]],
  ['Вхід', [
    [B('👥 2'), 'Скільки вас за цим комп\'ютером. Після натискання з\'явиться стільки ж полів для PIN.'],
    [B('Увійти', 'primary'), 'Почати роботу. Першим вводить PIN той, хто сидить за клавіатурою.'],
    ['<span class="g-link">Увійти з логіном і паролем</span>', 'Не пам\'ятаєш PIN? Логін і пароль теж є на твоїй картці.'],
  ]],
];
const LOGIN_HELP = [
  ['Не пам\'ятаю PIN або пароль', 'Подивись на свою картку. Картки немає? Попроси у вчителя новий пароль. Не проси PIN у друзів.'],
  ['PIN не підходить', 'PIN — це 4 цифри. Перевір, що вводиш <b>свій</b> PIN. Після кількох помилок зачекай хвилину й спробуй знову.'],
  ['Немає полів для PIN, лише логін і пароль', 'Урок ще не почався. Зачекай або увійди з логіном і паролем із картки. Логін пишуть маленькими англійськими літерами.'],
  ['Комп\'ютер заблоковано 🔒', 'Так і має бути. Вчитель відкриє його, коли почнеться урок.'],
];
const HELP = [
  ['Я не розумію, що робити', `Прочитай крок ще раз, повільно. Потім натисни ${B('❓ Пояснення')} і ${B('🙋 Запитати вчителя', 'primary')}. Або підніми руку.`],
  ['Кнопка «Роботу виконано» не натискається', 'Не біля всіх кроків стоїть ✓. Повернися до кроків і дороби ті, що лишилися.'],
  ['✓ поставлено помилково', `Натисни на ✓ ще раз. Якщо крок уже сховався, відкрий рядок «✅ Виконано кроків». У маленькому віконці натисни ${B('↶', 'ghost')}.`],
  ['Пише «немає нових файлів»', `Робота збережена не там. У програмі вибери Файл → Зберегти як → Документи → InfoKlas → твоє ім'я → урок. Потім натисни ${B('✅ Роботу виконано — надіслати вчителю', 'primary')} ще раз.`],
  ['Велика сторінка зникла, лишилося маленьке віконце', `Натисни в ньому ${B('⤢', 'ghost')} — сторінка повернеться.`],
  ['На екрані «👀 Увага на вчителя!»', 'Вчитель пояснює. Руки від клавіатури, слухай. Потім усе повернеться на місце, твоя робота не зникне.'],
  ['Програма закрилася сама', 'Мабуть, вона заборонена на уроці (гра чи браузер). Потрібна для роботи? Скажи вчителю.'],
  ['З\'явилося «⚠️ Порушення»', 'Було відкрито заборонену програму, сайт або ШІ, коли він заборонений. Вчитель теж це бачить. Закрий зайве й повертайся до роботи. Сталося випадково? Підійди до вчителя й поясни: запис можна прибрати.'],
  ['Пише «Цей сайт заблоковано»', 'Цей сайт заборонений на уроці. Закрий вікно й повертайся до роботи.'],
  ['Вгорі чуже ім\'я', `Натисни ${B('Вийти', 'ghost')} і увійди під своїм. Інакше робота зарахується іншому учневі.`],
  ['Не вистачило часу', 'Нічого страшного. Відкрий урок удома через «🎯 Треба наздогнати» й продовж: поставлені ✓ збереглися. А файли з шкільного комп\'ютера вдома не з\'являться самі.'],
  ['Комп\'ютер завис', 'Не вимикай його самостійно. Підніми руку. Усі поставлені ✓ вже збережено.'],
];
const faq = l => l.map(([q, a], i) => `<details class="kg-q" ${i ? '' : 'open'}><summary>${q}</summary><p>${a}</p></details>`).join('');
const TABS = {
  lesson: ['🚀 Мій урок', () => `<ol class="kg-steps">${STEPS.map(([i, t, d, b]) => `<li><span class="kg-ic">${i}</span><div><b>${t}</b><p>${d}</p>${b}</div></li>`).join('')}</ol>
    <p class="kg-note">🙋 Щось не виходить? Це нормально. Натисни <b>❓ Пояснення</b> біля кроку або підніми руку.</p>`],
  buttons: ['🔘 Кнопки', () => BUTTONS.map(([t, l]) => `<h4>${t}</h4><div class="kg-btns">${l.map(([b, d]) => `<div><div class="kg-b">${b}</div><div>${d}</div></div>`).join('')}</div>`).join('')],
  marks: ['⭐ Позначки', () => `<h4>Біля уроків на «Моєму шляху»</h4><div class="kg-btns kg-marks">${Object.values(STATES).map(s => `<div><div class="kg-b"><span class="st ${s.cls}">${s.icon}</span></div><div>${esc(s.label)}</div></div>`).join('')}
      <div><div class="kg-b">📖</div><div>Конспект прочитано</div></div><div><div class="kg-b">3/5</div><div>Зроблено 3 кроки з 5</div></div></div>
    <h4>Коли працюєте разом</h4><div class="kg-btns kg-marks"><div><div class="kg-b">⌨️</div><div><b>Водій</b> сидить за клавіатурою і виконує кроки.</div></div>
      <div><div class="kg-b">🧭</div><div><b>Штурман</b> читає крок уголос, підказує і перевіряє.</div></div></div><p>Посеред уроку ви міняєтеся. Позначка ✓ зараховується всім, хто за комп'ютером.</p>
    <h4>Чи можна користуватися ШІ (ChatGPT та іншими)</h4><div class="kg-btns kg-marks"><div><div class="kg-b">🚫</div><div>Не можна. Працюй самостійно.</div></div><div><div class="kg-b">💡</div><div>Можна попросити пояснити, але не зробити замість тебе.</div></div><div><div class="kg-b">✅</div><div>Можна. Наприкінці напиши, для чого потрібен був ШІ.</div></div></div>`],
  trouble: ['🆘 Якщо щось не так', () => faq([...HELP, ...LOGIN_HELP])],
  full: ['📖 З малюнками', () => '<div class="prose kg-full"><p class="muted">Завантаження…</p></div>'],
};
export function studentGuide(tab = 'lesson') {
  const m = modal(`<h3>📘 Довідка</h3><div class="kg-tabs" role="tablist">${Object.entries(TABS).map(([k, [t]]) => `<button class="btn" role="tab" data-t="${k}">${t}</button>`).join('')}</div><div class="kg" id="kg"></div>`, { wide: true });
  const box = $('#kg', m.el);
  const show = async k => {
    $$('[data-t]', m.el).forEach(b => { b.classList.toggle('primary', b.dataset.t === k); b.setAttribute('aria-selected', b.dataset.t === k); });
    box.innerHTML = TABS[k][1](); m.el.parentElement.scrollTop = 0;
    if (k !== 'full') return;
    const f = $('.kg-full', box);
    try { f.innerHTML = await loadBook('student'); $('h1', f)?.remove(); } catch (e) { f.innerHTML = `<p class="warn-text">${esc(e.message)}</p>`; }
  };
  $$('[data-t]', m.el).forEach(b => b.onclick = () => show(b.dataset.t));
  show(TABS[tab] ? tab : 'lesson');
}
// До входу: лише про вхід
export function loginGuide() {
  modal(`<h3>📘 Як увійти</h3><div class="kg"><div class="kg-btns">${BUTTONS.at(-1)[1].map(([b, d]) => `<div><div class="kg-b">${b}</div><div>${d}</div></div>`).join('')}</div><h4>Якщо не виходить</h4>${faq(LOGIN_HELP)}</div>`);
}
// Запрошення для новачка на головній — поки не відкриє або не закриє
const seenKey = () => 'guideSeen:' + state.user.id;
export const guideInvite = () => localStorage.getItem(seenKey()) ? '' : `<div class="card kg-invite" id="kg-inv"><span class="kg-ic">👋</span><div><b>Уперше тут?</b><p>Подивись, як працювати на уроці й що означають кнопки. Це 2 хвилини.</p></div>
  <button class="btn primary" id="kg-go">📘 Показати</button><button class="btn ghost" id="kg-no">Я вже знаю</button></div>`;
export function bindInvite() {
  const done = () => { localStorage.setItem(seenKey(), '1'); $('#kg-inv')?.remove(); };
  $('#kg-go')?.addEventListener('click', () => { done(); studentGuide('lesson'); });
  $('#kg-no')?.addEventListener('click', done);
}
