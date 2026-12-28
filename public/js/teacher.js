// Кабінет вчителя
import { state, api, put, del, $, $$, esc, md, route, render, toast, modal, fmtDate, STATES, onLeave, pcNumber, plainText, YT_RE, VIDEO_RE, setLeaveGuard, isoDate, alarm, initAlarm, violationSound, systemNotify } from './core.js';
import { richEditor } from './rte.js';
import { guidePage } from './guide.js';
import { softwareCard, deviceSoftwareDialog } from './software.js';
import { guardCard, addAppDialog, findAppDialog, processDialog } from './guard.js';
import { teacherRtcInit, startScreenShare, stopScreenShare, isSharing, viewerCount, renderMaterial, pdfPageImage, openNotesFile, notesIcon } from './demo.js';

let shellFn = null;
const bus = new EventTarget();
const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
function listen(type, fn) { bus.addEventListener(type, fn); return () => bus.removeEventListener(type, fn); }

export function registerTeacher(shell) {
  shellFn = shell;
  route('/', classesPage);
  route('/class/:id', classPage);
  route('/student/:id', studentProfile);
  route('/folder/:id', id => folderPage(id));
  route('/folder/:id/:lesson', (id, lesson) => folderPage(id, lesson));
  route('/courses', coursesPage);
  route('/course/:id', coursePage);
  route('/lesson-edit/:id', lessonEditor);
  route('/live/:id', livePage);
  route('/journal', () => journalPage());
  route('/journal/:id', journalPage);
  route('/help', helpPage);
  route('/submissions', submissionsPage);
  route('/homework', homeworkPage);
  route('/devices', devicesPage);
  route('/guide', () => guidePage(shell));
  route('/guide/:book', b => guidePage(shell, b));
  route('/guide/:book/:sec', (b, s) => guidePage(shell, b, s));
  route('/settings', settingsPage);
  route('/lesson/:id', id => { location.hash = '#/lesson-edit/' + id; });
}

// ---------- Порушення ----------
const violWho = v => v.names.join(', ') || 'учня не визначено';
const violWhat = v => `${v.icon} ${v.label}${v.detail ? ': ' + v.detail : ''}`;
const violTime = t => new Date(t.replace(' ', 'T') + 'Z').toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
const soundSwitch = () => `<label class="switch"><input type="checkbox" class="viol-snd" ${violationSound.on ? 'checked' : ''}> 🔊 Звук при порушенні (на цьому комп'ютері)</label>`;
const bindSound = root => $$('.viol-snd', root).forEach(x => x.onchange = () => { violationSound.on = x.checked; if (x.checked) alarm(); });
function saveCsv(name, rows) {
  const csv = '\ufeff' + rows.map(r => r.map(x => { const s = String(x ?? ''); return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; }).join(';')).join('\n');
  if (window.InfoKlasApp?.saveFile) { InfoKlasApp.saveFile(name, 'text/csv', btoa(String.fromCharCode(...new TextEncoder().encode(csv)))); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function onTeacherSocket(s) {
  initAlarm();
  s.on('violation', v => {
    const text = `⚠️ ПК ${v.pc} · ${violWho(v)}. ${violWhat(v)}`;
    alarm(); toast(text, 'err', 10000);
    if (window.InfoKlasApp) { try { InfoKlasApp.notify(text, '#/live/' + v.session_id); } catch {} } else systemNotify(text);
    emit('live', { ev: 'violation', d: v });
  });
  teacherRtcInit(s);
  ['help:new', 'finish', 'progress', 'presence', 'focus', 'login', 'live:changed', 'devices:changed', 'software:changed'].forEach(ev => s.on(ev, d => emit('live', { ev, d })));
  s.on('focus', d => { if (d.lost) emit('focusAlert', d); });
}

const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' МБ' : Math.max(1, Math.round((n || 0) / 1024)) + ' КБ';
const filesHtml = files => (files || []).length ? `<div class="files">${files.map(f => `<a class="file" href="/api/files/${f.id}">📎 ${esc(f.name)} <small>${fmtSize(f.size)}</small></a>`).join('')}</div>` : '';
// Текст кроку <-> { body, media[] }
const MEDIA_TOKEN = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
function splitMedia(text) {
  const media = [...String(text || '').matchAll(MEDIA_TOKEN)].map(m => ({ alt: m[1], url: m[2] }));
  const body = String(text || '').replace(MEDIA_TOKEN, '').replace(/\n{3,}/g, '\n\n').trim();
  return { body, media };
}
const joinMedia = s => [s.body.trim(), ...s.media.map(m => `![${m.alt || ''}](${m.url})`)].filter(Boolean).join('\n');
const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// =====================================================================
// Класи
// =====================================================================
async function classesPage() {
  const [classes, courses, help, subs] = await Promise.all([api('/classes'), api('/courses'), api('/help'), api('/submissions?unseen=1')]);
  const main = shellFn(`
    <div class="page-head"><h1>🏫 Мої класи</h1><button class="btn primary" id="addc">+ Клас</button></div>
    <div class="stats-row">
      <a class="stat" href="#/help"><b>${help.length}</b><span>🙋 запитань без відповіді</span></a>
      <a class="stat" href="#/submissions"><b>${subs.length}</b><span>📨 нових робіт</span></a>
    </div>
    <div class="cards">${classes.map(c => `
      <div class="card class-card">
        <div class="cc-head"><h2>${esc(c.name)}</h2>${c.active_session ? '<span class="live-dot">● ІДЕ УРОК</span>' : ''}</div>
        <p class="muted">${esc(c.course_title || 'Курс не призначено')} · ${c.students} учн.</p>
        <div class="row wrap">
          ${c.active_session ? `<a class="btn primary" href="#/live/${c.active_session}">▶ До уроку</a>` : `<button class="btn primary" data-start="${c.id}">▶ Почати урок</button>`}
          <a class="btn" href="#/class/${c.id}">👥 Учні</a>
          <a class="btn" href="#/journal/${c.id}">📊 Журнал</a>
          <button class="btn ghost" data-edit="${c.id}">✏️</button>
        </div>
      </div>`).join('')}</div>`, '#/');
  $('#addc').onclick = () => classForm(null, courses);
  $$('[data-edit]', main).forEach(b => b.onclick = () => classForm(classes.find(c => c.id === +b.dataset.edit), courses));
  $$('[data-start]', main).forEach(b => b.onclick = () => startLessonDialog(+b.dataset.start));
}

function classForm(c, courses) {
  const m = modal(`<h3>${c ? 'Редагувати клас' : 'Новий клас'}</h3>
    <label>Назва<input id="cn" value="${esc(c?.name || '')}" placeholder="напр. 7-Б"></label>
    <label>Курс (програма)<select id="cc"><option value="">—</option>${courses.map(x => `<option value="${x.id}" ${c?.course_id === x.id ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label>
    <div class="row"><button class="btn primary" id="sv">Зберегти</button>${c ? '<button class="btn danger" id="dl">Видалити клас</button>' : ''}</div>`);
  $('#sv', m.el).onclick = async () => {
    const body = { name: $('#cn', m.el).value.trim(), course_id: +$('#cc', m.el).value || null };
    if (!body.name) return toast('Вкажіть назву', 'err');
    if (c) await put('/classes/' + c.id, body); else await api('/classes', { body });
    m.close(); render();
  };
  if (c) $('#dl', m.el).onclick = async () => { if (confirm(`Видалити клас ${c.name} разом з учнями та їхнім прогресом?`)) { await del('/classes/' + c.id); m.close(); render(); } };
}

async function startLessonDialog(classId) {
  const classes = await api('/classes');
  const cls = classes.find(c => c.id === classId);
  if (!cls.course_id) return toast('Спершу призначте класу курс', 'err');
  const [course, sessions] = await Promise.all([api('/courses/' + cls.course_id), api('/sessions?class_id=' + classId)]);
  const lastPcs = (await api('/settings')).computers;
  const held = new Set(sessions.filter(s => s.status === 'done').map(s => s.lesson_id));
  const firstNew = course.units.flatMap(u => u.lessons).find(l => !held.has(l.id));
  const m = modal(`<h3>▶ Почати урок — ${esc(cls.name)}</h3>
    <label>Урок<select id="ls">${course.units.map(u => `<optgroup label="${esc(u.title)}">${u.lessons.map(l => `<option value="${l.id}" ${firstNew?.id === l.id ? 'selected' : ''}>${held.has(l.id) ? '✓ ' : ''}${esc(l.title)}</option>`).join('')}</optgroup>`).join('')}</select></label>
    <p class="hint">✓ — уже проводився з цим класом.</p>
    <label>💻 Скільки комп'ютерів для учнів працює сьогодні?
      <input type="number" id="pcs" min="1" max="60" required placeholder="напр. 10" style="font-size:1.3em;font-weight:700;max-width:160px"></label>
    <p class="hint">Минулого разу: <b>${lastPcs}</b>. Від цього залежить розсадка.</p>
    <div class="row"><button class="btn primary big" id="go">▶ Почати</button><button class="btn ghost" id="miss">🚨 Записати урок, що не відбувся</button></div>`);
  $('#pcs', m.el).focus();
  $('#go', m.el).onclick = async () => {
    const pcs = parseInt($('#pcs', m.el).value, 10);
    if (!(pcs >= 1 && pcs <= 60)) { toast("Вкажіть кількість комп'ютерів", 'err'); $('#pcs', m.el).focus(); return; }
    const r = await api('/sessions', { body: { class_id: classId, lesson_id: +$('#ls', m.el).value, computers: pcs } });
    m.close(); location.hash = '#/live/' + r.id;
  };
  $('#miss', m.el).onclick = async () => {
    const reason = prompt('Причина (напр. «Повітряна тривога»)', 'Повітряна тривога'); if (reason === null) return;
    const date = prompt('Дата (РРРР-ММ-ДД)', isoDate()); if (!date) return;
    await api('/sessions/missed', { body: { class_id: classId, lesson_id: +$('#ls', m.el).value, date, reason } });
    toast('Записано. Учні побачать урок у списку «Треба наздогнати».'); m.close();
  };
}

// =====================================================================
// Учні класу: паролі, вхід, історія уроків
// =====================================================================
// Програма учня (загальна класу чи індивідуальна) і форма навчання
const FORMS = { class: 'класна', individual: 'індивідуальна', family: 'сімейна (домашня)', external: 'екстернат' };
function programFields(s, courses, cls) {
  const own = s.course_id && s.course_id !== cls?.course_id ? s.course_id : '';
  return `<label>📚 Програма<select id="pcourse"><option value="">Програма класу${cls?.course_id ? ' — ' + esc(courses.find(c => c.id === cls.course_id)?.title || '') : ''}</option>
      ${courses.filter(c => c.id !== cls?.course_id).map(c => `<option value="${c.id}" ${c.id === own ? 'selected' : ''}>👤 ${esc(c.title)}</option>`).join('')}</select></label>
    <label>Форма навчання<select id="pform">${Object.entries(FORMS).map(([k, v]) => `<option value="${k}" ${(s.study_form || 'class') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <p class="hint">Індивідуальна програма — менше тем, простіші завдання. Створіть її на сторінці «📚 Програма» кнопкою «📋 Копія для індивідуальної програми». Учень бачить лише свою програму й проходить її самостійно вдома (на уроках у класі він також бачить урок класу).</p>`;
}
const programValues = el => ({ course_id: $('#pcourse', el).value ? +$('#pcourse', el).value : null, study_form: $('#pform', el).value });

async function classPage(id) {
  const [classes, students, sessions, courses] = await Promise.all([api('/classes'), api(`/classes/${id}/students`), api('/sessions?class_id=' + id), api('/courses')]);
  const cls = classes.find(c => c.id === +id);
  const progOf = s => {
    const own = s.course_id && s.course_id !== cls.course_id ? courses.find(c => c.id === s.course_id) : null;
    const form = s.study_form && s.study_form !== 'class' ? FORMS[s.study_form] : '';
    return own || form ? `<span class="prog-ind" title="Індивідуальна програма">${own ? '👤 ' + esc(own.title) : '<span class="muted">програма класу</span>'}${form ? ` <small>· ${esc(form)}</small>` : ''}</span>` : '<span class="muted">програма класу</span>';
  };
  const main = shellFn(`
    <div class="crumbs"><a href="#/">Класи</a> › ${esc(cls.name)}</div>
    <div class="page-head"><h1>👥 ${esc(cls.name)}: учні</h1>
      <div class="row"><button class="btn" id="print">🖨 Картки з паролями і PIN</button><button class="btn primary" id="add">+ Додати учнів</button></div></div>
    <table class="tbl"><thead><tr><th>Учень</th><th>Логін</th><th>Пароль</th><th title="Для входу в класі: «скільки вас за ПК» + PIN кожного">PIN</th><th>Програма / форма навчання</th><th>Останній вхід</th><th></th></tr></thead><tbody>
    ${students.map(s => `<tr class="${s.active ? '' : 'dim'}">
      <td>${s.online ? '<span class="dot on" title="онлайн"></span>' : '<span class="dot"></span>'} <a href="#/student/${s.id}">${esc(s.name)}</a></td>
      <td><code>${esc(s.login)}</code></td><td><code class="pw">${esc(s.pw_plain || '••••')}</code></td><td><code class="pw pin">${esc(s.pin || '—')}</code> <button class="btn sm ghost" data-pin="${s.id}" title="Новий PIN">🔄</button></td>
      <td>${progOf(s)}</td>
      <td>${s.last_login ? fmtDate(s.last_login, true) : '<span class="muted">ніколи</span>'}</td>
      <td class="row-actions"><button class="btn sm" data-reset="${s.id}" title="Згенерувати новий пароль">🔑 Новий пароль</button>
        <button class="btn sm ghost" data-ed="${s.id}">✏️</button></td></tr>`).join('')}
    </tbody></table>
    <h2 class="section-title">📅 Проведені уроки</h2>
    <table class="tbl"><thead><tr><th>Дата</th><th>Урок</th><th>Статус</th><th>Присутні</th><th></th></tr></thead><tbody>
    ${sessions.map(s => `<tr><td>${fmtDate(s.date)}</td><td>${esc(s.lesson_title || '')}</td>
      <td>${s.status === 'active' ? '<span class="live-dot">● іде</span>' : s.status === 'cancelled' ? `🚨 ${esc(s.cancel_reason || 'не відбувся')}` : '✓ проведено'}</td>
      <td>${s.present}</td><td><a href="#/live/${s.id}">відкрити</a> <button class="btn sm ghost" data-delsess="${s.id}">🗑</button></td></tr>`).join('') || '<tr><td colspan=5 class="muted">Ще не було</td></tr>'}
    </tbody></table>
    <div id="print-area" class="print-only">${students.map(s => `<div class="pcard"><b>${esc(s.name)}</b><div>${esc(location.host)}</div><div>Логін: <code>${esc(s.login)}</code></div><div>Пароль: <code>${esc(s.pw_plain || '')}</code></div><div class="pcard-pin">PIN у класі: <code>${esc(s.pin || '')}</code></div></div>`).join('')}</div>
  `, '#/');
  $('#print').onclick = () => window.print();
  $('#add').onclick = () => {
    const m = modal(`<h3>Додати учнів у ${esc(cls.name)}</h3>
      <p class="muted">Вставте список <b>скопійований зі сторінки класу в НЗ або з Excel</b> — номери, дати й інші стовпці приберуться самі. Або завантажте файл.</p>
      <textarea id="names" rows="8" placeholder="1&#9;Петренко Олена Василівна\n2&#9;Сидоренко Іван\n…"></textarea>
      <div class="row wrap"><label class="btn">📄 Файл з НЗ / Excel (.xlsx, .xls, .csv)<input type="file" id="nfile" accept=".xlsx,.xls,.csv,.txt" hidden></label>
        <label class="switch"><input type="checkbox" id="npat"> залишати по батькові</label>
        <button class="btn primary" id="nparse">🔍 Розпізнати</button></div>
      <div id="npreview"></div>`);
    const show = r => {
      $('#npreview', m.el).innerHTML = `<div class="import-prev">
        <p><b>Знайдено нових учнів: ${r.names.length}</b>${r.column ? ` <small class="muted">(стовпець ${esc(String(r.column))}${r.sheet ? ', аркуш «' + esc(r.sheet) + '»' : ''})</small>` : ''}</p>
        ${r.skipped.length ? `<p class="muted small">Уже є в класі — пропущено: ${r.skipped.map(esc).join(', ')}</p>` : ''}
        ${r.names.length ? `<p class="hint">Перевірте список — його можна виправити перед створенням:</p>
          <textarea id="nfinal" rows="${Math.min(14, r.names.length + 1)}">${esc(r.names.join('\n'))}</textarea>
          <button class="btn primary big" id="ok">✅ Створити облікові записи</button>`
        : '<p class="warn-text">Не знайдено жодного «Прізвище Ім\'я». Перевірте, що скопіювали стовпець з іменами.</p>'}</div>`;
      $('#ok', m.el)?.addEventListener('click', create);
    };
    const parse = async (file) => {
      const fd = new FormData(); fd.append('keep_patronymic', $('#npat', m.el).checked ? '1' : '0');
      if (file) fd.append('file', file); else fd.append('text', $('#names', m.el).value);
      show(await api(`/classes/${id}/students/parse`, { body: fd }));
    };
    $('#nparse', m.el).onclick = () => parse();
    $('#nfile', m.el).onchange = e => e.target.files[0] && parse(e.target.files[0]);
    $('#names', m.el).addEventListener('paste', () => setTimeout(() => parse(), 50));
    const create = async () => {
      const r = await api(`/classes/${id}/students`, { body: { names: $('#nfinal', m.el).value } });
      m.close();
      modal(`<h3>Створено ${r.length} облікових записів</h3><table class="tbl"><tr><th>Учень</th><th>Логін</th><th>Пароль</th><th>PIN</th></tr>${r.map(x => `<tr><td>${esc(x.name)}</td><td><code>${esc(x.login)}</code></td><td><code>${esc(x.password)}</code></td><td><code>${esc(x.pin)}</code></td></tr>`).join('')}</table>
        <p class="hint">Роздрукуйте картки кнопкою «🖨 Картки з паролями».</p>`, { onClose: render });
    };
  };
  $$('[data-reset]', main).forEach(b => b.onclick = async () => {
    if (!confirm('Згенерувати новий пароль? Старий перестане діяти.')) return;
    const r = await api(`/students/${b.dataset.reset}/reset`, { body: {} });
    modal(`<h3>Новий пароль</h3><div class="pw-big">${esc(r.password)}</div>`, { onClose: render });
  });
  $$('[data-pin]', main).forEach(b => b.onclick = async () => {
    if (!confirm('Згенерувати новий PIN? Старий перестане діяти.')) return;
    const r = await api(`/students/${b.dataset.pin}/pin`, { body: {} });
    modal(`<h3>Новий PIN</h3><div class="pw-big">${esc(r.pin)}</div>`, { onClose: render });
  });
  $$('[data-ed]', main).forEach(b => b.onclick = () => {
    const s = students.find(x => x.id === +b.dataset.ed);
    const m = modal(`<h3>Учень</h3><label>Ім'я<input id="n" value="${esc(s.name)}"></label><label>Логін<input id="l" value="${esc(s.login)}"></label>
      <label>Клас<select id="c">${classes.map(c => `<option value="${c.id}" ${c.id === +id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      ${programFields(s, courses, cls)}
      <label class="switch"><input type="checkbox" id="a" ${s.active ? 'checked' : ''}> активний</label>
      <div class="row"><button class="btn primary" id="sv">Зберегти</button><button class="btn danger" id="dl">Видалити</button></div>`);
    $('#sv', m.el).onclick = async () => { await put('/students/' + s.id, { name: $('#n', m.el).value, login: $('#l', m.el).value, class_id: +$('#c', m.el).value, active: $('#a', m.el).checked ? 1 : 0, ...programValues(m.el) }); m.close(); render(); };
    $('#dl', m.el).onclick = async () => { if (confirm('Видалити учня і весь його прогрес?')) { await del('/students/' + s.id); m.close(); render(); } };
  });
  $$('[data-delsess]', main).forEach(b => b.onclick = async () => { if (confirm('Видалити запис про урок (відвідування, розсадку)? Прогрес учнів залишиться.')) { await del('/sessions/' + b.dataset.delsess); render(); } });
}

async function studentProfile(id) {
  const d = await api(`/students/${id}/profile`);
  const counts = {};
  d.lessons.forEach(l => { counts[l.status?.state || 'none'] = (counts[l.status?.state || 'none'] || 0) + 1; });
  const main = shellFn(`
    <div class="crumbs"><a href="#/class/${d.cls?.id}">${esc(d.cls?.name || '')}</a> › ${esc(d.student.name)}</div>
    <h1>${esc(d.student.name)}</h1>
    <p>Логін <code>${esc(d.student.login)}</code> · пароль <code>${esc(d.student.pw_plain || '')}</code> · PIN <code>${esc(d.student.pin || '')}</code> · <a class="btn sm" href="#/folder/${d.student.id}">📂 Папка учня</a></p>
    <p class="prog-line">📚 Програма: <b>${esc(d.student.course_title || '—')}</b>${d.student.course_id && d.student.course_id !== d.cls?.course_id ? ' <span class="prog-ind">👤 індивідуальна</span>' : ' <span class="muted">(програма класу)</span>'}
      · форма навчання: <b>${esc(d.forms[d.student.study_form || 'class'])}</b> <button class="btn sm" id="prog">✏️ Змінити</button></p>
    <div class="legend">${Object.entries(counts).map(([k, n]) => `<span><span class="st ${STATES[k].cls}">${STATES[k].icon}</span> ${STATES[k].label}: <b>${n}</b></span>`).join('')}</div>
    <div class="grid2">
      <section class="card"><h3>Уроки</h3><table class="tbl compact">${d.lessons.map(l => `<tr><td><span class="st ${STATES[l.status?.state || 'none'].cls}">${STATES[l.status?.state || 'none'].icon}</span></td>
        <td><a href="#" data-cell="${l.id}">${esc(l.title)}</a></td><td class="muted">${l.notes_read ? `<span title="Конспект прочитано ${fmtDate(l.notes_read, true)}">📖</span> ` : ''}${l.status?.total ? `самостійно ${l.status.self}, у групі ${l.status.group} / ${l.status.total}` : ''}${l.status?.home ? ' · 🏠' : ''}${d.notes.some(n => n.lesson_id === l.id) ? ' · 📝' : ''}</td></tr>`).join('')}</table></section>
      ${d.violations.length ? `<section class="card"><h3>⚠️ Порушення на уроках (${d.violations.length})</h3><div class="viol-list">${d.violations.map(v => `<div class="viol-row"><div><a href="#/live/${v.session_id}">${fmtDate(v.date)} · ${esc(v.lesson_title || 'урок')}</a> · ПК ${v.pc ?? '—'}<div class="small">${esc(violWhat(v))}${v.count > 1 ? ` ×${v.count}` : ''}</div></div></div>`).join('')}</div></section>` : ''}
      <section class="card"><h3>📝 Нотатки вчителя</h3>${d.notes.map(n => `<div class="note-item"><a href="#" data-cell="${n.lesson_id}"><b>${esc(n.lesson_title || 'Урок')}</b></a> <small class="muted">${fmtDate(n.updated_at, true)}</small><div class="note-text">${esc(n.text)}</div></div>`).join('') || '<p class="muted">Поки немає. Нотатку можна записати на уроці (клік по учню) або в журналі (клік по клітинці).</p>'}</section>
      <section class="card"><h3>Оцінки</h3>${d.grades.map(g => `<div class="grade-row"><span class="grade">${esc(g.value)}</span> ${esc(g.kind)} ${g.lesson_title ? '— ' + esc(g.lesson_title) : ''} <small class="muted">${fmtDate(g.created_at)} ${esc(g.comment)}</small></div>`).join('') || '<p class="muted">немає</p>'}</section>
      <section class="card"><h3>Відвідування</h3><table class="tbl compact">${d.attendance.map(a => `<tr><td>${fmtDate(a.date)}</td><td>${esc(a.title || '')}</td><td>${{ present: '✅ на уроці', late: '⏰ запізнення', absent: '❌ відсутність' }[a.status]}</td></tr>`).join('') || '<tr><td class="muted">немає записів</td></tr>'}</table></section>
      <section class="card"><h3>Місця за ПК і сусіди</h3><table class="tbl compact">${d.seats.map(s => `<tr><td>${fmtDate(s.date)}</td><td>ПК ${s.computer_no}</td><td>${s.was_driver ? '⌨️ за клавіатурою' : '🧭 штурман'}</td><td class="muted">${esc(s.mates || 'сам')}</td></tr>`).join('') || '<tr><td class="muted">немає</td></tr>'}</table></section>
      <section class="card"><h3>Входи в систему</h3><table class="tbl compact">${d.logins.map(l => `<tr><td>${fmtDate(l.at, true)}</td><td>${l.place === 'home' ? '🏠 вдома' : '🏫 ПК ' + l.computer_no + (l.host ? ' · ' + esc(l.host) : '')}</td><td class="muted">${esc(l.client)} ${esc(l.ip || '')}</td></tr>`).join('')}</table></section>
    </div>`, '#/');
  $('#prog').onclick = () => {
    const m = modal(`<h3>📚 Програма і форма навчання: ${esc(d.student.name)}</h3>${programFields(d.student, d.courses, d.cls)}
      <div class="row"><button class="btn primary" id="psv">Зберегти</button></div>`);
    $('#psv', m.el).onclick = async () => { await put('/students/' + d.student.id, programValues(m.el)); m.close(); toast('Збережено. Учень бачить нову програму після оновлення сторінки.', 'ok', 5000); render(); };
  };
  $$('[data-cell]', main).forEach(a => a.onclick = e => { e.preventDefault(); const l = d.lessons.find(x => x.id === +a.dataset.cell); cellDialog({ id: d.student.id, name: d.student.name }, l, l.status, d.grades.filter(g => g.lesson_id === l.id), render, d.cls?.id, d.notes.find(n => n.lesson_id === l.id), render); });
}

// =====================================================================
// Папка учня: документи з його комп'ютера (кіоск синхронізує щохвилини)
// =====================================================================
const PREVIEW = /\.(docx|pdf|png|jpe?g|gif|webp|bmp|svg|txt|csv|md|py|js|html?|css|json|xml|pas|cpp|c|h|java|cs|php|sql)$/i;
const fileIcon = n => /\.docx?$/i.test(n) ? '📝' : /\.(xlsx?|csv|ods)$/i.test(n) ? '📊' : /\.(pptx?|odp)$/i.test(n) ? '📽' : /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(n) ? '🖼' : /\.pdf$/i.test(n) ? '📕' : /\.(sb3|py|js|html?|pas|cpp|java)$/i.test(n) ? '💻' : '📄';
async function folderPage(id, lessonId) {
  const d = await api(`/students/${id}/folder`);
  let lessons = d.lessons;
  if (lessonId) lessons = [...lessons.filter(l => l.lesson_id === +lessonId), ...lessons.filter(l => l.lesson_id !== +lessonId)];
  const main = shellFn(`
    <div class="crumbs"><a href="#/journal/${d.cls?.id}">Журнал ${esc(d.cls?.name || '')}</a> › <a href="#/student/${d.student.id}">${esc(d.student.name)}</a></div>
    <div class="page-head"><h1>📂 Папка учня: ${esc(d.student.name)}</h1>
      ${lessons.length ? `<a class="btn" href="/api/students/${d.student.id}/folder.zip">⬇ Уся папка (ZIP)</a>` : ''}</div>
    <p class="folder-path">📁 Документи › InfoKlas › ${esc(d.student.name)}</p>
    <p class="hint">Копія папки з комп'ютера учня: кіоск надсилає нові та змінені файли щохвилини під час уроку і коли учень натискає «Роботу виконано».
      ${d.last_sync ? `Останнє оновлення: <b>${fmtDate(d.last_sync, true)}</b>.` : ''} Учні вдома надсилають файли через сайт.</p>
    ${lessons.length ? lessons.map(L => `
      <section class="card folder-lesson ${L.lesson_id === +lessonId ? 'hl' : ''}">
        <div class="page-head"><h3>📁 ${esc(L.title)}</h3><a class="btn sm ghost" href="/api/students/${d.student.id}/folder.zip?lesson_id=${L.lesson_id}">⬇ ZIP</a></div>
        <table class="tbl compact"><tbody>${L.files.map(f => `<tr class="${f.old ? 'dim-row' : ''}">
          <td>${fileIcon(f.name)} <b>${esc(f.name)}</b>${f.old ? ' <small class="muted">(попередня версія)</small>' : ''}${f.author !== d.student.name ? ` <small class="muted">· від ${esc(f.author)} (група)</small>` : ''}</td>
          <td class="muted">${fmtSize(f.size)}</td><td class="muted">${fmtDate(f.created_at, true)}</td>
          <td>${f.submission_id ? '<span class="ok-text">✅ здано</span>' : '<span class="muted">✏️ чернетка</span>'}</td>
          <td class="row-actions">${PREVIEW.test(f.name) ? `<button class="btn sm" data-prev="${f.id}" data-name="${esc(f.name)}">👁 Переглянути</button>` : ''}
            <a class="btn sm ghost" href="/api/files/${f.id}">⬇</a></td></tr>`).join('')}</tbody></table>
      </section>`).join('') : '<div class="card"><p class="muted">Поки що порожньо. Файли з\'являться, коли учень збереже роботу в папку InfoKlas на комп\'ютері в класі (або надішле її з дому).</p></div>'}`, '#/journal');
  $$('[data-prev]', main).forEach(b => b.onclick = () => {
    modal(`<h3>${fileIcon(b.dataset.name)} ${esc(b.dataset.name)}</h3>
      <iframe class="preview-frame" src="/api/files/${b.dataset.prev}/preview" sandbox="allow-same-origin"></iframe>
      <p><a class="btn" href="/api/files/${b.dataset.prev}">⬇ Завантажити й відкрити в програмі</a></p>`, { wide: true });
  });
  if (lessonId) main.querySelector('.folder-lesson.hl')?.scrollIntoView({ block: 'start' });
}

// =====================================================================
// Програма: курси, розділи, уроки
// =====================================================================
async function coursesPage() {
  const courses = await api('/courses');
  const main = shellFn(`<div class="page-head"><h1>📚 Навчальні програми</h1><button class="btn primary" id="add">+ Курс</button></div>
    <p class="hint"><b>Загальна програма</b> призначається класу. Для учнів на <b>індивідуальній чи сімейній формі</b> (або кому потрібно легше) створіть <b>індивідуальну</b>: відкрийте загальну програму → «📋 Копія для індивідуальної програми», приберіть зайві теми, спростіть кроки — і призначте її учню (сторінка класу → ✏️ або профіль учня).</p>
    <div class="cards">${courses.map(c => `<a class="card class-card course-card" href="#/course/${c.id}"><h2>${esc(c.title)}</h2>
      <p class="muted small">${c.lessons} урок.${c.classes ? ` · 🏫 ${esc(c.classes)}` : ''}</p>
      ${c.individual ? `<p class="small"><span class="prog-ind">👤 індивідуальна</span> ${esc(c.individual_names || '')}${c.individual > 6 ? '…' : ''}</p>` : ''}</a>`).join('')}</div>`, '#/courses');
  $('#add', main).onclick = async () => { const t = prompt('Назва курсу (напр. «Інформатика. 7 клас»)'); if (t) { const r = await api('/courses', { body: { title: t } }); location.hash = '#/course/' + r.id; } };
}

async function coursePage(id) {
  const c = await api('/courses/' + id);
  const main = shellFn(`
    <div class="crumbs"><a href="#/courses">Програми</a> › ${esc(c.title)}</div>
    <section class="card">
      <label>Назва курсу<input id="ct" value="${esc(c.title)}"></label>
      <label>Опис (для учнів)<textarea id="cd" rows="2">${esc(c.description)}</textarea></label>
      <label>Критерії оцінювання (бачать учні)<textarea id="ccr" rows="8">${esc(c.criteria)}</textarea></label>
      <div class="row"><button class="btn primary" id="svc">Зберегти</button><button class="btn" id="cpc" title="Копія з усіма темами, уроками, кроками, конспектами й файлами — основа для індивідуальної програми">📋 Копія для індивідуальної програми</button><button class="btn danger ghost" id="dlc">Видалити курс</button></div>
    </section>
    <div class="page-head"><h2>Розділи та уроки</h2><button class="btn primary" id="addu">+ Розділ (тема)</button></div>
    ${c.units.map((u, i) => `<section class="card unit-edit" data-u="${u.id}">
      <div class="row"><span class="unit-n">${i + 1}</span><input class="ut" value="${esc(u.title)}" placeholder="Назва теми">
        <button class="btn sm ghost" data-up="${u.id}" title="Вище">↑</button><button class="btn sm ghost" data-delu="${u.id}">🗑</button></div>
      <label>Що вчимо (мета теми)<textarea class="ug" rows="2">${esc(u.goal)}</textarea></label>
      <label>Навіщо це учням (зв'язок з життям)<textarea class="uw" rows="2">${esc(u.why)}</textarea></label>
      <button class="btn sm" data-svu="${u.id}">Зберегти тему</button>
      <ol class="lesson-list">${u.lessons.map(l => `<li><a href="#/lesson-edit/${l.id}">${esc(l.title)}</a> <small class="muted">${l.steps} крок.</small></li>`).join('')}</ol>
      <button class="btn sm primary" data-addl="${u.id}">+ Урок</button>
    </section>`).join('')}`, '#/courses');
  richEditor($('#ccr', main), { full: true });
  $('#svc', main).onclick = async () => { await put('/courses/' + id, { title: $('#ct').value, description: $('#cd').value, criteria: $('#ccr').value }); toast('Збережено'); };
  $('#cpc', main).onclick = async () => {
    const t = prompt('Назва нової програми (напр. «Інформатика 6 — індивідуальна, Петренко»)', c.title + ' (індивідуальна)'); if (!t) return;
    const r = await api(`/courses/${id}/copy`, { body: { title: t } });
    toast('Програму скопійовано. Приберіть зайві теми й спростіть завдання, потім призначте її учню.', 'ok', 8000);
    location.hash = '#/course/' + r.id;
  };
  $('#dlc', main).onclick = async () => { if (confirm('Видалити курс з усіма уроками?')) { await del('/courses/' + id); location.hash = '#/courses'; } };
  $('#addu', main).onclick = async () => { const t = prompt('Назва теми'); if (t) { await api('/units', { body: { course_id: +id, title: t } }); render(); } };
  $$('[data-svu]', main).forEach(b => b.onclick = async () => {
    const s = b.closest('[data-u]');
    await put('/units/' + b.dataset.svu, { title: $('.ut', s).value, goal: $('.ug', s).value, why: $('.uw', s).value }); toast('Тему збережено');
  });
  $$('[data-delu]', main).forEach(b => b.onclick = async () => { if (confirm('Видалити тему з уроками?')) { await del('/units/' + b.dataset.delu); render(); } });
  $$('[data-up]', main).forEach(b => b.onclick = async () => {
    const idx = c.units.findIndex(u => u.id === +b.dataset.up); if (idx < 1) return;
    await put('/units/' + c.units[idx].id, { position: idx }); await put('/units/' + c.units[idx - 1].id, { position: idx + 1 });
    c.units.forEach(async (u, i) => { if (i !== idx && i !== idx - 1) await put('/units/' + u.id, { position: i + 1 }); });
    setTimeout(render, 200);
  });
  $$('[data-addl]', main).forEach(b => b.onclick = async () => { const r = await api('/lessons', { body: { unit_id: +b.dataset.addl, title: 'Новий урок' } }); location.hash = '#/lesson-edit/' + r.id; });
}

async function lessonEditor(id) {
  const l = await api('/lessons/' + id);
  let steps = l.steps.map(s => ({ id: s.id, ...splitMedia(s.text) }));
  const main = shellFn(`
    <div class="crumbs"><a href="#/course/${l.course_id}">${esc(l.unit_title)}</a> › редагування уроку</div>
    <div class="page-head"><h1>✏️ Урок</h1><div class="row"><button class="btn danger ghost" id="dl">Видалити урок</button><button class="btn primary big" id="save">💾 Зберегти</button></div></div>
    <section class="card">
      <label>Назва уроку<input id="t" value="${esc(l.title)}"></label>
      <div class="grid2">
        <label>🎯 Сьогодні я навчуся… (мета для учня)<textarea id="ob" rows="2">${esc(l.objectives)}</textarea></label>
        <label>💡 Навіщо це мені (зв'язок з життям)<textarea id="wh" rows="2">${esc(l.why)}</textarea></label>
      </div>
      <label>✅ Критерії успіху — кожен з нового рядка «Я можу…» (учні оцінюють себе за ними)<textarea id="sc" rows="3">${esc(l.success_criteria)}</textarea></label>
    </section>
    <section class="card notes-ed">
      <h3>📖 Конспект уроку</h3>
      <p class="hint">Для самостійного навчання: учні, які пропустили урок, працюють удома, навчаються на індивідуальній чи сімейній формі. Конспект — це <b>файли</b> (Word, PDF, презентація) і/або <b>текст</b> нижче. Учні відкривають його прямо в браузері, позначають «прочитано» і перевіряють себе питаннями уроку (розділ «🧠 Питання» нижче).</p>
      <div class="mat-ed">${l.materials.filter(m => m.kind === 'notes').map(m => `<div class="mat-row"><span>${notesIcon(m)} <a href="#" data-nview="${m.id}">${esc(m.title)}</a>${/\.(pptx?|ppsx?|odp)$/i.test(m.filename || '') && !m.view_url ? ' <small class="muted">(учні бачать текст і картинки слайдів)</small>' : ''}</span><button class="btn sm ghost" data-delm="${m.id}">🗑</button></div>`).join('')}</div>
      <form id="nff" class="row wrap"><label class="btn">📎 Додати файл конспекту: Word, PDF, презентація<input type="file" name="file" accept=".docx,.doc,.odt,.rtf,.pdf,.pptx,.ppt,.ppsx,.odp,.txt,.md" hidden id="nffile"></label>
        <span class="hint">Можна кілька файлів, напр. презентація з уроку + опорний конспект у Word.</span></form>
      <div class="row wrap notes-tools"><b>Текст конспекту</b>
        <button class="btn sm" id="ntpl">📝 Шаблон</button>
        <label class="btn sm">📥 З Word у текст<input type="file" id="nimp" accept=".docx,.txt,.md" hidden></label>
        <label class="btn sm">🖼 Зображення<input type="file" id="nimg" accept="image/*" hidden></label>
        <button class="btn sm ghost" id="nprev">👁 Як бачать учні</button></div>
      <textarea id="th" rows="12" placeholder="Пишіть конспект тут: заголовки, списки, таблиці, зображення (скриншот — Ctrl+V)">${esc(l.theory)}</textarea>
      <div id="nprevbox" class="theory notes-preview" hidden></div>
    </section>
    <section class="card">
      <div class="page-head"><h3>📋 Інструкційна картка (кроки практичної роботи)</h3>
        <div class="row"><label class="btn sm">📥 Імпорт з DOCX/TXT<input type="file" id="imp" accept=".docx,.txt,.md" hidden></label>
          <button class="btn sm" id="bulk">📝 Вставити текстом</button></div></div>
      <p class="hint">Пишіть короткими кроками: одна дія — один крок. До кроку можна додати <b>зображення</b> (скриншот — просто Ctrl+V у полі кроку), <b>відео</b> або <b>YouTube</b>. Учні бачать поточний крок великим і ставлять ✓.</p>
      <div id="steps-ed"></div>
      <button class="btn" id="adds">+ Крок</button>
    </section>
    <section class="card">
      <h3>🛠 Умови практичної роботи</h3>
      <label>🤖 Використання штучного інтелекту (ChatGPT, Gemini, Copilot…)
        <select id="aip">${[['deny', '🚫 Заборонено — виконувати самостійно'], ['help', '💡 Лише для пояснень і перевірки (не готові відповіді)'], ['allow', '✅ Дозволено — учень вказує, як використовував']].map(([v, t]) => `<option value="${v}" ${(l.ai_policy || 'deny') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <p class="hint">Учень бачить правило над інструкцією. Змінити його можна й під час уроку (кнопка 🤖 на сторінці уроку). Якщо ШІ дозволено, учень отримує кнопки ШІ-сервісів (список — у ⚙️) і наприкінці пише, як ними користувався.</p>
      <h4>🔗 Посилання для роботи</h4>
      <div class="mat-ed">${l.materials.filter(m => m.kind === 'worklink').map(m => `<div class="mat-row"><span>🔗 <a href="${esc(m.url)}" target="_blank">${esc(m.title)}</a> <small class="muted">${esc(m.url)}</small></span><button class="btn sm ghost" data-delm="${m.id}">🗑</button></div>`).join('') || '<p class="muted">Немає. Наприклад: таблиця Юнікоду, онлайн-редактор, тренажер.</p>'}</div>
      <form id="wlf" class="row wrap"><input name="url" placeholder="https://… (адреса сайту)" required><input name="title" placeholder="Назва, напр. «Таблиця Юнікоду»"><button class="btn">+ Посилання для роботи</button></form>
      <p class="hint">Учні бачать ці посилання кнопками в розділі «📂 Моя робоча папка». У кіоску сайт відкривається в окремому вікні (браузери під час уроку заблоковані), а крок інструкції стає поверх нього.</p>
    </section>
    <section class="card">
      <h3>📎 Матеріали: презентація, відео, зображення, файли</h3>
      <div class="mat-ed">${l.materials.filter(m => m.kind !== 'worklink' && m.kind !== 'notes').map(m => `<div class="mat-row"><span>${{ presentation: '📽', card: '📋', video: '🎬', image: '🖼', file: '📎', link: '🔗', workfile: '📂' }[m.kind] || '📎'} <a href="${esc(m.url)}" target="_blank">${esc(m.title)}</a></span><button class="btn sm ghost" data-delm="${m.id}">🗑</button></div>`).join('') || '<p class="muted">Немає матеріалів</p>'}</div>
      <form id="upf" class="row wrap">
        <select name="kind"><option value="">Тип: авто</option><option value="presentation">📽 Презентація (PDF — для демонстрації)</option><option value="card">📋 Інструкційна картка</option><option value="video">🎬 Відео</option><option value="image">🖼 Зображення</option><option value="file">📎 Файл (лише для перегляду)</option><option value="workfile">📂 Файл для роботи — копіюється в папку учня</option></select>
        <input name="title" placeholder="Назва (необов'язково)"><input type="file" name="file" required>
        <button class="btn primary">Завантажити</button></form>
      <form id="lnk" class="row wrap"><input name="url" placeholder="Посилання (YouTube, сайт…)" required><input name="title" placeholder="Назва"><button class="btn">+ Посилання</button></form>
      <p class="hint"><b>📂 Файл для роботи</b> (приклад документа, електронна таблиця, заготовка проєкту) кіоск автоматично копіює в особисту папку учня <i>Документи › InfoKlas › Учень › Урок</i>; вдома учень може його завантажити.</p>
      <p class="hint">Презентацію PowerPoint збережіть як PDF (Файл → Зберегти як → PDF) — тоді її можна показувати на всіх комп'ютерах у режимі демонстрації.</p>
    </section>
    <section class="card">
      <h3>🧠 Питання для тренування (інтервальне повторення)</h3>
      <p class="hint">Формат: <code>? питання</code>, далі варіанти: <code>+ правильний</code>, <code>- неправильний</code>, необов'язково <code>! пояснення</code>. Порожній рядок між питаннями.</p>
      <textarea id="qs" rows="8" class="mono">${esc(l.questions_text)}</textarea>
    </section>
    <section class="card"><h3>🏠 Типове домашнє завдання</h3><textarea id="hw" rows="2">${esc(l.homework)}</textarea></section>
  `, '#/courses');

  // Медіа кроку (зображення, відео, YouTube) зберігаються в тексті як ![підпис](адреса), а в редакторі — окремим списком
  const mediaThumb = (m, k) => {
    const yt = YT_RE.exec(m.url);
    const inner = yt ? `<img src="https://img.youtube.com/vi/${yt[1]}/mqdefault.jpg" alt=""><span class="badge">▶ YouTube</span>`
      : VIDEO_RE.test(m.url) ? `<video src="${esc(m.url)}" preload="metadata" muted></video><span class="badge">🎬 відео</span>`
        : `<img src="${esc(m.url)}" alt="">`;
    return `<div class="thumb-ed" data-k="${k}">${inner}<button class="x" data-rmm="${k}" title="Прибрати">✕</button>
      <input class="cap" data-cap="${k}" value="${esc(m.alt)}" placeholder="підпис (необов'язково)"></div>`;
  };
  const uploadMedia = async (i, files) => {
    const list = [...files].filter(f => /^(image|video)\//.test(f.type));
    if (!list.length) return toast('Можна додати зображення або відео', 'err');
    for (const f of list) {
      if (f.type.startsWith('video') && f.size > 50 * 1024 * 1024) toast(`Завантажується відео ${Math.round(f.size / 1048576)} МБ…`, 'info', 6000);
      const fd = new FormData(); fd.append('file', f, f.name || 'зображення.png');
      const r = await api('/upload-media', { body: fd });
      steps[i].media.push({ alt: '', url: r.url });
    }
    drawSteps();
  };
  const drawSteps = () => {
    $('#steps-ed').innerHTML = steps.map((s, i) => `<div class="step-ed" data-i="${i}"><span class="step-n">${i + 1}</span>
      <div class="step-main">
        <textarea rows="2" placeholder="Що зробити на цьому кроці…">${esc(s.body)}</textarea>
        ${s.media.length ? `<div class="media-ed">${s.media.map(mediaThumb).join('')}</div>` : ''}
        <div class="step-tools">
          <label class="btn sm">🖼 Зображення<input type="file" accept="image/*" multiple hidden data-img></label>
          <label class="btn sm">🎬 Відео<input type="file" accept="video/*" hidden data-vid></label>
          <button class="btn sm" data-yt>▶ YouTube</button>
          <span class="hint">або вставте скриншот <b>Ctrl+V</b> чи перетягніть файл сюди</span>
        </div>
      </div>
      <div class="col"><button class="btn sm ghost" data-mv="-1" title="Вище">↑</button><button class="btn sm ghost" data-mv="1" title="Нижче">↓</button>
      <button class="btn sm ghost" data-rm title="Видалити крок">✕</button></div></div>`).join('');
    $$('.step-ed').forEach(row => {
      const i = +row.dataset.i;
      // текст кроку — візуальний редактор; скриншот Ctrl+V / перетягнутий файл іде в медіа кроку
      richEditor($('textarea', row), { onInput: v => { steps[i].body = v; }, onFiles: files => uploadMedia(i, files) });
      row.addEventListener('dragover', e => { e.preventDefault(); row.classList.add('drop'); });
      row.addEventListener('dragleave', () => row.classList.remove('drop'));
      row.addEventListener('drop', e => { e.preventDefault(); row.classList.remove('drop'); if (e.dataTransfer.files.length) uploadMedia(i, e.dataTransfer.files); });
      $$('[data-mv]', row).forEach(b => b.onclick = () => { const j = i + +b.dataset.mv; if (j < 0 || j >= steps.length) return; [steps[i], steps[j]] = [steps[j], steps[i]]; drawSteps(); });
      $('[data-rm]', row).onclick = () => { if (!steps[i].body && !steps[i].media.length || confirm('Видалити крок? Відмітки учнів для нього зникнуть.')) { steps.splice(i, 1); drawSteps(); } };
      $('[data-img]', row).onchange = e => uploadMedia(i, e.target.files);
      $('[data-vid]', row).onchange = e => uploadMedia(i, e.target.files);
      $('[data-yt]', row).onclick = () => {
        const u = prompt('Посилання на відео YouTube'); if (!u) return;
        if (!YT_RE.test(u)) return toast('Це не схоже на посилання YouTube', 'err');
        steps[i].media.push({ alt: '', url: u.trim() }); drawSteps();
      };
      $$('[data-rmm]', row).forEach(b => b.onclick = () => { steps[i].media.splice(+b.dataset.rmm, 1); drawSteps(); });
      $$('[data-cap]', row).forEach(c => c.oninput = () => { steps[i].media[+c.dataset.cap].alt = c.value.replace(/[\[\]]/g, ''); });
    });
  };
  drawSteps();
  $('#adds').onclick = () => { steps.push({ body: '', media: [] }); drawSteps(); $$('.step-ed textarea').pop().focus(); };
  $('#bulk').onclick = () => {
    const m = modal(`<h3>Вставити кроки текстом</h3><p class="muted">Кожен рядок (або пункт «1.», «2.») стане окремим кроком. Буде додано в кінець.</p><textarea id="bt" rows="12"></textarea><button class="btn primary" id="ok">Додати</button>`);
    $('#ok', m.el).onclick = () => {
      $('#bt', m.el).value.split('\n').map(s => s.trim().replace(/^(\d+[.)]|[-•*])\s*/, '')).filter(Boolean).forEach(t => steps.push(splitMedia(t)));
      m.close(); drawSteps();
    };
  };
  $('#imp').onchange = async e => {
    const fd = new FormData(); fd.append('file', e.target.files[0]);
    const r = await api(`/lessons/${id}/import`, { body: fd });
    if (!r.steps.length) return toast('Не знайдено кроків у файлі', 'err');
    if (steps.length && !confirm(`Знайдено ${r.steps.length} кроків. Додати їх у кінець (OK) чи скасувати?`)) return;
    r.steps.forEach(t => steps.push(splitMedia(t))); drawSteps();
    toast(`Імпортовано ${r.steps.length} кроків. Не забудьте зберегти!`);
  };
  const collect = () => ({ ai_policy: $('#aip').value, title: $('#t').value, objectives: $('#ob').value, why: $('#wh').value, success_criteria: $('#sc').value, theory: $('#th').value, homework: $('#hw').value, steps: steps.map(s => ({ id: s.id, text: joinMedia(s) })), questions_text: $('#qs').value });
  $('#save').onclick = async () => { await put('/lessons/' + id, collect()); toast('Урок збережено ✓'); const fresh = await api('/lessons/' + id); steps = fresh.steps.map(s => ({ id: s.id, ...splitMedia(s.text) })); drawSteps(); markSaved(); };
  // Без ідентифікаторів кроків: сервер призначає їх під час збереження
  const snapshot = () => { const c = collect(); return JSON.stringify({ ...c, steps: c.steps.map(s => s.text) }); };
  let saved = null;
  const markSaved = () => { saved = snapshot(); };
  $('#dl').onclick = async () => { if (confirm('Видалити урок?')) { await del('/lessons/' + id); setLeaveGuard(null); location.hash = '#/course/' + l.course_id; } };
  $('#upf').onsubmit = async e => { e.preventDefault(); await put('/lessons/' + id, collect()); await api(`/lessons/${id}/materials`, { body: new FormData(e.target) }); toast('Завантажено'); render(); };
  $('#wlf').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target); let url = String(f.get('url')).trim();
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    await put('/lessons/' + id, collect()); await api(`/lessons/${id}/materials`, { body: { url, title: f.get('title') || url.replace(/^https?:\/\//, ''), kind: 'worklink' } }); toast('Посилання додано'); render();
  };
  $('#lnk').onsubmit = async e => { e.preventDefault(); const f = new FormData(e.target); await put('/lessons/' + id, collect()); await api(`/lessons/${id}/materials`, { body: { url: f.get('url'), title: f.get('title'), kind: 'link' } }); render(); };
  $$('[data-delm]').forEach(b => b.onclick = async () => { if (confirm('Видалити матеріал?')) { await put('/lessons/' + id, collect()); await del('/materials/' + b.dataset.delm); render(); } });
  // ---- конспект ----
  const th = $('#th');
  const thEd = richEditor(th, { full: true });
  richEditor($('#hw'));
  $$('[data-nview]').forEach(a => a.onclick = e => { e.preventDefault(); openNotesFile(l.materials.find(m => m.id === +a.dataset.nview)); });
  $('#nffile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    await put('/lessons/' + id, collect());
    toast(`Завантаження «${f.name}»…${/\.(pptx?|odp|ppsx?|doc|odt|rtf)$/i.test(f.name) ? ' Презентацію перетворюю для перегляду в браузері — це може тривати до хвилини.' : ''}`, 'info', 8000);
    const fd = new FormData(); fd.append('file', f);
    const r = await api(`/lessons/${id}/notes-file`, { body: fd });
    if (/\.(pptx?|ppsx?|odp)$/i.test(f.name) && !r.converted) toast('На сервері немає LibreOffice — учні бачитимуть текст і картинки слайдів. Щоб показувати слайди повністю, збережіть презентацію як PDF або встановіть LibreOffice на ПК-сервер.', 'info', 10000);
    else toast('Файл конспекту додано ✓', 'ok');
    render();
  };
  $('#ntpl').onclick = () => {
    if (th.value.trim() && !confirm('Додати шаблон у кінець конспекту?')) return;
    thEd.append('<h2>Основні поняття</h2><ul><li><b>Термін</b> — пояснення простими словами.</li></ul><h2>Як це зробити</h2><ol><li>…</li><li>…</li></ol><h2>Приклад</h2><p>…</p><h2>Запам\'ятай</h2><blockquote>Головна думка уроку одним реченням.</blockquote><h2>Перевір себе</h2><ul><li>Питання для самоперевірки?</li></ul>');
    th.focus();
  };
  $('#nimp').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    const r = await api(`/lessons/${id}/import-notes`, { body: fd });
    if (th.value.trim() && !confirm('Конспект уже містить текст. Додати текст з файлу в кінець?')) return;
    thEd.append(r.markdown);
    toast('Текст з файлу додано. Перевірте й збережіть урок.', 'ok', 6000);
  };
  const upImg = f => thEd.insertImageFile(f).catch(e => toast(e.message, 'err'));
  $('#nimg').onchange = e => e.target.files[0] && upImg(e.target.files[0]);
  $('#nprev').onclick = () => {
    const box = $('#nprevbox'); const on = box.hidden;
    box.hidden = !on; thEd.el.hidden = on; $('#nprev').textContent = on ? '✏️ Редагувати' : '👁 Як бачать учні';
    if (on) box.innerHTML = md(th.value) || '<p class="muted">Конспект порожній</p>';
  };
  markSaved(); setLeaveGuard(() => snapshot() !== saved);
}

// =====================================================================
// УРОК НАЖИВО: розсадка, присутність, прогрес, запитання, демонстрація
// =====================================================================
async function livePage(id) {
  let L = await api(`/sessions/${id}/live`);
  const s = L.session;
  const active = s.status === 'active';
  const main = shellFn(`
    <div class="live-head">
      <div><div class="crumbs"><a href="#/">Класи</a> › ${esc(s.class_name)} · ${fmtDate(s.date)}</div>
        <h1>${esc(L.lesson?.title || 'Урок')} ${active ? '<span class="live-dot">● НАЖИВО</span>' : s.status === 'cancelled' ? '🚨 ' + esc(s.cancel_reason || '') : '✓ завершено'}</h1></div>
      ${active ? `<div class="modes" id="modes">
        <button data-mode="work">🛠 Практична</button>
        <button data-mode="demo">📽 Презентація</button>
        <button data-mode="along" title="Учні працюють на своїх ПК і повторюють за вами крок за кроком">👣 Разом</button>
        <button data-mode="screen">📺 Мій екран</button>
        <button data-mode="lock">👀 Увага!</button>
      </div>` : ''}
    </div>
    ${active ? `<div class="toolbar">
      <button class="btn" id="allp">✅ Усі присутні</button>
      <button class="btn" id="pcn" title="Змінити кількість комп'ютерів">💻 ПК: <b id="pcn-v">${L.computers}</b></button>
      <button class="btn" id="seat">🔀 Розсадити автоматично</button>
      <button class="btn" id="rot">🔄 Поміняти ролі</button>
      <button class="btn" id="unl">🔓 Розблокувати ПК</button>
      <button class="btn" id="url">🔗 Відкрити посилання</button>
      <button class="btn ai-btn ai-${L.session.ai}" id="aib" title="Використання штучного інтелекту на цьому уроці">${L.ai_levels[L.session.ai].icon} ${esc(L.ai_levels[L.session.ai].label)}</button>
      <button class="btn" id="pushf">📤 Файли учням</button>
      ${L.lesson ? `<a class="btn ghost" href="/api/lessons/${L.lesson.id}/results.zip?class_id=${s.class_id}" title="Усі файли й знімки екрана, по папках учнів">⬇ Роботи (ZIP)</a>` : ''}
      <span class="hint" id="kiosk-sum"></span>
      <span class="spacer"></span>
      <button class="btn danger ghost" id="alarm">🚨 Тривога — перервати</button>
      <button class="btn primary" id="end">🏁 Завершити урок</button>
    </div>` : ''}
    <div id="demo-panel"></div>
    <div class="live">
      <div><div id="grid" class="pc-grid"></div><div id="unseated"></div></div>
      <aside class="live-side">
        <section class="card"><h3>🙋 Запитання <span id="hq-n"></span></h3><div id="helpq"></div></section>
        <section class="card viol-card"><h3>⚠️ Порушення <span id="viol-n"></span></h3>${active ? soundSwitch() : ''}<div id="viols"></div></section>
        <section class="card" id="links-card"><h3>🔗 Відкриті посилання</h3><div id="links"></div></section>
        <section class="card"><h3>✅ Завершили</h3><div id="fins"></div></section>
        <section class="card"><h3>📋 Присутність</h3><div id="att"></div></section>
      </aside>
    </div>`, '#/');

  const total = L.lesson?.steps.length || 0;
  const progressOf = st => st.steps.length;
  let stopKeys = () => {};   // оголошено до відновлення режиму: сторінку можуть відкрити, коли показ уже йде
  let alongUpdate = null; // 👣 оновлення панелі «Виконуємо разом» після кожного оновлення даних уроку

  bindSound(main);
  function draw() {
    if (active) $$('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === L.session.mode));
    if (alongUpdate) alongUpdate();
    // --- Комп'ютери ---
    const byPc = {};
    for (const st of L.students) if (st.seat) (byPc[st.seat.computer_no] ||= []).push(st);
    const n = Math.max(L.computers, ...Object.keys(byPc).map(Number), 0);
    if ($('#pcn-v')) $('#pcn-v').textContent = L.computers;
    const ks = Object.values(L.kiosks || {});
    if ($('#kiosk-sum') && ks.length) $('#kiosk-sum').textContent = `Кіоск запущено: ${ks.filter(x => x.online).length} з ${ks.length} ПК`;
    let html = '';
    for (let pc = 1; pc <= n; pc++) {
      const g = (byPc[pc] || []).sort((a, b) => (b.seat.role === 'driver') - (a.seat.role === 'driver'));
      const prog = g.length ? Math.max(...g.map(progressOf)) : 0;
      const on = g.some(st => st.online?.includes(pc));
      const helpOpen = L.help.filter(h => h.status === 'open' && (h.computer_no === pc || g.some(st => st.id === h.student_id))).length;
      const fin = g.some(st => st.finished?.finished_at);
      const lost = g.some(st => st.focusLost), vn = L.violations.filter(v => v.pc === pc && v.kind !== 'exit').reduce((a, v) => a + v.count, 0);
      const k = L.kiosks?.[pc];
      html += `<div class="pc ${g.length ? '' : 'empty'} ${on ? 'on' : ''} ${helpOpen ? 'help' : ''} ${fin ? 'fin' : ''} ${lost ? 'lost' : ''}" data-pc="${pc}">
        <div class="pc-top"><b>ПК ${pc}${k?.name ? `<small class="host" title="Ім'я комп'ютера в Windows/Linux">${esc(k.name)}</small>` : ''}</b><span>${vn ? `<span class="viol-badge" title="Порушень на цьому ПК">⚠️ ${vn}</span> ` : ''}${k?.online ? `<button class="pc-procs" data-procs="${k.id}" data-pcno="${pc}" title="Процеси: що запущено на цьому ПК">📋</button> ` : ''}${k ? (k.online ? `<span title="Кіоск запущено${k.locked ? ', заблоковано' : ''}">${k.locked ? '🔒' : '🖥'}</span> ` : '<span title="Кіоск не запущено" class="off">🖥</span> ') : ''}${on ? '🟢' : '⚪'}${helpOpen ? ' 🙋' : ''}${fin ? ' ✅' : ''}${lost ? ' ⚠️' : ''}</span></div>
        <div class="chips">${g.map(st => chip(st)).join('') || '<span class="muted small">вільний</span>'}</div>
        ${g.length && total ? `<div class="progress thin"><div style="width:${prog / total * 100}%"></div></div><div class="small muted">${prog}/${total}${prog < total && L.lesson.steps[prog] ? ' · ' + esc(plainText(L.lesson.steps[prog].text).slice(0, 40)) : ''}</div>` : ''}
      </div>`;
    }
    $('#grid').innerHTML = html;
    const uns = L.students.filter(st => !st.seat && st.att !== 'absent');
    $('#unseated').innerHTML = `<div class="unseated" data-pc="0"><b>Без місця за ПК:</b> ${uns.map(st => chip(st)).join('') || '<span class="muted">усі на місцях</span>'}</div>`;

    // --- Присутність ---
    $('#att').innerHTML = L.students.map(st => `<div class="att-row"><span>${st.online ? '<span class="dot on"></span>' : '<span class="dot"></span>'} ${esc(st.name)}</span>
      <span class="seg" data-sid="${st.id}">${[['present', '✅'], ['late', '⏰'], ['absent', '❌']].map(([v, i]) => `<button data-v="${v}" class="${st.att === v ? 'on' : ''}" title="${{ present: 'на уроці', late: 'запізнення', absent: 'відсутність' }[v]}">${i}</button>`).join('')}</span></div>`).join('');

    // --- Запитання ---
    const open = L.help.filter(h => h.status === 'open');
    $('#hq-n').textContent = open.length ? `(${open.length})` : '';
    $('#helpq').innerHTML = open.map(h => `<div class="hq" data-h="${h.id}"><b>${esc(h.name)}</b>${h.computer_no ? ` · ПК ${h.computer_no}` : ''} · крок ${h.step_pos}
      <div class="small">${esc(plainText(h.step_text).slice(0, 80))}</div>${h.question ? `<div class="q">«${esc(h.question)}»</div>` : ''}${h.existing.length ? `<small class="muted">є ${h.existing.length} поясн.</small>` : ''}</div>`).join('') || '<p class="muted small">Немає</p>';

    // --- Завершили ---
    $('#fins').innerHTML = L.finishes.map(f => `<div class="fin-row" data-f="${f.id}">${f.file ? `<img src="${esc(f.file)}" class="thumb">` : ''}<div><b>${esc(f.name)}</b> <small class="muted">${fmtDate(f.created_at, true)}</small>${f.text ? `<div class="small">«${esc(f.text)}»</div>` : ''}${f.files?.length ? `<div class="small">📎 ${f.files.map(x => esc(x.name)).join(', ')}</div>` : ''}</div></div>`).join('') || '<p class="muted small">Поки ніхто</p>';
    // --- Порушення (лог уроку) ---
    $('#viol-n').textContent = L.violations.length ? `(${L.violations.length})` : '';
    $('#viols').innerHTML = L.violations.map(v => `<div class="viol-row"><div><b>ПК ${v.pc ?? '—'}</b> · ${esc(violWho(v))}<div class="small">${esc(violWhat(v))}</div><small class="muted">${violTime(v.at)}${v.count > 1 ? ` · ${v.count} рази(ів), востаннє ${violTime(v.last_at)}` : ''}</small></div><button class="btn sm ghost" data-vdel="${v.id}" title="Прибрати помилковий запис">✕</button></div>`).join('')
      + (L.violations.length ? '<button class="btn sm ghost" id="viol-csv">⬇ Зберегти список (CSV)</button>' : '') || '<p class="muted small">Немає</p>';
    const openLinks = (L.links || []).filter(k => !k.closed_at);
    $('#links-card').style.display = openLinks.length ? '' : 'none';
    $('#links').innerHTML = openLinks.map(k => `<div class="link-live"><span>${k.lock ? '🔒 ' : ''}<a href="${esc(k.url)}" target="_blank" rel="noopener">${esc(k.title || k.url)}</a>${k.pcs ? ` <small class="muted">ПК ${JSON.parse(k.pcs).join(', ')}</small>` : ''}</span><button class="btn sm" data-closelink="${k.id}" title="Закрити на ПК учнів">✕</button></div>`).join('')
      + (openLinks.length > 1 ? '<button class="btn sm ghost" data-closelink="">✕ Закрити всі</button>' : '');
    bind();
  }
  function chip(st) {
    const p = progressOf(st);
    const role = st.seat?.role === 'driver' ? '⌨️' : st.seat ? '🧭' : '';
    return `<span class="chip ${st.att === 'absent' ? 'absent' : ''} ${st.focusLost ? 'lost' : ''}" draggable="true" data-sid="${st.id}" title="${esc(st.name)} — ${p}/${total} кроків">
      ${role} ${esc(st.name.split(' ').slice(0, 2).reverse().join(' '))}${st.finished?.finished_at ? ' ✅' : ''}${st.note ? ' <span title="' + esc(st.note.text) + '">📝</span>' : ''}</span>`;
  }
  function bind() {
    $$('[data-vdel]').forEach(b => b.onclick = async () => { if (!confirm('Прибрати цей запис? Учень теж перестане його бачити.')) return; await del('/violations/' + b.dataset.vdel); refresh(); });
    $('#viol-csv')?.addEventListener('click', () => saveCsv(`porushennia-${s.date}.csv`, [['Час', 'ПК', 'Учні', 'Порушення', 'Подробиці', 'Разів', 'Востаннє'], ...L.violations.map(v => [violTime(v.at), v.pc, violWho(v), v.label, v.detail, v.count, violTime(v.last_at)])]));
    $$('.pc-procs').forEach(b => b.onclick = e => { e.stopPropagation(); processDialog(+b.dataset.procs, b.dataset.pcno); });
    $$('.chip').forEach(c => {
      c.ondragstart = e => e.dataTransfer.setData('sid', c.dataset.sid);
      c.onclick = () => studentChipDialog(+c.dataset.sid);
    });
    $$('[data-pc]').forEach(p => {
      p.ondragover = e => { e.preventDefault(); p.classList.add('drop'); };
      p.ondragleave = () => p.classList.remove('drop');
      p.ondrop = async e => {
        e.preventDefault(); p.classList.remove('drop');
        const sid = +e.dataTransfer.getData('sid'); const pc = +p.dataset.pc;
        const hasDriver = L.students.some(st => st.seat?.computer_no === pc && st.seat.role === 'driver' && st.id !== sid);
        await put(`/sessions/${id}/seating`, { student_id: sid, computer_no: pc || null, role: hasDriver ? 'navigator' : 'driver' });
        refresh();
      };
    });
    $$('.seg').forEach(sg => $$('button', sg).forEach(b => b.onclick = async () => {
      const st = L.students.find(x => x.id === +sg.dataset.sid);
      await put(`/sessions/${id}/attendance`, { student_id: st.id, status: st.att === b.dataset.v ? null : b.dataset.v });
      refresh();
    }));
    $$('.hq').forEach(h => h.onclick = () => answerDialog(L.help.find(x => x.id === +h.dataset.h), refresh));
    $$('[data-closelink]').forEach(b => b.onclick = async () => { await api(`/sessions/${id}/close-url`, { body: { link_id: b.dataset.closelink ? +b.dataset.closelink : null } }); toast('Закрито на ПК учнів'); refresh(); });
    $$('.fin-row').forEach(f => f.onclick = () => {
      const x = L.finishes.find(y => y.id === +f.dataset.f);
      modal(`<h3>${esc(x.name)} — роботу завершено</h3>${filesHtml(x.files)}${x.file ? `<img src="${esc(x.file)}" class="shot-full">` : ''}${x.text ? `<p>Рефлексія: «${esc(x.text)}»</p>` : ''}`, { wide: true });
      put(`/submissions/${x.id}/seen`, {});
    });
  }
  function linkDialog() {
    const pcs = [...new Set(L.students.filter(st => st.seat).map(st => st.seat.computer_no))].sort((a, b) => a - b);
    const m = modal(`<h3>🔗 Відкрити посилання на комп'ютерах учнів</h3>
      <label>Посилання<input id="lu" placeholder="https://naurok.com.ua/test/..."></label>
      <label>Назва (необов'язково)<input id="lt" placeholder="напр. Тест: форматування тексту"></label>
      <label class="switch"><input type="checkbox" id="lk"> 🔒 <b>Режим тесту</b>: на весь екран, учень не може закрити чи перейти в інше вікно (лише в кіоску; закриваєте ви)</label>
      <p><b>Кому:</b></p>
      <label class="switch"><input type="radio" name="to" value="all" checked> усім учням класу (і тим, хто вдома)</label><br>
      <label class="switch"><input type="radio" name="to" value="pcs"> лише на ПК:</label>
      <div class="row wrap pcs-pick">${(pcs.length ? pcs : Array.from({ length: L.computers }, (_, i) => i + 1)).map(n => `<label class="switch"><input type="checkbox" value="${n}"> ${n}</label>`).join('')}</div>
      <p class="hint">У кіоску посилання відкривається в його вікні (браузери під час уроку заблоковані). У звичайному браузері — у новій вкладці.</p>
      <button class="btn primary big" id="lsend">🔗 Відкрити</button>`);
    $('#lu', m.el).focus();
    $$('.pcs-pick input', m.el).forEach(c => c.onchange = () => { m.el.querySelector('input[value=pcs]').checked = true; });
    $('#lsend', m.el).onclick = async () => {
      const toPcs = m.el.querySelector('input[name=to]:checked').value === 'pcs';
      const sel = toPcs ? $$('.pcs-pick input:checked', m.el).map(c => +c.value) : null;
      if (toPcs && !sel.length) return toast('Оберіть ПК', 'err');
      const r = await api(`/sessions/${id}/open-url`, { body: { url: $('#lu', m.el).value, title: $('#lt', m.el).value, lock: $('#lk', m.el).checked, pcs: sel } });
      m.close(); toast('Посилання відкрито: ' + r.url); refresh();
    };
  }
  function filesDialog() {
    const m = modal(`<h3>📤 Надіслати файли учням</h3>
      <p class="muted">Файли (приклади документів, таблиці, заготовки) з'являться в особистій папці кожного учня
        <i>Документи › InfoKlas › Учень › ${esc(L.lesson?.title || 'Урок')}</i> і додадуться до уроку як «Файл для роботи» — вдома учні теж зможуть їх завантажити.</p>
      <input type="file" id="pf" multiple><br><br><button class="btn primary big" id="psend">📤 Надіслати</button>`);
    $('#psend', m.el).onclick = async () => {
      const list = $('#pf', m.el).files; if (!list.length) return toast('Оберіть файли', 'err');
      const fd = new FormData(); [...list].forEach(f => fd.append('files', f));
      const r = await api(`/sessions/${id}/files`, { body: fd });
      m.close(); toast('Надіслано: ' + r.names.join(', '));
    };
  }
  function studentChipDialog(sid) {
    const st = L.students.find(x => x.id === sid);
    const done = new Map(st.steps.map(p => [p.step_id, p.via]));
    const m = modal(`<h3>${esc(st.name)}</h3>
      <p>${st.seat ? `ПК ${st.seat.computer_no} · ${st.seat.role === 'driver' ? '⌨️ за клавіатурою' : '🧭 штурман'}` : 'без місця за ПК'} ${st.online ? '· 🟢 онлайн' : ''}</p>
      <div class="row wrap"><label class="inline">Посадити за ПК <select id="mvpc"><option value="">—</option>${Array.from({ length: L.computers }, (_, k) => `<option value="${k + 1}" ${st.seat?.computer_no === k + 1 ? 'selected' : ''}>${k + 1}</option>`).join('')}</select></label></div>
      <div class="row wrap">${st.seat ? `<button class="btn" id="drv">⌨️ Зробити водієм</button><button class="btn ghost" id="uns">Зняти з ПК</button>` : ''}
        <a class="btn ghost" href="#/student/${st.id}">Профіль</a><a class="btn ghost" href="#/folder/${st.id}/${L.lesson?.id || ''}">📂 Папка учня</a></div>
      <h4>Кроки</h4><ol class="steps-mini">${(L.lesson?.steps || []).map(s => `<li class="${done.has(s.id) ? 'ok' : ''}">${done.get(s.id) === 'self' ? '✋' : done.get(s.id) === 'group' ? '👥' : '·'} ${esc(plainText(s.text).slice(0, 70))}</li>`).join('')}</ol>
      <h4>Вміння за цей урок</h4>
      <div class="row"><button class="btn" data-m="1">⭐ Вміє</button><button class="btn" data-m="0">⚠️ Не вміє</button><button class="btn ghost" data-m="">скинути</button></div>
      <p class="hint">Перевірка: попросіть учня показати/пояснити крок. Це найточніший спосіб дізнатися, хто вміє, а хто лише спостерігає.</p>
      ${L.lesson ? noteBox(st.note) : ''}`, { onClose: () => m.el.__saveNote?.() });
    if (L.lesson) bindNote(m.el, sid, L.lesson.id, n => { st.note = n; draw(); });
    $('#mvpc', m.el).onchange = async e => {
      const pc = +e.target.value || null;
      const hasDriver = pc && L.students.some(x => x.seat?.computer_no === pc && x.seat.role === 'driver' && x.id !== sid);
      await put(`/sessions/${id}/seating`, { student_id: sid, computer_no: pc, role: hasDriver ? 'navigator' : 'driver' });
      m.close(); refresh(); toast(pc ? `${st.name} → ПК ${pc}` : 'Знято з ПК');
    };
    if (st.seat) {
      $('#drv', m.el).onclick = async () => { await put(`/sessions/${id}/seating`, { student_id: sid, computer_no: st.seat.computer_no, role: 'driver' }); m.close(); refresh(); };
      $('#uns', m.el).onclick = async () => { await put(`/sessions/${id}/seating`, { student_id: sid, computer_no: null }); m.close(); refresh(); };
    }
    $$('[data-m]', m.el).forEach(b => b.onclick = async () => { await put('/mastery', { student_id: sid, lesson_id: L.lesson.id, mastery: b.dataset.m === '' ? null : +b.dataset.m }); toast('Збережено'); m.close(); });
  }
  const refresh = debounce(async () => {
    if (!$('#grid')) return;
    L = await api(`/sessions/${id}/live`); draw();
  }, 250);

  // --- Кнопки керування ---
  if (active) {
    $('#allp').onclick = async () => { await api(`/sessions/${id}/attendance/all`, { body: { status: 'present' } }); refresh(); };
    $('#seat').onclick = async () => {
      await api(`/sessions/${id}/seating/auto`, { body: {} });
      toast('Розсаджено: за клавіатуру — ті, хто найменше працював руками; групи змішані за рівнем.', 'ok', 6000); refresh();
    };
    $('#pcn').onclick = async () => {
      const n = prompt(`Скільки комп'ютерів працює зараз?`, L.computers); if (!n) return;
      const r = await put(`/sessions/${id}/computers`, { computers: +n });
      toast(r.unseated ? `Тепер ПК: ${n}. ${r.unseated} учн. без місця — натисніть «Розсадити» або перетягніть їх.` : `Тепер ПК: ${n}`, 'ok', 6000);
      refresh();
    };
    $('#rot').onclick = async () => { await api(`/sessions/${id}/seating/rotate`, { body: {} }); toast('Ролі змінено — учні побачать сповіщення'); refresh(); };
    $('#url').onclick = linkDialog;
    $('#aib').onclick = () => {
      const m = modal(`<h3>🤖 Штучний інтелект на цьому уроці</h3>
        <p class="muted">Діє одразу на всіх ПК класу. Типове правило задається в налаштуваннях уроку.</p>
        ${Object.entries(L.ai_levels).map(([k, v]) => `<button class="btn big ${L.session.ai === k ? 'primary' : ''} ai-opt" data-aiv="${k}"><b>${v.icon} ${esc(v.label)}</b><br><small>${esc(v.hint)}</small></button>`).join('')}`);
      $$('[data-aiv]', m.el).forEach(b => b.onclick = async () => {
        await api(`/sessions/${id}/ai`, { body: { policy: b.dataset.aiv } });
        m.close(); toast(`${L.ai_levels[b.dataset.aiv].icon} ${L.ai_levels[b.dataset.aiv].label} — учні бачать нове правило`); render();
      });
    };
    $('#pushf').onclick = filesDialog;
    $('#unl').onclick = async () => { await api('/devices/command', { body: { cmd: 'unlock' } }); toast('Команду розблокування надіслано всім ПК'); };
    $('#end').onclick = () => {
      const present = L.students.filter(x => x.att && x.att !== 'absent').length;
      const finished = L.students.filter(x => x.finished?.finished_at).length;
      const online = L.students.filter(x => x.online?.length).length;
      const m = modal(`<h3>🏁 Завершити урок</h3>
        <p>Присутні: <b>${present}</b> з ${L.students.length} · здали роботу: <b>${finished}</b> · зараз у системі: <b>${online}</b></p>
        <label class="switch"><input type="checkbox" id="endclose" checked> <b>Закрити сесії учнів на ПК класу</b></label>
        <p class="hint">Кожен ПК надішле вчителю останню версію файлів з робочої папки учня, після чого учні вийдуть із системи. Виконані кроки, позначки й оцінки вже збережено. Наступний клас входить з чистого екрана. Сесії вдома не закриваються.</p>
        <p class="muted">Кого не відмічено — отримає позначку «відсутність».${L.closeKiosk ? ' Кіоски після цього закриються (або заблокуються, якщо стартували автоматично в записі учня).' : ''}</p>
        <div class="row"><button class="btn primary big" id="endgo">🏁 Завершити урок</button><button class="btn ghost" id="endno">Скасувати</button></div>`);
      $('#endno', m.el).onclick = m.close;
      $('#endgo', m.el).onclick = async () => {
        const close = $('#endclose', m.el).checked;
        stopScreenShare(); await api(`/sessions/${id}/end`, { body: { close_sessions: close } });
        m.close(); toast(close ? 'Урок завершено. Учні зберігають роботу й виходять із системи.' : 'Урок завершено', 'ok', 6000); render();
      };
    };
    $('#alarm').onclick = async () => {
      const reason = prompt('Причина', 'Повітряна тривога'); if (reason === null) return;
      stopScreenShare(); await api(`/sessions/${id}/cancel`, { body: { reason } });
      toast('Урок позначено як перерваний. Учні отримали сповіщення, що можуть доробити вдома.', 'ok', 6000); render();
    };
    $$('#modes button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
    if (L.session.mode === 'demo') presenter(); else if (L.session.mode === 'screen') screenPanel(true); else if (L.session.mode === 'along') alongPanel();
  }

  async function setMode(mode, demo) {
    if (mode !== 'screen' && isSharing()) stopScreenShare();
    alongUpdate = null; stopKeys(); stopKeys = () => {};
    if (mode === 'demo') return presenter(true);
    if (mode === 'along') return alongPanel(true);
    if (mode === 'screen') return screenPanel();
    $('#demo-panel').innerHTML = '';
    await api(`/sessions/${id}/mode`, { body: { mode, demo: demo || {} } });
    L.session.mode = mode; draw();
  }

  async function presenter(start) {
    const mats = (L.lesson?.materials || []).filter(m => ['presentation', 'image', 'video'].includes(m.kind) || /pdf|image|video/.test(m.mime || ''));
    if (!mats.length) { toast('Додайте до уроку презентацію (PDF), зображення або відео', 'err'); return; }
    let demo = L.session.demo?.material_id ? { ...L.session.demo } : { material_id: mats[0].id, page: 1 };
    let pages = 1;
    const panel = $('#demo-panel');
    panel.innerHTML = `<section class="card presenter">
      <div class="row wrap"><b>📽 Презентація на екранах учнів${L.tvs ? ' <span class="tv-on" title="Телевізори класу показують те саме">+ 📺 ТВ</span>' : ''}</b>
        <select id="pm">${mats.map(m => `<option value="${m.id}" ${m.id === demo.material_id ? 'selected' : ''}>${esc(m.title)}</option>`).join('')}</select>
        <button class="btn" id="pp">◀</button><span id="pn"></span><button class="btn" id="pnx">▶</button>
        <button class="btn ghost" id="pfs">⛶ На проєктор</button><span class="hint">Стрілки ← → на клавіатурі</span></div>
      <div id="pstage" class="pstage"></div></section>`;
    const send = () => state.socket.emit('demo:state', { session_id: +id, demo });
    let tvSeq = 0;
    const draw2 = async () => {
      const mat = mats.find(m => m.id === demo.material_id);
      pages = await renderMaterial($('#pstage'), mat, demo) || 1;
      $('#pn').textContent = `${demo.page} / ${pages}`;
      // телевізори класу отримують сторінку PDF готовою картинкою
      if (L.tvs && mat && (mat.kind === 'presentation' || /pdf/.test(mat.mime || '') || /\.pdf$/i.test(mat.url))) {
        const seq = ++tvSeq, page = demo.page;
        try {
          const img = await pdfPageImage(mat.url, page);
          if (seq === tvSeq) state.socket.emit('tv:frame', { session_id: +id, material_id: mat.id, page, img });
        } catch {}
      }
    };
    if (start) { await api(`/sessions/${id}/mode`, { body: { mode: 'demo', demo } }); L.session.mode = 'demo'; draw(); }
    $('#pm').onchange = e => { demo = { material_id: +e.target.value, page: 1 }; send(); draw2(); };
    const go = d => { demo.page = Math.max(1, Math.min(pages, demo.page + d)); send(); draw2(); };
    $('#pp').onclick = () => go(-1); $('#pnx').onclick = () => go(1);
    $('#pfs').onclick = () => $('#pstage').requestFullscreen?.();
    const key = e => { if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return; if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') go(1); if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1); };
    document.addEventListener('keydown', key);
    stopKeys = () => document.removeEventListener('keydown', key);
    const v = () => { const vid = $('#pstage video'); if (vid) { vid.controls = true; vid.onplay = vid.onpause = vid.onseeked = () => { demo.playing = !vid.paused; demo.time = vid.currentTime; send(); }; } };
    await draw2(); v();
  }

  // 👣 Виконуємо разом: учні НЕ блокуються — працюють на своїх ПК і повторюють за вчителем.
  // Вчитель бачить той самий текст кроку, що й учні, і скільки учнів уже його виконали;
  // телевізор класу показує крок великими літерами або екран вчителя з рядком кроку.
  async function alongPanel(start) {
    const steps = L.lesson?.steps || [];
    if (!steps.length) { toast('У цьому уроці немає кроків — додайте їх у редакторі уроку', 'err'); return; }
    const sd = typeof L.session.demo === 'string' ? (() => { try { return JSON.parse(L.session.demo); } catch { return {}; } })() : (L.session.demo || {});
    let stepId = !start && sd.step_id && steps.some(x => x.id === sd.step_id) ? sd.step_id : steps[0].id;
    const canShare = !!navigator.mediaDevices?.getDisplayMedia && !window.InfoKlasApp;
    const panel = $('#demo-panel');
    const stats = () => {
      const here = L.students.filter(x => (x.att && x.att !== 'absent') || x.online?.length);
      const done = here.filter(x => x.steps.some(p => p.step_id === stepId));
      return { here, done, wait: here.filter(x => !done.includes(x)) };
    };
    const payload = () => {
      const i = steps.findIndex(x => x.id === stepId), st = stats();
      return { step_id: stepId, n: i + 1, total: steps.length, text: plainText(steps[i].text).slice(0, 600), done: st.done.length, of: st.here.length, screen: isSharing() };
    };
    const send = () => state.socket.emit('demo:state', { session_id: +id, demo: payload() });
    const paint = () => {
      const i = steps.findIndex(x => x.id === stepId), st = stats();
      $('#al-n').textContent = `Крок ${i + 1} з ${steps.length}`;
      $('#al-text').innerHTML = md(steps[i].text);
      $('#al-prog').innerHTML = `<div class="progress"><div style="width:${st.here.length ? st.done.length / st.here.length * 100 : 0}%"></div></div>
        <b>✅ Виконали: ${st.done.length} з ${st.here.length}</b>${st.wait.length && st.wait.length <= 12 ? ` <span class="muted">· ще працюють: ${st.wait.map(x => esc(x.name.split(' ')[0])).join(', ')}</span>` : ''}`;
      $('#al-prev').disabled = i === 0; $('#al-next').disabled = i === steps.length - 1;
      const sb = $('#al-scr'); if (sb) sb.textContent = isSharing() ? '⏹ Зупинити трансляцію на ТВ' : '📺 Мій екран на телевізор';
    };
    panel.innerHTML = `<section class="card along">
      <div class="row wrap"><b>👣 Виконуємо разом</b><span class="muted">учні працюють на своїх ПК і повторюють за вами${L.tvs ? ' · телевізор показує крок' : ''}</span></div>
      <div class="row wrap along-nav"><button class="btn" id="al-prev">◀</button><b id="al-n"></b><button class="btn primary" id="al-next">Наступний крок ▶</button>
        ${canShare && L.tvs ? '<button class="btn" id="al-scr"></button>' : ''}<span class="hint">← → на клавіатурі</span></div>
      <div class="along-step"><div class="step-n">Так бачать учні:</div><div class="step-text" id="al-text"></div></div>
      <div id="al-prog" class="along-prog"></div></section>`;
    const go = d => { const i = steps.findIndex(x => x.id === stepId) + d; if (i < 0 || i >= steps.length) return; stepId = steps[i].id; paint(); send(); };
    $('#al-prev').onclick = () => go(-1); $('#al-next').onclick = () => go(1);
    $('#al-scr')?.addEventListener('click', async () => {
      if (isSharing()) { stopScreenShare(); paint(); send(); return; }
      try { await startScreenShare(() => { paint(); send(); }); } catch { toast('Трансляцію скасовано', 'err'); return; }
      paint(); send();
    });
    const key = e => { if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.querySelector('.modal-bg')) return; if (e.key === 'ArrowRight' || e.key === 'PageDown') go(1); if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1); };
    document.addEventListener('keydown', key);
    stopKeys = () => document.removeEventListener('keydown', key);
    if (start) { await api(`/sessions/${id}/mode`, { body: { mode: 'along', demo: payload() } }); L.session.mode = 'along'; L.session.demo = payload(); draw(); }
    let last = '';
    alongUpdate = () => { if (!$('#al-n')) { alongUpdate = null; return; } paint(); const p = JSON.stringify(payload()); if (p !== last) { last = p; send(); } };
    paint(); last = JSON.stringify(payload()); if (!start) send();
  }

  async function screenPanel(resume) {
    const panel = $('#demo-panel');
    if (!isSharing() && (!navigator.mediaDevices?.getDisplayMedia || window.InfoKlasApp)) {
      toast('Трансляція екрана доступна лише з комп\'ютера. На телефоні використовуйте «📽 Презентація» або «👀 Увага!»', 'err', 7000);
      return;
    }
    if (!isSharing()) {
      try {
        await startScreenShare(() => { toast('Трансляцію зупинено'); setMode('work'); });
      } catch { toast('Трансляцію скасовано', 'err'); if (resume) panel.innerHTML = `<section class="card"><b>📺 Режим «Мій екран» активний, але трансляція не йде.</b> <button class="btn primary" id="rs">Відновити трансляцію</button> <button class="btn" id="st">Повернути практичну</button></section>`; $('#rs')?.addEventListener('click', () => screenPanel()); $('#st')?.addEventListener('click', () => setMode('work')); return; }
    }
    await api(`/sessions/${id}/mode`, { body: { mode: 'screen', demo: {} } });
    L.session.mode = 'screen'; draw();
    panel.innerHTML = `<section class="card"><b>📺 Ваш екран транслюється на комп'ютери учнів</b> · <span id="vc">0</span> переглядачів <button class="btn" id="st">⏹ Зупинити</button></section>`;
    $('#st').onclick = () => { stopScreenShare(); setMode('work'); };
    const t = setInterval(() => { const e = $('#vc'); if (e) e.textContent = viewerCount(); else clearInterval(t); }, 1500);
  }

  draw();
  const offs = [listen('live', refresh), listen('focusAlert', e => toast(`⚠️ ${e.detail.name}: вихід з вікна демонстрації`, 'err'))];
  onLeave(() => { offs.forEach(f => f()); stopKeys(); });
}

// Відповідь на запит пояснення
function answerDialog(h, after) {
  const m = modal(`<h3>🙋 ${esc(h.name)}${h.computer_no ? ' · ПК ' + h.computer_no : ''}</h3>
    <div class="quote"><b>Крок ${h.step_pos}${h.lesson_title ? ' · ' + esc(h.lesson_title) : ''}:</b> ${md(h.step_text)}</div>
    ${h.question ? `<p>Запитання: «<b>${esc(h.question)}</b>»</p>` : ''}
    ${h.existing.length ? `<p class="muted">Вже є пояснення до цього кроку — можна надіслати одним кліком:</p>${h.existing.map(e => `<div class="ex"><div>${md(e.text)}</div><div class="ex-foot"><small>★ ${(+e.avg).toFixed(1)} (${e.votes})</small><button class="btn sm" data-ex="${e.id}">Надіслати це</button></div></div>`).join('')}` : ''}
    <label>Нове пояснення (його збережено до кроку — побачать й інші учні)<textarea id="ans" rows="4" placeholder="Напр.: Виділи текст, потім знайди вгорі кнопку «Ж»…"></textarea></label>
    <button class="btn primary" id="send">📤 Надіслати</button>`);
  richEditor($('#ans', m.el)); $('#ans', m.el).focus();
  $$('[data-ex]', m.el).forEach(b => b.onclick = async () => { await api(`/help/${h.id}/answer`, { body: { explanation_id: +b.dataset.ex } }); m.close(); toast('Надіслано'); after && after(); });
  $('#send', m.el).onclick = async () => {
    const r = await api(`/help/${h.id}/answer`, { body: { text: $('#ans', m.el).value } });
    m.close(); toast(r.closed > 1 ? `Надіслано ${r.closed} учням з тим самим питанням` : 'Надіслано'); after && after();
  };
}

async function helpPage() {
  const list = await api('/help');
  const main = shellFn(`<h1>🙋 Запитання учнів</h1><p class="muted">Включно з тими, хто працює вдома. Пояснення зберігаються до кроку й допомагають усім.</p>
    ${list.map(h => `<div class="card hq" data-h="${h.id}"><b>${esc(h.name)}</b> · ${esc(h.lesson_title)} · крок ${h.step_pos} <small class="muted">${fmtDate(h.created_at, true)}</small>
      <div class="small">${esc(plainText(h.step_text).slice(0, 120))}</div>${h.question ? `<div class="q">«${esc(h.question)}»</div>` : ''}</div>`).join('') || '<p class="muted">Усі запитання мають відповіді 👍</p>'}`, '#/help');
  $$('.hq', main).forEach(x => x.onclick = () => answerDialog(list.find(h => h.id === +x.dataset.h), render));
  onLeave(listen('live', debounce(() => location.hash === '#/help' && render(), 500)));
}

// =====================================================================
// Журнал: учні × уроки
// =====================================================================
async function journalPage(classId) {
  const classes = await api('/classes');
  if (!classId) { if (classes[0]) location.hash = '#/journal/' + classes[0].id; else shellFn('<p>Створіть клас</p>', '#/journal'); return; }
  const J = await api(`/classes/${classId}/journal`);
  const units = [];
  J.lessons.forEach(l => { const u = units.at(-1); if (u?.name === l.unit) u.n++; else units.push({ name: l.unit, n: 1 }); });
  const sessByLesson = {};
  J.sessions.forEach(s => (sessByLesson[s.lesson_id] ||= []).push(s));
  const main = shellFn(`
    <div class="page-head"><h1>📊 Журнал</h1>
      <div class="row"><select id="cls">${classes.map(c => `<option value="${c.id}" ${c.id === +classId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <button class="btn" id="nzx">📤 Оцінки для НЗ</button><button class="btn" id="csv">⬇ CSV</button></div></div>
    <div class="legend">${Object.values(STATES).map(s => `<span><span class="st ${s.cls}">${s.icon}</span> ${s.label}</span>`).join('')}</div>
    <div class="journal-wrap"><table class="journal">
      <thead><tr><th rowspan="2" class="sticky">Учень</th>${units.map(u => `<th colspan="${u.n}" class="unit-th">${esc(u.name)}</th>`).join('')}<th rowspan="2" title="Скільки разів за клавіатурою / скільки уроків з місцем за ПК">⌨️</th><th rowspan="2">Сер.</th></tr>
      <tr>${J.lessons.map((l, i) => `<th class="lth" title="${esc(l.title)}"><div>${i + 1}. ${esc(l.title)}</div>
        <small>${(sessByLesson[l.id] || []).map(s => s.status === 'cancelled' ? `<span title="${esc(s.cancel_reason || '')}">🚨${fmtDate(s.date).slice(0, 5)}</span>` : fmtDate(s.date).slice(0, 5)).join(' ')}</small></th>`).join('')}</tr></thead>
      <tbody>${J.students.map(st => {
        const gr = Object.values(J.grades[st.id] || {}).flat().map(g => parseFloat(g.value)).filter(x => !isNaN(x));
        return `<tr><td class="sticky"><a href="#/student/${st.id}">${esc(st.name)}</a>${st.course_id || (st.study_form && st.study_form !== 'class') ? ` <span class="prog-ind sm" title="${esc((st.course_title ? 'Індивідуальна програма: ' + st.course_title : 'Програма класу') + (st.study_form && st.study_form !== 'class' ? ' · форма: ' + FORMS[st.study_form] : '') + (st.course_id ? ' — оцінки за неї в профілі учня' : ''))}">👤</span>` : ''} <a class="folder-link" href="#/folder/${st.id}" title="Папка учня — документи з його комп'ютера">📂</a></td>
        ${J.lessons.map(l => { const c = J.cells[st.id][l.id]; const S = STATES[c.state]; const g = (J.grades[st.id]?.[l.id] || []);
          return `<td class="cell ${S.cls}" data-s="${st.id}" data-l="${l.id}" title="${esc(S.label)}${c.total ? ` · самостійно ${c.self}, у групі ${c.group} з ${c.total}` : ''}">${S.icon}${c.home ? '<sup>🏠</sup>' : ''}${c.files?.length ? '<sup title="Є файли">📎</sup>' : ''}${J.notes?.[st.id]?.[l.id] ? `<sup class="note-mark" title="${esc(J.notes[st.id][l.id].text)}">📝</sup>` : ''}${g.length ? `<b class="g">${g.map(x => esc(x.value)).join(',')}</b>` : ''}</td>`; }).join('')}
        <td class="muted">${st.driver}/${st.seated}</td><td><b>${gr.length ? (gr.reduce((a, b) => a + b, 0) / gr.length).toFixed(1) : ''}</b></td></tr>`; }).join('')}</tbody>
    </table></div>
    <p class="hint">Клікніть клітинку, щоб побачити деталі (кроки, скриншот, самооцінку), підтвердити вміння, поставити оцінку чи записати 📝 нотатку.</p>`, '#/journal');
  $('#cls').onchange = e => { location.hash = '#/journal/' + e.target.value; };
  $$('.cell', main).forEach(td => td.onclick = () => {
    const st = J.students.find(s => s.id === +td.dataset.s), l = J.lessons.find(x => x.id === +td.dataset.l);
    cellDialog(st, l, J.cells[st.id][l.id], J.grades[st.id]?.[l.id] || [], render, J.cls.id, J.notes?.[st.id]?.[l.id], n => {
      J.notes ||= {}; (J.notes[st.id] ||= {})[l.id] = n || undefined;
      td.querySelectorAll('.note-mark').forEach(x => x.replaceWith());
      if (n) td.insertAdjacentHTML('beforeend', `<sup class="note-mark" title="${esc(n.text)}">📝</sup>`);
    });
  });
  $('#nzx').onclick = () => nzExportDialog(J);
  $('#csv').onclick = () => {
    const rows = [['Учень', ...J.lessons.map(l => l.title), 'За клавіатурою']];
    J.students.forEach(st => rows.push([st.name, ...J.lessons.map(l => { const c = J.cells[st.id][l.id]; return STATES[c.state].label + ((J.grades[st.id]?.[l.id] || []).length ? ' / ' + J.grades[st.id][l.id].map(g => g.value).join(',') : ''); }), `${st.driver}/${st.seated}`]));
    const csv = '﻿' + rows.map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(';')).join('\n');
    const name = asciiName(`zhurnal-${J.cls.name}.csv`);
    if (window.InfoKlasApp?.saveFile) { InfoKlasApp.saveFile(name, 'text/csv', btoa(String.fromCharCode(...new TextEncoder().encode(csv)))); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
}

// ---------- Оцінки для НЗ: той самий порядок учнів, що в НЗ (за алфавітом), копіювання стовпця ----------
// Назва файлу латиницею: браузери не завжди зберігають кириличні назви для завантажень з blob
const TR = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia' };
const asciiName = s => String(s).split('').map(c => { const l = c.toLowerCase(); return l in TR ? (c === l ? TR[l] : TR[l].replace(/^./, x => x.toUpperCase())) : c; }).join('').replace(/[^\w.-]+/g, '-');
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
}
function nzExportDialog(J) {
  const students = [...J.students].sort((a, b) => a.name.localeCompare(b.name, 'uk', { sensitivity: 'base' }));
  const lessonDate = lid => { const s = J.sessions.filter(x => x.lesson_id === lid && x.status !== 'cancelled').map(x => x.date).sort(); return s.length ? s[s.length - 1] : null; };
  const kinds = [...new Set(Object.values(J.grades).flatMap(o => Object.values(o).flat()).map(g => g.kind))];
  const lessons = J.lessons.filter(l => students.some(st => (J.grades[st.id]?.[l.id] || []).length));
  if (!lessons.length) return toast('У журналі цього класу ще немає оцінок', 'info');
  const m = modal(`<h3>📤 Оцінки для НЗ — ${esc(J.cls.name)}</h3>
    <p class="muted">Учні — у тому ж порядку, що в журналі НЗ (за алфавітом). Скопіюйте стовпець і вставте в таблицю (Excel / Google Таблиці) або в розширення <a href="https://informatik.pp.ua/proekty/nz-uroki/" target="_blank" rel="noopener">НЗ-Уроки</a>, яке переносить оцінки з таблиці в НЗ.</p>
    <div class="row wrap">
      <label class="inline">Урок <select id="nzl">${lessons.map(l => `<option value="${l.id}">${lessonDate(l.id) ? fmtDate(lessonDate(l.id)).slice(0, 5) + ' · ' : ''}${esc(l.title)}</option>`).join('')}</select></label>
      <label class="inline">Вид <select id="nzk"><option value="">усі</option>${kinds.map(k => `<option>${esc(k)}</option>`).join('')}</select></label>
      <label class="inline">Якщо кілька <select id="nzm"><option value="last">остання</option><option value="avg">середня</option><option value="all">усі через кому</option></select></label>
    </div>
    <div id="nzt"></div>
    <div class="row wrap"><button class="btn primary" id="nzc1">📋 Копіювати стовпець оцінок</button><button class="btn" id="nzc2">📋 Копіювати з іменами</button><button class="btn ghost" id="nzcsv">⬇ Усі уроки (Excel/CSV)</button></div>`, { wide: true });
  const pick = (gs, mode) => {
    const nums = gs.map(g => g.value);
    if (!nums.length) return '';
    if (mode === 'all') return nums.join(', ');
    if (mode === 'avg') { const v = nums.map(parseFloat).filter(x => !isNaN(x)); return v.length ? String(Math.round(v.reduce((a, b) => a + b, 0) / v.length)) : nums.at(-1); }
    return nums.at(-1);
  };
  const values = (lid, kind, mode) => students.map(st => pick((J.grades[st.id]?.[lid] || []).filter(g => !kind || g.kind === kind).sort((a, b) => a.id - b.id), mode));
  const cur = () => values(+$('#nzl', m.el).value, $('#nzk', m.el).value, $('#nzm', m.el).value);
  const draw = () => {
    const v = cur();
    $('#nzt', m.el).innerHTML = `<table class="tbl compact nz-table"><thead><tr><th>№</th><th>Учень</th><th>Оцінка</th></tr></thead><tbody>
      ${students.map((st, i) => `<tr><td>${i + 1}</td><td>${esc(st.name)}</td><td><b>${esc(v[i])}</b></td></tr>`).join('')}</tbody></table>
      <p class="hint">Порожня клітинка — оцінки немає (у стовпці лишиться порожній рядок, щоб не збився порядок).</p>`;
  };
  ['#nzl', '#nzk', '#nzm'].forEach(s => $(s, m.el).onchange = draw); draw();
  $('#nzc1', m.el).onclick = async () => toast(await copyText(cur().join('\n')) ? `Скопійовано ${students.length} рядків — вставте в стовпець навпроти першого учня` : 'Не вдалося скопіювати', 'ok', 5000);
  $('#nzc2', m.el).onclick = async () => { const v = cur(); toast(await copyText(students.map((st, i) => `${st.name}\t${v[i]}`).join('\n')) ? 'Скопійовано таблицю «Учень ⇥ Оцінка»' : 'Не вдалося скопіювати', 'ok'); };
  $('#nzcsv', m.el).onclick = () => {
    const kind = $('#nzk', m.el).value, mode = $('#nzm', m.el).value;
    const head = ['№', 'Учень', ...lessons.map(l => `${lessonDate(l.id) ? fmtDate(lessonDate(l.id)).slice(0, 5) + ' ' : ''}${l.title}`)];
    const cols = lessons.map(l => values(l.id, kind, mode));
    const rows = [head, ...students.map((st, i) => [i + 1, st.name, ...cols.map(c => c[i])])];
    const csv = '\ufeff' + rows.map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const name = asciiName(`ocinky-nz-${J.cls.name}.csv`);
    if (window.InfoKlasApp?.saveFile) return InfoKlasApp.saveFile(name, 'text/csv', btoa(String.fromCharCode(...new TextEncoder().encode(csv))));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
}

// ---------- 📝 Нотатки вчителя: на кожного учня на кожен урок (учень їх не бачить) ----------
const NOTE_TAGS = ['👍 працює самостійно', '🤝 допомагає іншим', '💡 цікаве рішення', '❓ потребує допомоги', '🐢 не встигає', '😶 відволікається', '⌨️ проблеми з ПК'];
function noteBox(note) {
  return `<div class="note-box"><h4>📝 Нотатки вчителя <small class="muted">— бачите лише ви</small></h4>
    <div class="note-tags">${NOTE_TAGS.map(t => `<button type="button" class="btn sm ghost" data-ntag="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <textarea class="note-ta" rows="4" placeholder="Що вдається, що ні, спостереження, що перевірити наступного разу…">${esc(note?.text || '')}</textarea>
    <small class="muted note-st">${note?.updated_at ? 'Збережено ' + fmtDate(note.updated_at, true) : 'Зберігається автоматично'}</small></div>`;
}
function bindNote(root, student_id, lesson_id, onSaved) {
  const ta = $('.note-ta', root), st = $('.note-st', root);
  if (!ta) return;
  let last = ta.value, timer = null;
  const save = async () => {
    clearTimeout(timer);
    if (ta.value === last) return;
    const text = ta.value; st.textContent = 'Зберігаю…';
    try {
      const r = await put('/notes', { student_id, lesson_id, text });
      last = text; st.textContent = r.updated_at ? 'Збережено ' + fmtDate(r.updated_at, true) : 'Нотатку видалено';
      onSaved?.(text.trim() ? { text, updated_at: r.updated_at } : null);
    } catch { st.textContent = '⚠️ Не збережено — перевірте зв\'язок'; }
  };
  ta.oninput = () => { st.textContent = '…'; clearTimeout(timer); timer = setTimeout(save, 800); };
  ta.onblur = save;
  $$('[data-ntag]', root).forEach(b => b.onclick = () => {
    const d = new Date(), line = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${b.dataset.ntag}`;
    ta.value = ta.value.trim() ? ta.value.replace(/\s*$/, '') + '\n' + line : line;
    ta.focus(); save();
  });
  root.__saveNote = save;
}

function cellDialog(st, l, c, grades, after, classId, note, onNote) {
  c = c || { state: 'none', total: 0, self: 0, group: 0 };
  const sa = c.self_assess ? Object.entries(c.self_assess) : [];
  const m = modal(`<h3>${esc(st.name)} — ${esc(l.title)}</h3>
    <p><span class="st ${STATES[c.state].cls}">${STATES[c.state].icon}</span> ${STATES[c.state].label}</p>
    ${c.total ? `<p>Кроки: ✋ самостійно <b>${c.self}</b>, 👥 у групі <b>${c.group}</b> з ${c.total}${c.home ? ` · 🏠 вдома: ${c.home}` : ''}</p>` : ''}
    ${c.finished_at ? `<p>Здано: ${fmtDate(c.finished_at, true)}</p>` : ''}
    ${c.files?.length ? `<p><b>Файли роботи:</b></p>${filesHtml(c.files)}` : ''}
    <p><a class="btn sm" href="#/folder/${st.id}/${l.id}">📂 Відкрити папку учня (цей урок)</a></p>
    ${c.screenshot ? `<img src="${esc(c.screenshot)}" class="shot-prev">` : ''}
    ${classId ? `<p><a href="/api/lessons/${l.id}/results.zip?class_id=${classId}">⬇ Роботи всього класу з цього уроку (ZIP)</a></p>` : ''}
    ${sa.length ? `<p><b>Самооцінка:</b></p><ul>${sa.map(([k, v]) => `<li>${['🔴', '🟡', '🟢'][v]} ${esc(k)}</li>`).join('')}</ul>` : ''}
    ${c.reflection ? `<p><b>Рефлексія:</b> «${esc(c.reflection)}»</p>` : ''}
    <h4>Підтвердження вміння</h4>
    <div class="row"><button class="btn ${c.mastery === 1 ? 'primary' : ''}" data-m="1">⭐ Вміє</button><button class="btn ${c.mastery === 0 ? 'primary' : ''}" data-m="0">⚠️ Не вміє</button><button class="btn ghost" data-m="">скинути</button></div>
    <h4>Оцінки</h4>
    ${grades.map(g => `<div class="grade-row"><span class="grade">${esc(g.value)}</span> ${esc(g.kind)} <small class="muted">${esc(g.comment)}</small> <button class="btn sm ghost" data-dg="${g.id}">🗑</button></div>`).join('')}
    <div class="row wrap"><select id="gv">${Array.from({ length: 12 }, (_, i) => `<option>${12 - i}</option>`).join('')}<option>н/а</option></select>
      <select id="gk"><option>Практична робота</option><option>Домашня робота</option><option>Тематична</option><option>Усна відповідь</option></select>
      <input id="gc" placeholder="Коментар для учня (що добре, що покращити)"><button class="btn primary" id="ag">Поставити</button></div>
    ${noteBox(note)}`, { onClose: () => m.el.__saveNote?.() });
  bindNote(m.el, st.id, l.id, onNote);
  $$('[data-m]', m.el).forEach(b => b.onclick = async () => { await put('/mastery', { student_id: st.id, lesson_id: l.id, mastery: b.dataset.m === '' ? null : +b.dataset.m }); m.close(); after(); });
  $$('[data-dg]', m.el).forEach(b => b.onclick = async () => { await del('/grades/' + b.dataset.dg); m.close(); after(); });
  $('#ag', m.el).onclick = async () => { await api('/grades', { body: { student_id: st.id, lesson_id: l.id, value: $('#gv', m.el).value, kind: $('#gk', m.el).value, comment: $('#gc', m.el).value } }); toast('Оцінку виставлено, учневі надіслано сповіщення'); m.close(); after(); };
}

// =====================================================================
// Здані роботи, ДЗ
// =====================================================================
async function submissionsPage() {
  const list = await api('/submissions');
  const main = shellFn(`<h1>📨 Здані роботи</h1>
    <div class="subs">${list.map(s => `<div class="card sub ${s.seen ? '' : 'new'}" data-id="${s.id}">
      ${s.file && /\.(png|jpe?g|webp)$/i.test(s.file) ? `<img src="${esc(s.file)}" class="thumb-big">` : s.file ? `<a href="${esc(s.file)}" target="_blank">📎 файл</a>` : ''}
      <div><b>${esc(s.group_names.length > 1 ? s.group_names.join(', ') : s.name)}</b> · ${esc(s.class_name)}<br>
      ${s.kind === 'homework' ? '🏠 ДЗ' : '✅ Практична'}: ${esc(s.lesson_title || '')} <small class="muted">${fmtDate(s.created_at, true)}</small>
      ${s.text ? `<div class="small">«${esc(s.text)}»</div>` : ''}${s.files?.length ? `<div class="small">📎 ${s.files.length} файл(и)</div>` : ''}</div></div>`).join('') || '<p class="muted">Поки порожньо</p>'}</div>`, '#/submissions');
  $$('.sub', main).forEach(el => el.onclick = async () => {
    const s = list.find(x => x.id === +el.dataset.id);
    await put(`/submissions/${s.id}/seen`, {}); el.classList.remove('new');
    const m = modal(`<h3>${esc(s.name)} — ${esc(s.lesson_title || '')}</h3>
      ${s.hw_text ? `<div class="quote">${md(s.hw_text)}</div>` : ''}
      ${s.file && /\.(png|jpe?g|webp)$/i.test(s.file) ? `<img src="${esc(s.file)}" class="shot-full">` : s.file ? `<a class="btn" href="${esc(s.file)}" target="_blank">📎 Відкрити файл</a>` : ''}
      ${filesHtml(s.files)}
      ${s.text ? `<p>«${esc(s.text)}»</p>` : ''}
      ${s.group_names.length > 1 ? `<p class="muted">Група: ${esc(s.group_names.join(', '))}</p>` : ''}
      <div class="row wrap"><select id="gv">${Array.from({ length: 12 }, (_, i) => `<option>${12 - i}</option>`).join('')}</select>
      <input id="gc" placeholder="Коментар"><button class="btn primary" id="ag">Поставити оцінку ${esc(s.name.split(' ')[0])}</button></div>`, { wide: true });
    $('#ag', m.el).onclick = async () => { await api('/grades', { body: { student_id: s.student_id, lesson_id: s.lesson_id, value: $('#gv', m.el).value, kind: s.kind === 'homework' ? 'Домашня робота' : 'Практична робота', comment: $('#gc', m.el).value } }); toast('Оцінку виставлено'); m.close(); };
  });
}

async function homeworkPage() {
  const [list, classes] = await Promise.all([api('/homework'), api('/classes')]);
  const main = shellFn(`<div class="page-head"><h1>🏠 Домашні завдання</h1><button class="btn primary" id="add">+ Задати</button></div>
    <table class="tbl"><thead><tr><th>Клас</th><th>Урок</th><th>Завдання</th><th>Термін</th><th>Здали</th><th></th></tr></thead><tbody>
    ${list.map(h => `<tr><td>${esc(h.class_name)}</td><td>${esc(h.lesson_title || '')}</td><td>${md(h.text)}</td><td>${h.due ? fmtDate(h.due) : ''}</td><td>${h.submitted}</td><td><button class="btn sm ghost" data-del="${h.id}">🗑</button></td></tr>`).join('')}</tbody></table>`, '#/homework');
  $$('[data-del]', main).forEach(b => b.onclick = async () => { if (confirm('Видалити?')) { await del('/homework/' + b.dataset.del); render(); } });
  $('#add').onclick = async () => {
    const m = modal(`<h3>Задати домашнє завдання</h3>
      <label>Клас<select id="hc">${classes.map(c => `<option value="${c.id}" data-course="${c.course_id}">${esc(c.name)}</option>`).join('')}</select></label>
      <label>Урок<select id="hl"></select></label>
      <label>Завдання<textarea id="ht" rows="4"></textarea></label>
      <label>Здати до<input type="date" id="hd"></label>
      <button class="btn primary" id="ok">Задати</button>`);
    let lessons = [];
    const loadL = async () => {
      const cid = $('#hc', m.el).selectedOptions[0]?.dataset.course;
      const c = cid && cid !== 'null' ? await api('/courses/' + cid) : { units: [] };
      lessons = c.units.flatMap(u => u.lessons);
      $('#hl', m.el).innerHTML = '<option value="">—</option>' + c.units.map(u => `<optgroup label="${esc(u.title)}">${u.lessons.map(l => `<option value="${l.id}">${esc(l.title)}</option>`).join('')}</optgroup>`).join('');
    };
    richEditor($('#ht', m.el));
    $('#hc', m.el).onchange = loadL; await loadL();
    $('#hl', m.el).onchange = async e => { if (e.target.value && !$('#ht', m.el).value) { const l = await api('/lessons/' + e.target.value); $('#ht', m.el).value = l.homework || ''; } };
    const d = new Date(); d.setDate(d.getDate() + 7); $('#hd', m.el).value = isoDate(d);
    $('#ok', m.el).onclick = async () => { await api('/homework', { body: { class_id: +$('#hc', m.el).value, lesson_id: +$('#hl', m.el).value || null, text: $('#ht', m.el).value, due: $('#hd', m.el).value } }); m.close(); render(); };
  };
}

// =====================================================================
// Комп'ютери (кіоск) та налаштування
// =====================================================================
async function devicesPage() {
  const [devs, codes, logins, KI, tvs] = await Promise.all([api('/devices'), api('/unlock-codes'), api('/logins'), api('/kiosk-installer'), api('/tvs')]);
  const kv = KI.installer?.version, outdated = devs.filter(d => kv && (!d.kiosk_version || cmpVer(d.kiosk_version, kv) < 0));
  const isLocal = /^(localhost|127\.)/.test(location.hostname);
  const origins = [...new Set([...(isLocal ? [] : [location.origin]), ...KI.addresses, ...(isLocal ? [location.origin] : [])])];
  const main = shellFn(`
    <div class="page-head"><h1>🔒 Комп'ютери класу (Lockdown)</h1>
      <div class="row"><button class="btn" id="lockall">🔒 Заблокувати всі</button><button class="btn" id="unlockall">🔓 Розблокувати всі</button><button class="btn" id="exitall">⏏ Закрити кіоск на всіх</button></div></div>
    <section class="card enroll" id="enroll"><h3>⚡ Автоматичне встановлення кіоску на ПК учнів</h3>
      <p class="muted">Один файл <code>install-kiosk.bat</code> на флешці встановлює й реєструє кіоск на будь-якому ПК з Windows 10/11 за 2–3 хвилини — без GitHub і без вікна налаштування.</p>
      <ol class="enroll-steps">
        <li><b>Інсталятор кіоску на сервері:</b>
          ${KI.installer ? `<span class="ok-text">✓ ${esc(KI.installer.name)}</span> <small class="muted">${fmtSize(KI.installer.size)} · ${fmtDate(KI.installer.uploaded_at, true)}</small>` : '<span class="warn-text">ще не завантажено</span>'}
          ${kv ? `<b>версія ${esc(kv)}</b>` : ''} <span id="kgh"></span>
          <label class="btn sm">⬆ ${KI.installer ? 'Замінити' : 'Завантажити'} <code>InfoKlas Kiosk Setup …exe</code><input type="file" accept=".exe" hidden id="kinst"></label>
          <div class="hint">Файл з GitHub → Actions → «Збірка кіоску» → Artifacts → <i>infoklas-kiosk-windows</i> (розпакуйте ZIP).</div></li>
        <li><b>Адреса сервера для учнівських ПК:</b>
          <input id="korigin" list="korigins" value="${esc(origins[0] || location.origin)}"><datalist id="korigins">${origins.map(o => `<option value="${esc(o)}">`).join('')}</datalist>
          ${isLocal ? '<div class="hint">Ви відкрили систему як localhost — учнівським ПК потрібна мережева адреса сервера (запропоновано автоматично).</div>' : ''}</li>
        <li><b>Для кого встановити кіоск на ПК:</b>
          <div class="pw-modes">
            <label class="switch"><input type="radio" name="kfor" value="student" checked> Окремий обліковий запис учня (рекомендовано) — назва:</label>
            <input id="kname" type="text" autocomplete="off" value="uchen" maxlength="20" placeholder="uchen">
            <label class="switch"><input type="radio" name="kfor" value="all"> Усі користувачі ПК, крім адміністраторів</label>
          </div>
          <div class="hint" id="kforhint">Запис учня створюється на кожному ПК без прав адміністратора; кіоск стартує лише в ньому, інших записів (вчителів) це не стосується. Назва — до 20 символів: літери, цифри, пробіл, <code>. - _</code>.</div></li>
        <li class="kstudent"><b>Пароль облікового запису <code class="kn">uchen</code></b> (знатимете лише ви):
          <div class="pw-modes">
            <label class="switch"><input type="radio" name="kpwm" value="same" checked> Однаковий для всіх ПК — вказую зараз:</label>
            <input id="kpw" type="text" autocomplete="off" placeholder="пароль запису учня">
            <label class="switch"><input type="radio" name="kpwm" value="manual"> Вводити вручну на кожному ПК (скрипт попросить пароль двічі)</label>
          </div>
          <div class="hint">Однаковий пароль не записується у файл і посилання: сервер передає його скрипту, лише поки діє ключ (8 год), потім забуває.</div>
          <label class="switch"><input type="checkbox" id="kauto"> після ввімкнення ПК одразу входить в <code class="kn">uchen</code> (автовхід)</label></li>
        <li><button class="btn primary" id="kgen" ${KI.installer && KI.setup_script ? '' : 'disabled'}>🔑 Створити файл встановлення (діє 8 год)</button>
          ${KI.setup_script ? '' : '<div class="warn-text">На сервері немає kiosk/windows/setup-student.ps1 — оновіть сервер.</div>'}</li>
      </ol>
      <div id="kout"></div>
    </section>
    <section class="card"><h3>▶ Запуск кіоску</h3>
      <p><b>Автоматично:</b> в обліковому записі учня (типово <code>uchen</code>, або в усіх записах без прав адміністратора — як обрали при встановленні) кіоск стартує сам (заблокованим), розблоковується, коли ви натискаєте «▶ Почати урок», і знову блокується після «🏁 Завершити урок».</p>
      <p class="muted"><b>Вручну (запасний варіант):</b> Veyon → виділіть комп'ютери → <b>«Запустити програму»</b> і вставте команду:</p>
      <p>Windows: <code>"C:\\Program Files\\InfoKlas Kiosk\\InfoKlas Kiosk.exe" --open</code></p>
      <p>Linux Mint: <code>infoklas-kiosk --open</code></p>
      <p class="hint"><code>--open</code> — учні одразу бачать вхід. Без нього кіоск стартує заблокованим, і ви розблоковуєте ПК звідси чи з уроку. Після «Завершити урок» кіоски закриваються самі (вимикається в ⚙️).</p></section>
    <section class="card">
      <h3>Одноразовий код розблокування</h3>
      <p class="muted">Після перезавантаження ПК кіоск-клієнт блокує екран. Учень не може його обійти — розблокувати можна лише кодом від вчителя або кнопкою тут.</p>
      <div class="row"><button class="btn primary" id="gen">🔑 Код розблокування</button><button class="btn ghost" id="genx">🛠 Код сервісного виходу з кіоску</button></div>
      <div id="code"></div>
      <details><summary>Останні коди</summary><table class="tbl compact">${codes.map(c => `<tr><td><code>${c.code}</code></td><td>${c.kind === 'exit' ? 'вихід' : 'розблок.'}</td><td>${c.used_at ? '✓ ' + esc(c.used_by) + ' ' + fmtDate(c.used_at, true) : new Date(c.expires_at) < new Date() ? 'прострочений' : 'діє'}</td></tr>`).join('')}</table></details>
    </section>
    <section class="card" id="software"><h3>🧹 Заборонені програми, встановлені на ПК</h3><p class="muted">Завантаження…</p></section>
    <section class="card"><h3>Зареєстровані ПК</h3>
      ${kv && outdated.length ? `<div class="upd-new"><p>🆕 Кіоск <b>${esc(kv)}</b> є на сервері, а на ${outdated.length} ПК — старіша версія.</p>
        <div class="row"><button class="btn primary" id="kupd">⬆ Оновити кіоск до ${esc(kv)} на всіх ПК</button></div>
        <p class="hint">Кожен ПК оновиться протягом ~5 хв (кіоск закриється на хвилину й запуститься знову). Потрібна служба оновлення на ПК — вона ставиться разом з кіоском, починаючи з цієї версії ІнфоКлас; на ПК, підготовлених раніше, один раз повторіть встановлення (install-kiosk.bat).</p></div>` : ''}
      <table class="tbl"><thead><tr><th>ПК</th><th>Ім'я комп'ютера</th><th>Стан</th><th>Зв'язок</th><th>Кіоск</th><th></th></tr></thead><tbody>
      ${devs.map(d => `<tr><td><b>ПК ${d.computer_no}</b></td><td><code class="host-big">${esc(d.name || '—')}</code></td><td>${!d.online ? '— не запущено' : d.locked ? '🔒 заблокований' : '🔓 відкритий'}</td>
        <td>${d.online ? '🟢 онлайн' : '⚪ ' + (d.last_seen ? fmtDate(d.last_seen, true) : '—')}</td>
        <td>${d.kiosk_version ? esc(d.kiosk_version) : '<span class="muted">—</span>'}${d.update_state ? ` <small class="${/помилка/.test(d.update_state) ? 'warn-text' : 'muted'}">⬆ ${esc(d.update_state)}</small>` : kv && d.kiosk_version && cmpVer(d.kiosk_version, kv) < 0 ? ' <small class="warn-text">застаріла</small>' : ''}</td>
        <td class="row-actions"><button class="btn sm" data-cmd="lock" data-id="${d.id}">🔒</button><button class="btn sm" data-cmd="unlock" data-id="${d.id}">🔓</button><button class="btn sm" data-cmd="exit" data-id="${d.id}" title="Закрити кіоск">⏏</button>
        <button class="btn sm" data-procs="${d.id}" data-pcno="${d.computer_no}" ${d.online ? '' : 'disabled'} title="Програми, запущені на цьому ПК">📋 Процеси</button>
        <button class="btn sm" data-soft="${d.id}" data-pcno="${d.computer_no}" title="Програми, встановлені на цьому ПК">💿 Програми</button>
        <button class="btn sm ghost" data-off="${d.id}" title="Код, що працює без інтернету">📴 офлайн-код</button><button class="btn sm ghost" data-deld="${d.id}">🗑</button></td></tr>`).join('') || '<tr><td colspan=6 class="muted">Ще немає. Встановіть кіоск-клієнт на ПК (див. README → «Кіоск»).</td></tr>'}
      </tbody></table></section>
    <section class="card" id="tvs"><h3>📺 Телевізори класу</h3>
      <p class="muted">Смарт-телевізор показує те саме, що й учні: <b>📽 Презентацію</b> (з перегортанням сторінок), відео зі звуком і <b>📺 Мій екран</b>. Між показами — годинник, клас і тема уроку.</p>
      <table class="tbl"><thead><tr><th>Назва</th><th>Зв'язок</th><th></th></tr></thead><tbody>
      ${tvs.map(t => `<tr><td><b>📺 ${esc(t.name)}</b></td><td>${t.online ? '🟢 онлайн' : '⚪ ' + (t.last_seen ? fmtDate(t.last_seen, true) : '—')}</td>
        <td class="row-actions"><button class="btn sm ghost" data-tvren="${t.id}" data-name="${esc(t.name)}">✏️</button><button class="btn sm ghost" data-tvdel="${t.id}">🗑</button></td></tr>`).join('') || '<tr><td colspan=3 class="muted">Ще немає.</td></tr>'}
      </tbody></table>
      <div class="row"><button class="btn primary" id="tvadd">➕ Підключити телевізор</button></div>
      <details><summary>Як підключити</summary><ol>
        <li><b>Android TV / Google TV:</b> встановіть додаток <b>«ІнфоКлас ТВ»</b> (APK з GitHub → Actions → «Додаток вчителя (APK)» → <i>infoklas-tv-apk</i>), відкрийте його й введіть адресу сервера: <code>${esc(origins[0] || location.origin)}</code></li>
        <li><b>Інший смарт-ТВ (Samsung, LG…)</b> — відкрийте в його браузері <code>${esc(origins[0] || location.origin)}/tv</code></li>
        <li>На екрані телевізора з'явиться <b>код із 6 цифр</b> — натисніть «➕ Підключити телевізор» і введіть його.</li>
      </ol><p class="hint">Телевізор має бути в тій самій мережі, що й сервер. Учнівські дані телевізор не бачить — лише матеріали, які ви показуєте.</p></details>
    </section>
    <section class="card"><h3>Журнал входів учнів</h3>
      <table class="tbl compact"><thead><tr><th>Час</th><th>Учень</th><th>Клас</th><th>Звідки</th><th>Клієнт</th></tr></thead><tbody>
      ${logins.slice(0, 100).map(l => `<tr><td>${fmtDate(l.at, true)}</td><td><a href="#/student/${l.user_id}">${esc(l.name)}</a></td><td>${esc(l.class_name || '')}</td><td>${l.place === 'home' ? '🏠 поза класом' : '🏫 ПК ' + l.computer_no + (l.host ? ' · ' + esc(l.host) : '')}</td><td class="muted">${esc(l.client)} ${esc(l.ip || '')}</td></tr>`).join('')}</tbody></table></section>`, '#/devices');
  softwareCard($('#software'));
  $$('[data-soft]').forEach(b => b.onclick = () => deviceSoftwareDialog(b.dataset.soft, b.dataset.pcno).catch(e => toast(e.message, 'err')));
  // ---- оновлення кіоску ----
  api('/system/update').then(u => {
    const k = u.kiosk?.latest, el = $('#kgh'); if (!el || !k?.exe) return;
    if (!kv || cmpVer(k.version, kv) > 0) {
      el.innerHTML = `<button class="btn sm primary" id="kfetch">⬇ Нова версія ${esc(k.version)} з GitHub</button>`;
      $('#kfetch').onclick = async () => {
        if (!confirm(`Завантажити на сервер кіоск версії ${k.version}${kv ? ` (зараз ${kv})` : ''}?\nПісля цього можна оновити кіоск на всіх ПК.`)) return;
        el.innerHTML = '<span class="muted">⏳ Завантаження з GitHub (~80 МБ)…</span>';
        try { await api('/kiosk-installer/fetch', { body: {} }); toast(`Кіоск ${k.version} завантажено на сервер`); render(); } catch (e) { el.innerHTML = `<span class="warn-text">${esc(e.message)}</span>`; }
      };
    } else el.innerHTML = '<small class="ok-text">✓ найновіша</small>';
  }).catch(() => {});
  $('#kupd')?.addEventListener('click', async () => {
    if (!confirm(`Оновити кіоск до версії ${kv} на ${outdated.length} ПК?\n\nНа кожному ПК кіоск закриється приблизно на хвилину й запуститься знову. Краще робити між уроками.`)) return;
    const r = await api('/devices/update', { body: {} }); toast(`Оновлення до ${r.version} заплановано на ${r.queued} ПК — протягом ~5 хв`, 'ok', 6000); render();
  });
  // ---- автоматичне встановлення ----
  $('#kinst').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    toast(`Завантаження ${f.name} (${fmtSize(f.size)})…`, 'info', 8000);
    const fd = new FormData(); fd.append('file', f);
    await api('/kiosk-installer', { body: fd }); toast('Інсталятор збережено на сервері'); render();
  };
  $$('input[name=kpwm]').forEach(r => r.onchange = () => { $('#kpw').disabled = $('input[name=kpwm]:checked').value !== 'same'; });
  const kforUpd = () => {
    const all = $('input[name=kfor]:checked').value === 'all';
    $('#kname').disabled = all; $$('.kstudent').forEach(e => e.hidden = all);
    $$('.kn').forEach(e => e.textContent = $('#kname').value.trim() || 'uchen');
    $('#kforhint').innerHTML = all
      ? 'Кіоск стартує в <b>кожному</b> обліковому записі без прав адміністратора (і в нових записах цього ПК); обмеження (Диспетчер задач, cmd, Панель керування) отримають усі такі записи. Адміністратори працюють як звичайно. Окремий запис учня не створюється, пароль не потрібен.'
      : 'Запис учня створюється на кожному ПК без прав адміністратора; кіоск стартує лише в ньому, інших записів (вчителів) це не стосується. Назва — до 20 символів: літери, цифри, пробіл, <code>. - _</code>.';
  };
  $$('input[name=kfor]').forEach(r => r.onchange = kforUpd); $('#kname').oninput = kforUpd;
  $('#kgen').onclick = async () => {
    const origin = $('#korigin').value.trim().replace(/\/+$/, '');
    const kfor = $('input[name=kfor]:checked').value, kname = $('#kname').value.trim() || 'uchen';
    if (kfor === 'student' && (kname.length > 20 || !/^[\p{L}\p{Nd}._ -]+$/u.test(kname) || kname.endsWith('.'))) { $('#kname').focus(); return toast('Назва облікового запису: до 20 символів — літери, цифри, пробіл, крапка, дефіс, підкреслення', 'err'); }
    const pwMode = kfor === 'all' ? 'manual' : $('input[name=kpwm]:checked').value;
    const pw = pwMode === 'same' ? $('#kpw').value : '';
    if (!/^https?:\/\/[^/]+$/.test(origin)) return toast('Вкажіть адресу сервера, напр. http://192.168.1.10:3000', 'err');
    if (pwMode === 'same' && !pw) { $('#kpw').focus(); return toast(`Вкажіть пароль для ${kname} або оберіть «Вводити вручну на кожному ПК»`, 'err'); }
    if (/["\r\n]/.test(pw)) return toast('Пароль не може містити лапки "', 'err');
    const auto = kfor === 'student' && $('#kauto').checked;
    const t = await api('/enroll-tokens', { body: { hours: 8, autologin: auto, pw_mode: pwMode, student_password: pw, kiosk_for: kfor, student_name: kname } });
    const args = auto ? '-AutoLogin' : '';
    const ps = `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $f=Join-Path $env:TEMP 'infoklas-install.ps1'; Invoke-WebRequest -UseBasicParsing '${origin}/kiosk/install.ps1?t=${t.token}' -OutFile $f; & $f ${args}`.trim();
    const bat = ['@echo off',
      'rem InfoKlas - install kiosk on a student PC (Windows 10/11).',
      'rem Right-click this file -> "Run as administrator".',
      'net session >nul 2>&1',
      'if errorlevel 1 (',
      '  powershell -NoProfile -Command "Start-Process -FilePath \'%~f0\' -Verb RunAs"',
      '  exit /b',
      ')',
      'chcp 65001 >nul',
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/%/g, '%%')}"`,
      'echo.', 'pause', ''].join('\r\n');
    const save = () => {
      if (window.InfoKlasApp?.saveFile) return InfoKlasApp.saveFile('install-kiosk.bat', 'application/octet-stream', btoa(unescape(encodeURIComponent(bat))));
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bat], { type: 'application/octet-stream' })); a.download = 'install-kiosk.bat'; a.click();
    };
    save();
    $('#kout').innerHTML = `<div class="enroll-out">
      <p class="ok-text">✓ Файл <b>install-kiosk.bat</b> завантажено. Ключ діє до ${fmtDate(t.expires_at, true)}.</p>
      <div class="short-link"><div>🔗 <b>Без флешки:</b> на учнівському ПК відкрийте в браузері</div>
        <code class="big-link">${esc(origin)}/k/${t.code}</code>
        <div class="hint">— скачається той самий install-kiosk.bat. Браузер може попередити про тип файлу — «Зберегти»/«Залишити».</div></div>
      <p>${t.kiosk_for === 'all' ? '👥 Кіоск — для <b>усіх користувачів</b> ПК, крім адміністраторів.' : `👤 Кіоск — в обліковому записі учня <code>${esc(t.student_name)}</code>.`}
        ${t.kiosk_for === 'all' ? '' : t.pw_mode === 'same' ? `🔑 Пароль <code>${esc(t.student_name)}</code>: <b>однаковий для всіх ПК</b> — скрипт візьме його з сервера сам (поки діє ключ).` : `⌨️ Пароль <code>${esc(t.student_name)}</code>: <b>вручну</b> — скрипт попросить ввести його двічі на кожному ПК.`}</p>
      <button class="btn" id="kagain">⬇ Завантажити ще раз</button>
      <h4>На кожному учнівському ПК</h4>
      <ol><li>Завантажте <b>install-kiosk.bat</b> за посиланням вище (або скопіюйте з флешки).</li>
        <li>Правою кнопкою → <b>«Запуск від імені адміністратора»</b> (якщо Windows попередить — «Докладніше» → «Усе одно запустити»).</li>
        <li>Підтвердіть <b>номер ПК</b> (Enter — номер з імені комп'ютера)${t.kiosk_for === 'all' || t.pw_mode === 'same' ? '' : `, введіть <b>пароль ${esc(t.student_name)}</b> двічі`} і зачекайте 2–3 хв до напису «ГОТОВО».</li>
        <li>Перезавантажте ПК — він з'явиться в таблиці нижче.</li></ol>
      <details><summary>Або команда для PowerShell (від імені адміністратора)</summary>
        <pre class="cmd">Set-ExecutionPolicy -Scope Process Bypass -Force; ${esc(ps)}</pre></details>
      </div>`;
    $('#kagain').onclick = save;
  };
  const gen = async kind => {
    const r = await api('/unlock-codes', { body: { kind } });
    $('#code').innerHTML = `<div class="pw-big">${r.code}</div><p class="muted">${kind === 'exit' ? 'Закриває кіоск (обслуговування ПК).' : 'Розблоковує один ПК.'} Одноразовий, діє до ${fmtDate(r.expires_at, true)}.</p>`;
  };
  $('#gen').onclick = () => gen('unlock'); $('#genx').onclick = () => gen('exit');
  $('#lockall').onclick = async () => { await api('/devices/command', { body: { cmd: 'lock' } }); toast('Заблоковано'); render(); };
  $('#exitall').onclick = async () => { if (!confirm('Закрити кіоск на всіх комп\'ютерах?')) return; await api('/devices/command', { body: { cmd: 'exit' } }); toast('Кіоски закриваються'); setTimeout(render, 1500); };
  $('#unlockall').onclick = async () => { await api('/devices/command', { body: { cmd: 'unlock' } }); toast('Розблоковано'); render(); };
  $$('[data-cmd]', main).forEach(b => b.onclick = async () => { await api('/devices/command', { body: { cmd: b.dataset.cmd, ids: [+b.dataset.id] } }); render(); });
  $$('[data-procs]', main).forEach(b => b.onclick = () => processDialog(+b.dataset.procs, b.dataset.pcno));
  $$('[data-off]', main).forEach(b => b.onclick = async () => { const r = await api(`/devices/${b.dataset.off}/offline-code`, { body: {} }); modal(`<h3>Офлайн-код для ПК ${r.computer_no}</h3><div class="pw-big">${r.code}</div><p class="muted">Працює навіть без інтернету, один раз.</p>`); });
  $$('[data-deld]', main).forEach(b => b.onclick = async () => { if (confirm('Видалити пристрій? Кіоск треба буде зареєструвати знову.')) { await del('/devices/' + b.dataset.deld); render(); } });
  $('#tvadd').onclick = () => {
    const m = modal(`<h3>📺 Підключити телевізор</h3>
      <p>Введіть код, який показує телевізор (додаток «ІнфоКлас ТВ» або сторінка <code>/tv</code>).</p>
      <label>Код з екрана<input id="tvcode" inputmode="numeric" autocomplete="off" maxlength="7" placeholder="123 456" class="pw-big-input"></label>
      <label>Назва<input id="tvname" placeholder="Напр.: ТВ біля дошки" maxlength="60"></label>
      <div class="row"><button class="btn primary" id="tvgo">Підключити</button></div>`);
    $('#tvcode', m.el).focus();
    $('#tvgo', m.el).onclick = async () => {
      const r = await api('/tv/claim', { body: { code: $('#tvcode', m.el).value, name: $('#tvname', m.el).value } });
      m.close(); toast(`📺 «${r.name}» підключено`, 'ok'); render();
    };
  };
  $$('[data-tvren]', main).forEach(b => b.onclick = async () => { const n = prompt('Назва телевізора', b.dataset.name); if (n) { await api('/tvs/' + b.dataset.tvren, { method: 'PUT', body: { name: n } }); render(); } });
  $$('[data-tvdel]', main).forEach(b => b.onclick = async () => { if (confirm('Відключити телевізор? Щоб підключити знову, знадобиться новий код.')) { await del('/tvs/' + b.dataset.tvdel); render(); } });
  const redraw = debounce(() => { if (location.hash === '#/devices' && !document.querySelector('.modal-bg')) render(); }, 800), redrawSoft = debounce(() => softwareCard($('#software')), 500);
  onLeave(listen('live', e => (e.detail.ev === 'software:changed' ? redrawSoft : redraw)()));
}

const cmpVer = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
// ---------- 🔄 Оновлення: сервер (з GitHub однією кнопкою) ----------
const shortDate = d => d ? new Date(d).toLocaleDateString('uk-UA') : '';
async function updateCard(box, fresh) {
  let u; try { u = await api('/system/update' + (fresh ? '?fresh=1' : '')); } catch (e) { box.innerHTML = `<h3>🔄 Оновлення ІнфоКлас</h3><p class="warn-text">${esc(e.message)}</p>`; return; }
  const S = u.server, L = S.latest;
  const cur = `<b>${esc(S.version)}</b>${S.installed ? ` <small class="muted">від ${shortDate(S.installed.date)}</small>` : ''}`;
  const newer = L && !S.up_to_date;
  box.innerHTML = `<h3>🔄 Оновлення ІнфоКлас</h3>
    <p>Встановлена версія сервера: ${cur}</p>
    ${S.error ? `<p class="warn-text">Не вдалося перевірити оновлення: ${esc(S.error)}</p>` : ''}
    ${newer ? `<div class="upd-new"><p>🆕 <b>Доступна нова версія ${esc(L.version || '')}</b> <small class="muted">від ${shortDate(L.date)}</small>. Оновити?</p>
        ${S.changes?.length ? `<details><summary>Що нового (${S.behind} змін)</summary><ul class="small">${S.changes.map(c => `<li>${esc(c.message)} <span class="muted">${shortDate(c.date)}</span></li>`).join('')}</ul></details>` : `<p class="small muted">${esc(L.message)}</p>`}
        ${S.can_update ? `<div class="row"><button class="btn primary" id="upd-go">⬆ Оновити до версії ${esc(L.version || '')}</button></div>
          <p class="hint">Займає 2–5 хвилин. Учні, вчитель і кіоски на цей час втратять зв'язок — краще оновлювати між уроками. Дані, пароль і налаштування зберігаються, перед оновленням робиться резервна копія бази.</p>`
          : '<p class="hint">Цей сервер працює не на Windows — оновіть вручну: <code>git pull && npm ci --omit=dev</code> і перезапустіть службу.</p>'}</div>`
      : L ? '<p class="ok-text">✓ У вас найновіша версія.</p>' : ''}
    ${u.status?.state === 'failed' ? `<div class="warn-text">⚠️ Останнє оновлення не вдалося: ${esc(u.status.message || '')}</div>${u.log ? `<details><summary>Журнал оновлення</summary><pre class="cmd small">${esc(u.log)}</pre></details>` : ''}` : ''}
    <label class="switch"><input type="checkbox" id="upd-auto" ${u.auto_update ? 'checked' : ''}> <b>Автооновлення</b> — система сама встановлює нові версії сервера й кіосків</label>
    <p class="hint">${u.auto_update ? 'Сервер оновлюється сам увечері (після 17:00), коли немає уроку; кіоски — коли немає уроку або при наступному ввімкненні ПК.' : 'Вимкнено: коли з\'явиться нова версія, ви отримаєте сповіщення з її номером і питанням, чи оновлювати.'}</p>
    <div class="row"><button class="btn sm ghost" id="upd-chk">🔍 Перевірити зараз</button><a class="btn sm ghost" href="#/devices">💻 Оновлення кіосків — «Комп'ютери»</a></div>`;
  $('#upd-chk', box).onclick = () => { box.querySelector('p').textContent = 'Перевірка…'; updateCard(box, true); };
  $('#upd-auto', box).onchange = async e => { await put('/system/auto-update', { on: e.target.checked }); toast(e.target.checked ? 'Автооновлення увімкнено' : 'Автооновлення вимкнено — питатиму перед оновленням'); updateCard(box); };
  $('#upd-go', box)?.addEventListener('click', async () => {
    if (!confirm(`Оновити ІнфоКлас з версії ${S.version} до версії ${L.version || 'нової'}?\n\nНа 2–5 хвилин сервер буде недоступний (учні й кіоски перепідключаться самі).`)) return;
    await api('/system/update', { body: {} });
    const m = modal(`<h3>⬆ Оновлення до версії ${esc(L.version || '')}</h3><p id="upd-st">Завантаження нової версії з GitHub…</p><p class="hint">Не закривайте сторінку. Сервер перезапуститься сам.</p>`);
    const t0 = Date.now(); let wentDown = false;
    const tick = async () => {
      let r = null; try { r = await (await fetch('/api/system/ping', { cache: 'no-store' })).json(); } catch { wentDown = true; }
      const st = $('#upd-st', m.el); if (!st) return;
      if (!r) st.textContent = 'Встановлення… сервер перезапускається.';
      else if (r.rev === L.sha) { st.innerHTML = `<b class="ok-text">✓ Оновлено до версії ${esc(L.version || '')}.</b> Сторінка перезавантажиться…`; return setTimeout(() => location.reload(), 2000); }
      else if (Date.now() - t0 > 12 * 60000) { st.innerHTML = '<span class="warn-text">Оновлення триває надто довго.</span> Перевірте журнал у цьому розділі.'; return; }
      else if (wentDown) { try { const u2 = await api('/system/update'); if (u2.status?.state === 'failed') { m.close(); updateCard(box); return toast('Оновлення не вдалося — див. журнал', 'err', 8000); } } catch {} }
      setTimeout(tick, 4000);
    };
    setTimeout(tick, 5000);
  });
}

async function settingsPage() {
  const s = await api('/settings');
  const main = shellFn(`<h1>⚙️ Налаштування</h1>
    <p class="row wrap"><a class="btn" href="#/guide/admin">🛠 Довідка адміністратора</a><a class="btn" href="#/guide/teacher">👩‍🏫 Довідка вчителя</a></p>
    <section class="card upd-card" id="upd"><h3>🔄 Оновлення ІнфоКлас</h3><p class="muted">Перевірка нової версії…</p></section>
    <section class="card"><h3>Комп'ютерний клас</h3>
      <label>Кількість комп'ютерів (лише підказка — система питає щоразу, коли ви починаєте урок)<input type="number" id="pcs" min="1" max="60" value="${s.computers}"></label>
      <label>Заборонені програми (кіоск закриває їх під час уроку; по одній назві процесу в рядку; Windows — <code>chrome.exe</code>, Linux — <code>chrome</code>, <code>firefox</code>)<textarea id="ba" rows="6" class="mono">${esc(s.blocked_apps.join('\n'))}</textarea></label>
      <div class="row wrap"><input id="fa-name" placeholder="Назва гри чи програми, напр. Roblox або телеграм"><button class="btn" id="fa-find" type="button">🔎 Знайти й заборонити</button></div>
      <p class="hint">Сервер сам знайде в інтернеті назву файлу .exe і сайти програми, а ви підтвердите, що заборонити.</p>
      <label>🧰 Програми для практичних робіт — кнопки в кіоску учня (показуються лише встановлені на ПК).
        <small class="muted">Формат рядка: <code>Назва | команда Windows; запасна | команда Linux</code>. Команда — назва .exe або повний шлях, далі параметри. Очистіть поле й збережіть — повернеться стандартний список.</small>
        <textarea id="apps" rows="8" class="mono">${esc(s.apps_text)}</textarea></label>
      <div class="row wrap find-row"><input id="ap-name" placeholder="Назва програми, напр. GIMP або пайтон"><button class="btn" id="ap-find" type="button">🔎 Знайти й додати до списку</button></div>
      <label>🤖 ШІ-сервіси — кнопки для учнів, коли ШІ на уроці дозволено.
        <small class="muted">Формат рядка: <code>Назва | https://адреса</code>. Порожнє поле + «Зберегти» — стандартний список.</small>
        <textarea id="aisvc" rows="4" class="mono">${esc(s.ai_services_text)}</textarea></label>
      <div class="row wrap find-row"><input id="ais-name" placeholder="Назва сервісу, напр. Perplexity, або адреса сайту"><button class="btn" id="ais-find" type="button">🔎 Знайти й додати до списку</button></div>
      <label>🎮 Заборонені сайти — ігри, онлайн-ігри, ігрові платформи, сайти розробників ігор. Кіоск не відкриває їх у своїх вікнах.
        <small class="muted">По одному сайту в рядку (<code>roblox.com</code> блокує й усі його піддомени; <code>yandex.ru/games</code> — лише цей розділ). Рядки з <code>#</code> — коментарі. Порожнє поле + «Зберегти» — стандартний список.</small>
        <textarea id="sites" rows="8" class="mono">${esc(s.sites_text)}</textarea></label>
      <div class="row wrap"><input id="site-add" placeholder="Додати сайт, напр. https://www.example-games.com"><button class="btn" id="site-addb" type="button">+ Додати до списку</button></div>
      <label>Термін дії одноразового коду, хв<input type="number" id="ttl" value="${s.unlock_ttl}"></label>
      <label class="switch"><input type="checkbox" id="uos" ${s.unlock_on_start ? 'checked' : ''}> Розблоковувати кіоски, коли я натискаю «▶ Почати урок»</label><br><br>
      <label class="switch"><input type="checkbox" id="cke" ${s.close_kiosk_on_end ? 'checked' : ''}> Після «🏁 Завершити урок»: кіоск з автозапуску (обліковий запис учня) <b>блокується</b>, запущений вручну через Veyon — <b>закривається</b></label><br><br>
      ${soundSwitch()}<br><br>
      <button class="btn primary" id="sv">Зберегти</button></section>
    <section class="card" id="guard"><h3>🛡 Оновлюваний список небажаних сайтів</h3><p class="muted">Завантаження…</p></section>
    <section class="card"><h3>Номер цього комп'ютера (для входу з браузера без кіоску)</h3>
      <p class="muted">Відкрийте цю сторінку на кожному учнівському ПК один раз і вкажіть номер. Тоді система знатиме, хто за яким комп'ютером.</p>
      <div class="row"><input id="pcno" type="number" placeholder="напр. 5" value="${esc(localStorage.getItem('pcNo') || '')}"><button class="btn" id="svpc">Зберегти для цього браузера</button><button class="btn ghost" id="clpc">Це не класний ПК</button></div></section>
    ${window.InfoKlasApp ? `<section class="card"><h3>📱 Додаток</h3><p>Сервер: <code>${esc(InfoKlasApp.server())}</code></p>
      <div class="row wrap"><button class="btn" id="app-srv">✏️ Змінити адресу сервера</button><button class="btn ghost" id="app-rl">🔄 Перезавантажити</button></div></section>` : ''}
    <section class="card"><h3>Пароль вчителя</h3>
      <div class="row wrap"><input type="password" id="op" placeholder="Старий пароль"><input type="password" id="np" placeholder="Новий пароль"><button class="btn" id="cp">Змінити</button></div></section>`, '#/settings');
  bindSound(main);
  $('#sv').onclick = async () => { await put('/settings', { computers: +$('#pcs').value, blocked_apps: $('#ba').value.split('\n'), unlock_ttl: +$('#ttl').value, close_kiosk_on_end: $('#cke').checked, unlock_on_start: $('#uos').checked, apps_text: $('#apps').value, ai_services_text: $('#aisvc').value, sites_text: $('#sites').value }); toast('Збережено'); };
  guardCard($('#guard'));
  // Додане одразу збережено на сервері — дописуємо і в поля, щоб «Зберегти» його не стерло
  const findApp = () => findAppDialog($('#fa-name').value.trim(), x => {
    const put1 = (el, l) => { if (l.length) { el.value = el.value.trimEnd() + '\n' + l.join('\n'); el.scrollTop = el.scrollHeight; } };
    put1($('#ba'), x.apps); put1($('#sites'), x.sites); $('#fa-name').value = ''; guardCard($('#guard'));
  });
  // Те саме для програм практичних робіт і ШІ-сервісів: рядок з такою назвою замінюємо, новий — дописуємо
  for (const [id, kind, ta] of [['ap', 'apps', '#apps'], ['ais', 'ai', '#aisvc']]) {
    const inp = $(`#${id}-name`), open = () => addAppDialog(kind, inp.value.trim(), ch => {
      const el = $(ta), key = l => l.split('|')[0].replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase(), lines = el.value.trimEnd().split('\n');
      for (const c of ch) { const i = kind === 'apps' ? lines.findIndex(l => key(l) === key(c.line)) : -1; if (i < 0) lines.push(c.line); else lines[i] = c.line; }
      el.value = lines.join('\n').trimStart(); el.scrollTop = el.scrollHeight; inp.value = '';
    });
    $(`#${id}-find`).onclick = open; inp.onkeydown = e => { if (e.key === 'Enter') open(); };
  }
  $('#fa-find').onclick = findApp;
  $('#fa-name').onkeydown = e => { if (e.key === 'Enter') findApp(); };
  $('#site-addb').onclick = () => {
    const v = $('#site-add').value.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
    if (!/^[a-z0-9.-]+\.[a-z0-9-]+(\/.*)?$/.test(v)) return toast('Вкажіть адресу сайту, напр. example.com', 'err');
    const ta = $('#sites');
    if (ta.value.split('\n').some(l => l.trim().toLowerCase() === v)) return toast('Цей сайт уже в списку', 'info');
    ta.value = ta.value.replace(/\s*$/, '') + '\n' + v; ta.scrollTop = ta.scrollHeight; $('#site-add').value = '';
    toast(v + ' додано — натисніть «Зберегти»');
  };
  $('#svpc').onclick = () => { localStorage.setItem('pcNo', $('#pcno').value); toast('Цей браузер тепер — ПК ' + $('#pcno').value); };
  $('#clpc').onclick = () => { localStorage.removeItem('pcNo'); $('#pcno').value = ''; toast('Номер ПК очищено'); };
  $('#app-srv')?.addEventListener('click', () => InfoKlasApp.changeServer());
  updateCard($('#upd'));
  $('#app-rl')?.addEventListener('click', () => InfoKlasApp.reload());
  $('#cp').onclick = async () => { await api('/me/password', { body: { old: $('#op').value, password: $('#np').value } }); toast('Пароль змінено'); };
}
