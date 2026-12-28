// Встановлені програми на ПК класу: звірка із забороненими, видалення (сторінка «Комп'ютери»)
import { api, put, $, $$, esc, toast, modal, fmtDate } from './core.js';

const busy = async (btn, text, fn) => {
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = text;
  try { return await fn(); } catch (e) { toast(e.message, 'err', 6000); } finally { btn.disabled = false; btn.innerHTML = old; }
};
const WHERE = { file: 'завантажений файл', store: 'Microsoft Store', flatpak: 'Flatpak' };
const place = i => i.scope === 'machine' ? 'для всіх користувачів' : WHERE[i.kind] || 'у профілі учня';
const pcs = l => [...new Set(l)].sort((a, b) => a - b);

export async function softwareCard(box) {
  if (!box) return;
  let d; try { d = await api('/software'); } catch (e) { box.innerHTML = `<h3>🧹 Встановлені програми</h3><p class="warn-text">${esc(e.message)}</p>`; return; }
  if (!box.isConnected) return;
  const opened = new Set($$('details[open]', box).map(x => x.dataset.k));
  const ready = d.pcs.filter(p => p.ready), old = d.pcs.filter(p => p.online && !p.ready), never = d.pcs.filter(p => !p.software_at), errs = d.pcs.filter(p => p.software_error), admins = d.pcs.filter(p => p.software_admin);
  const noService = new Set(d.pcs.filter(p => !p.service_at).map(p => p.id));
  const group = (g, kind) => {
    const user = g.items.filter(i => i.scope === 'user'), sys = g.items.filter(i => i.scope === 'machine'), todo = g.items.filter(i => !i.wanted), wait = g.items.filter(i => i.wanted);
    const line = l => l.length ? `<div>${place(l[0])}: ${pcs(l.map(i => i.pc)).map(n => `<span class="chip">ПК ${n}</span>`).join(' ')}</div>` : '';
    const kinds = [...new Set(user.map(i => i.kind))].map(k => user.filter(i => i.kind === k));
    const err = g.items.filter(i => i.error);
    return `<div class="sw-row"><div class="sw-main"><b>${esc(g.title)}</b>${g.items.some(i => i.autostart) ? ' <span class="chip warn" title="Запускається сама разом з Windows">⚡ в автозапуску</span>' : ''}
      ${kinds.map(line).join('')}${line(sys)}
      ${wait.length ? `<div class="muted">⏳ Видаляється: ПК ${pcs(wait.map(i => i.pc)).join(', ')}${wait.some(i => i.scope === 'machine') ? ' — служба на ПК зробить це протягом 5 хв' : ''}${wait.some(i => i.scope === 'machine' && noService.has(i.device_id)) ? '. <span class="warn-text">На деяких ПК служба ще не виходила на зв\'язок</span>' : ''} <button class="btn sm ghost" data-swc="${wait.map(i => i.id)}">Скасувати</button></div>` : ''}
      ${err.map(i => `<div class="warn-text">ПК ${i.pc}: ${esc(i.error)}</div>`).join('')}</div>
      <div class="row-actions">${todo.length ? `<button class="btn sm" data-swr="${todo.map(i => i.id)}" data-t="${esc(g.title)}" data-n="${pcs(todo.map(i => i.pc)).join(', ')}">🗑 Видалити</button>` : ''}
      ${kind === 'fresh' && g.items[0].exe ? `<button class="btn sm" data-swb="${esc(g.items[0].exe)}">🚫 Заборонити</button>` : ''}
      <button class="btn sm ghost" data-swa="${esc(g.title)}" title="Не вважати забороненою і не видаляти на жодному ПК">✓ Дозволити</button></div></div>`;
  };
  const fold = (k, title, body) => `<details data-k="${k}" ${opened.has(k) ? 'open' : ''}><summary>${title}</summary>${body}</details>`;
  box.innerHTML = `<h3>🧹 Заборонені програми, встановлені на ПК</h3>
    <p class="muted">Після ввімкнення ПК (і далі щочверть години) кіоск звіряє встановлені програми з вашим списком <a href="#/settings">заборонених</a>. Перевіряються й програми з Microsoft Store, автозапуск і файли ігор, які учень просто завантажив.</p>
    ${!d.pcs.length ? '<p class="muted">Ще немає зареєстрованих ПК.</p>' : d.forbidden.length ? `<div class="sw-list">${d.forbidden.map(g => group(g)).join('')}</div>` : `<p class="${never.length === d.pcs.length ? 'muted' : 'ok-text'}">${never.length === d.pcs.length ? 'Жодного ПК ще не перевірено.' : '✅ На перевірених ПК заборонених програм немає.'}</p>`}
    ${old.length ? `<p class="warn-text">Потрібен кіоск 1.9.0 або новіший: ПК ${old.map(p => p.computer_no).join(', ')}. Оновіть його нижче, у «Зареєстрованих ПК».</p>` : ''}
    ${never.length && never.length < d.pcs.length ? `<p class="muted">Ще не перевірено: ПК ${never.map(p => p.computer_no).join(', ')}.</p>` : ''}
    ${errs.map(p => `<p class="warn-text">ПК ${p.computer_no}: перевірка не вдалася — ${esc(p.software_error)}</p>`).join('')}
    ${admins.length ? `<p class="warn-text">ПК ${admins.map(p => p.computer_no).join(', ')}: кіоск працює в записі адміністратора — там нічого не видаляється автоматично.</p>` : ''}
    <div class="row wrap"><button class="btn primary" id="sw-scan" ${ready.length ? '' : 'disabled'}>🔍 Перевірити зараз</button></div>
    <h4>Сервісний режим</h4>
    <label class="switch"><input type="checkbox" id="sw-auto" ${d.auto ? 'checked' : ''}> <span><b>Автоматично видаляти заборонені програми</b>, які учень встановив у свій профіль</span></label>
    <label class="switch"><input type="checkbox" id="sw-new" ${d.auto_new ? 'checked' : ''} ${d.auto ? '' : 'disabled'}> <span>Видаляти також <b>будь-яку іншу нову</b> програму, яку учень встановить сам</span></label>
    <p class="hint">Програми «для всіх користувачів» без пароля адміністратора учень встановити не може, тому їх видаляєте лише ви — кнопкою. Програми для практичних робіт і Microsoft автоматично не видаляються.</p>
    ${d.fresh.length ? fold('fresh', `🆕 Нові програми, які встановили учні (${d.fresh.length})`, `<div class="sw-list">${d.fresh.map(g => group(g, 'fresh')).join('')}</div>`) : ''}
    ${d.browsers.length ? fold('br', `🌐 Браузери для всіх користувачів (${d.browsers.length})`, `<p class="hint">Їх встановив адміністратор. Кіоск і так закриває їх під час уроку, тож видаляти не обов'язково.</p><div class="sw-list">${d.browsers.map(g => group(g)).join('')}</div>`) : ''}
    ${d.allowed.length ? fold('ok', `✓ Дозволені винятки (${d.allowed.length})`, `<div class="row wrap">${d.allowed.map(a => `<span class="chip">${esc(a)} <button class="btn sm ghost" data-swx="${esc(a)}" title="Прибрати виняток">✕</button></span>`).join('')}</div>`) : ''}
    ${d.log.length ? fold('log', 'Журнал видалень', `<table class="tbl compact">${d.log.map(l => `<tr><td>${fmtDate(l.at, true)}</td><td>ПК ${l.computer_no}</td><td>${esc(l.name)}</td><td>${l.ok ? '<span class="ok-text">✓ видалено</span>' : `<span class="warn-text">${esc(l.error)}</span>`}</td><td class="muted">${l.who === 'auto' ? 'автоматично' : 'вчитель'}</td></tr>`).join('')}</table>`) : ''}`;
  const again = () => softwareCard(box), ids = b => String(b).split(',').map(Number);
  $('#sw-scan', box).onclick = e => busy(e.currentTarget, '⏳ Перевіряю ПК…', async () => { const r = await api('/software/scan', { body: {} }); toast(`Перевірено ПК: ${r.ok} з ${r.asked}`, r.ok === r.asked ? 'ok' : 'err'); again(); });
  const save = async () => { await put('/software', { auto: $('#sw-auto', box).checked, auto_new: $('#sw-new', box).checked }); again(); };
  $('#sw-auto', box).onchange = e => {
    const n = d.forbidden.reduce((s, g) => s + g.items.filter(i => i.scope === 'user').length, 0);
    if (e.target.checked && n && !confirm(`Увімкнути автоматичне видалення?\n\nУже зараз буде видалено знайдене у профілях учнів (${n}):\n${d.forbidden.filter(g => g.items.some(i => i.scope === 'user')).map(g => '• ' + g.title).join('\n')}`)) { e.target.checked = false; return; }
    save();
  };
  $('#sw-new', box).onchange = e => { if (e.target.checked && !confirm('Видаляти будь-яку нову програму, яку учень встановить у свій профіль?\n\nПотрібні програми дозволяйте кнопкою «✓ Дозволити».')) { e.target.checked = false; return; } save(); };
  $$('[data-swr]', box).forEach(b => b.onclick = async () => {
    if (!confirm(`Видалити «${b.dataset.t}» на ПК ${b.dataset.n}?\n\nНа вимкнених ПК програму буде видалено після ввімкнення.`)) return;
    const r = await api('/software/remove', { body: { ids: ids(b.dataset.swr) } }); toast(r.machine ? 'Заплановано — протягом 5 хв' : 'Видаляю…'); again();
  });
  $$('[data-swc]', box).forEach(b => b.onclick = async () => { await api('/software/cancel', { body: { ids: ids(b.dataset.swc) } }); again(); });
  $$('[data-swa]', box).forEach(b => b.onclick = async () => { await api('/software/allow', { body: { title: b.dataset.swa } }); toast(`«${b.dataset.swa}» дозволено`); again(); });
  $$('[data-swx]', box).forEach(b => b.onclick = async () => { await api('/software/allow', { body: { title: b.dataset.swx, on: false } }); again(); });
  $$('[data-swb]', box).forEach(b => b.onclick = async () => { try { await api('/guard/block', { body: { apps: [b.dataset.swb], title: b.dataset.swb } }); toast(`${b.dataset.swb} — у списку заборонених`); again(); } catch (e) { toast(e.message, 'err', 6000); } });
}
export async function deviceSoftwareDialog(id, no) {
  const d = await api(`/devices/${id}/software`);
  const m = modal(`<h3>💿 Програми на ПК ${esc(no)}</h3>${d.software_at ? `<p class="muted">Перевірено ${fmtDate(d.software_at, true)} · програм: ${d.items.length}</p><input id="ds-q" placeholder="Пошук програми"><div id="ds-l" class="sw-scroll"></div>` : '<p>Цей ПК ще не надсилав список програм. Потрібен кіоск 1.9.0 або новіший; список з\'явиться невдовзі після його запуску.</p>'}`, { wide: true });
  if (!d.software_at) return;
  const draw = () => {
    const q = $('#ds-q', m.el).value.trim().toLowerCase();
    $('#ds-l', m.el).innerHTML = `<table class="tbl compact"><thead><tr><th>Програма</th><th>Версія</th><th>Де</th><th></th></tr></thead><tbody>${d.items.filter(i => (i.name + ' ' + i.publisher + ' ' + i.exe).toLowerCase().includes(q)).sort((a, b) => b.forbidden - a.forbidden || b.fresh - a.fresh).map(i => `<tr><td title="${esc(i.path || '')}"><b>${esc(i.name)}</b> <small class="muted">${esc(i.publisher || '')}</small>${i.forbidden ? ' <small class="warn-text">заборонена</small>' : i.fresh ? ' <small class="warn-text">нова</small>' : ''}${i.autostart ? ' <small class="muted">⚡ автозапуск</small>' : ''}</td><td class="small">${esc(i.version || '')}</td><td class="small">${place(i)}</td>
      <td>${i.fixed ? '' : i.wanted ? '⏳' : `<button class="btn sm ghost" data-ds="${i.id}" data-n="${esc(i.name)}">🗑</button>`}</td></tr>`).join('')}</tbody></table>`;
    $$('[data-ds]', m.el).forEach(b => b.onclick = async () => {
      if (!confirm(`Видалити «${b.dataset.n}» на ПК ${no}?`)) return;
      const r = await api('/software/remove', { body: { ids: [+b.dataset.ds] } }); toast(r.machine ? 'Заплановано — протягом 5 хв' : 'Видаляю…');
      d.items.find(i => i.id === +b.dataset.ds).wanted = 'teacher'; draw();
    });
  };
  $('#ds-q', m.el).oninput = draw; draw();
}
