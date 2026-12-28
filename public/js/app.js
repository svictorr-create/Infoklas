import { state, api, $, $$, esc, route, render, toast, beep, systemNotify, pcNumber, pcHostname, fmtDate, hasUnsaved } from './core.js';
import { registerStudent, onStudentSocket } from './student.js';
import { registerTeacher, onTeacherSocket } from './teacher.js';
import { studentGuide, loginGuide, guideLink } from './guide.js';

// ---------- Оболонка сторінки ----------
export function shell(html, active = '') {
  const u = state.user;
  const nav = u.role === 'teacher' ? [
    ['#/', '🏫 Класи'], ['#/courses', '📚 Програма'], ['#/journal', '📊 Журнал'], ['#/help', '🙋 Запитання'],
    ['#/submissions', '📨 Роботи'], ['#/homework', '🏠 ДЗ'], ['#/devices', '🔒 Комп\'ютери'], ['#/settings', '⚙️'],
  ] : [
    ['#/', '🧭 Мій шлях'], ['#/homework', '🏠 Домашнє'], ['#/grades', '📝 Оцінки'], ['#/training', '🧠 Тренування'], ['#/criteria', '📏 Критерії'],
  ];
  $('#app').innerHTML = `
    <header class="topbar">
      <div class="brand">💻 <span>Інфо<b>Клас</b></span></div>
      <nav>${nav.map(([h, t]) => `<a href="${h}" class="${active === h ? 'active' : ''}">${t}</a>`).join('')}</nav>
      <div class="me">
        ${state.pc ? `<span class="pc-badge" title="Номер і ім'я комп'ютера">ПК ${esc(state.pc)}${state.pcName ? ' · ' + esc(state.pcName) : ''}</span>` : ''}
        <button class="btn sm guide-btn ${u.role === 'teacher' ? 'compact' : ''} ${active === '#/guide' ? 'primary' : ''}" id="guide" title="Довідка: як користуватися системою">📘 <span>Довідка</span></button>
        <button class="bell" id="bell" title="Сповіщення">🔔<span id="bell-n"></span></button>
        <span class="who">${esc(u.name)}</span>
        <button class="btn ghost sm" id="logout">Вийти</button>
      </div>
    </header>
    <main id="main">${html}</main>`;
  $('#logout').onclick = logout;
  $('#bell').onclick = showNotifications;
  $('#guide').onclick = () => { if (u.role === 'teacher') location.hash = guideLink(); else studentGuide(location.hash.startsWith('#/lesson/') ? 'buttons' : 'lesson'); };
  refreshBell();
  return $('#main');
}

async function refreshBell() {
  try {
    const list = await api('/notifications');
    const n = list.filter(x => !x.read).length;
    const b = $('#bell-n'); if (b) b.textContent = n ? n : '';
  } catch {}
}
async function showNotifications() {
  const list = await api('/notifications');
  const { modal } = await import('./core.js');
  modal(`<h3>Сповіщення</h3>${list.length ? '<ul class="notif-list">' + list.map(n =>
    `<li class="${n.read ? '' : 'unread'}"><a href="${esc(n.link || '#')}">${esc(n.text)}</a><small>${fmtDate(n.created_at, true)}</small></li>`).join('') + '</ul>' : '<p class="muted">Поки порожньо</p>'}`);
  document.querySelectorAll('.notif-list a').forEach(a => a.addEventListener('click', () => document.querySelector('.modal-bg')?.remove()));
  await api('/notifications/read', { body: {} });
  refreshBell();
}
export { refreshBell };

async function logout() {
  await api('/logout', { body: {} });
  state.user = null; state.socket?.disconnect(); state.socket = null;
  state.kiosk?.loggedOut?.();
  location.hash = '#/login'; location.reload();
}

// ---------- Вхід ----------
// На класному ПК під час уроку — вхід за PIN-кодами: «скільки вас за комп'ютером» + PIN кожного учня.
// Так система знає, хто саме і скільки людей за ПК, і відмічає присутність. Інакше — логін і пароль.
async function loginPage(mode) {
  const pc = pcNumber();
  document.body.className = 'login-body';
  let info = { active: false };
  if (pc && mode !== 'password') { try { info = await api('/pin-login'); } catch {} }
  const pcHead = pc ? `<div class="pc-big">Комп'ютер №${esc(pc)}${pcHostname() ? `<small>${esc(pcHostname())}</small>` : ''}</div>` : '<div class="pc-home">🏠 Вхід з дому або з власного пристрою</div>';
  const head = `<div class="login-logo">💻</div><h1>Інфо<b>Клас</b></h1>`;
  if (pc && info.active && mode !== 'password') return pinLogin(pc, info, head + pcHead);
  $('#app').innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="lf">
        ${head}
        <p class="muted">Увійди, щоб продовжити навчання</p>
        ${pcHead}
        <label>Логін<input name="login" autocomplete="username" autocapitalize="off" required autofocus></label>
        <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn big primary">Увійти</button>
        ${pc && info.active === false && mode !== 'password' ? '<p class="hint">Вхід за PIN-кодами з\'явиться, коли вчитель почне урок.</p>' : ''}
        ${pc && mode === 'password' ? '<p><a href="#" id="topin">🔢 Увійти за PIN-кодами</a></p>' : ''}
        <p class="hint">Немає пароля чи не пам\'ятаєш його? Попроси у вчителя новий.</p>
        <p><a href="#" id="lhelp">📘 Як увійти?</a></p>
      </form>
    </div>`;
  $('#lhelp').onclick = e => { e.preventDefault(); loginGuide(); };
  $('#topin')?.addEventListener('click', e => { e.preventDefault(); loginPage(); });
  // Вчитель почав урок, поки на ПК екран входу, — переходимо на вхід за PIN-кодами (якщо учень ще нічого не ввів)
  if (pc && mode !== 'password') {
    const form = $('#lf');
    const t = setInterval(async () => {
      if (!document.body.contains(form)) return clearInterval(t);
      if ([...form.querySelectorAll('input')].some(x => x.value)) return;
      try { if ((await api('/pin-login')).active) { clearInterval(t); loginPage(); } } catch {}
    }, 15000);
  }
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api('/login', { body: { login: f.get('login'), password: f.get('password'), pc: pcNumber() || null, host: pcHostname() || null, client: state.kiosk ? 'kiosk' : 'web' } });
      document.body.className = '';
      await boot();
    } catch {}
  };
}

function pinLogin(pc, info, headHtml) {
  let n = +(sessionStorage.getItem('pinCount') || 0) || 0;
  $('#app').innerHTML = `
    <div class="login-wrap">
      <form class="login-card pin-card" id="pf" autocomplete="off">
        ${headHtml}
        <p class="muted">${esc(info.class_name)}${info.lesson_title ? ' · ' + esc(info.lesson_title) : ''}</p>
        <h3>Скільки вас за цим комп'ютером?</h3>
        <div class="pin-count">${[1, 2, 3, 4].slice(0, info.max || 4).map(k => `<button type="button" class="btn" data-n="${k}">${k === 1 ? '👤' : '👥'} ${k}</button>`).join('')}</div>
        <div id="pins"></div>
        <div id="perr" class="pin-err"></div>
        <button class="btn big primary" id="pgo" disabled>Увійти</button>
        <p class="hint">PIN — 4 цифри з твоєї картки. Кожен і кожна вводить <b>свій</b> PIN самостійно.</p>
        <p><a href="#" id="topw">Увійти з логіном і паролем</a></p>
        <p><a href="#" id="lhelp">📘 Як увійти?</a></p>
      </form>
    </div>`;
  const draw = () => {
    $$('[data-n]').forEach(b => b.classList.toggle('primary', +b.dataset.n === n));
    $('#pins').innerHTML = Array.from({ length: n }, (_, i) => `<label class="pin-row"><span>${n > 1 ? `Учень ${i + 1}${i === 0 ? ' <small>(за клавіатурою)</small>' : ''}` : 'Твій PIN'}</span>
      <input class="pin-in" type="password" inputmode="numeric" pattern="\\d{4}" maxlength="4" autocomplete="off" data-i="${i}" placeholder="••••"></label>`).join('');
    $('#pgo').disabled = !n;
    const ins = $$('.pin-in');
    ins.forEach((el, i) => el.oninput = () => {
      el.value = el.value.replace(/\D/g, '').slice(0, 4);
      $('#perr').textContent = '';
      if (el.value.length === 4) (ins[i + 1] || $('#pgo')).focus();
    });
    ins[0]?.focus();
  };
  $$('[data-n]').forEach(b => b.onclick = () => { n = +b.dataset.n; sessionStorage.setItem('pinCount', n); draw(); });
  $('#lhelp').onclick = e => { e.preventDefault(); loginGuide(); };
  $('#topw').onclick = e => { e.preventDefault(); loginPage('password'); };
  $('#pf').onsubmit = async e => {
    e.preventDefault();
    const pins = $$('.pin-in').map(x => x.value);
    const bad = pins.findIndex(p => !/^\d{4}$/.test(p));
    if (bad >= 0) { $('#perr').textContent = `${n > 1 ? 'Учень ' + (bad + 1) + ': ' : ''}PIN — це 4 цифри`; $$('.pin-in')[bad].focus(); return; }
    $('#pgo').disabled = true;
    try {
      const r = await fetch('/api/pin-login', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pc, pins, host: pcHostname() || null, client: state.kiosk ? 'kiosk' : 'web' }) }).then(x => x.json());
      if (r.error) { $('#perr').textContent = r.error; $$('.pin-in').forEach(x => { x.value = ''; }); $$('.pin-in')[0]?.focus(); return; }
      sessionStorage.removeItem('pinCount');
      document.body.className = '';
      toast('Вітаємо: ' + r.names.join(', ') + ` — ПК ${pc}`, 'ok', 5000);
      await boot();
    } catch { $('#perr').textContent = 'Немає зв\'язку з сервером. Спробуй ще раз.'; }
    finally { const b = $('#pgo'); if (b) b.disabled = false; }
  };
  draw();
}

// ---------- Сокет ----------
function connectSocket() {
  if (state.socket) return;
  const s = window.io({ transports: ['websocket', 'polling'] });
  state.socket = s;
  s.on('notify', n => {
    toast(n.text, 'info', 6000); beep(); refreshBell();
    if (window.InfoKlasApp) { try { InfoKlasApp.notify(n.text, n.link || ''); } catch {} } else systemNotify(n.text);
  });
  if (state.user.role === 'teacher') onTeacherSocket(s); else onStudentSocket(s);
}

if (window.InfoKlasApp) document.documentElement.classList.add('in-app');
async function boot() {
  try {
    const me = await api('/me');
    state.user = me.user; state.pc = me.pc; state.pcName = me.pcName || pcHostname() || null;
  } catch { state.user = null; }
  if (!state.user) { loginPage(); return; }
  state.kiosk?.loggedIn?.({ name: state.user.name, role: state.user.role });
  connectSocket();
  if (state.user.role === 'teacher') {
    registerTeacher(shell);
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  } else registerStudent(shell);
  route('/login', () => { location.hash = '#/'; });
  if (location.hash === '#/login') location.hash = '#/';
  render();
}

window.addEventListener('hashchange', e => {
  if (state.user && hasUnsaved() && !confirm('Є незбережені зміни. Вийти без збереження?')) { history.replaceState(null, '', e.oldURL); return; }
  if (state.user) render();
  else if (location.hash !== '#/login') loginPage();
});
boot();
