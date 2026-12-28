// Захист класу: оновлюваний список сайтів, заборона програми за назвою, диспетчер завдань ПК учня
import { api, put, del, $, $$, esc, toast, modal, fmtDate } from './core.js';

const num = n => Number(n).toLocaleString('uk-UA');
const busy = async (btn, text, fn) => {
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = text;
  try { return await fn(); } catch (e) { toast(e.message, 'err', 6000); } finally { btn.disabled = false; btn.innerHTML = old; }
};

// ---------- Картка в налаштуваннях ----------
export async function guardCard(box) {
  if (!box) return;
  let g; try { g = await api('/guard'); } catch (e) { box.innerHTML = `<h3>🛡 Оновлюваний список сайтів</h3><p class="warn-text">${esc(e.message)}</p>`; return; }
  const total = g.cats.reduce((n, c) => n + c.added, 0);
  box.innerHTML = `<h3>🛡 Оновлюваний список небажаних сайтів</h3>
    <p class="muted">Сервер порівнює відкриті списки з інтернету з вашим і показує, що нового знайшлося. Додаються лише ті сайти, які ви підтвердите.</p>
    <p>Додано зі списків: <b>${num(total)}</b> · ваш власний список: <b>${num(g.own)}</b> · остання перевірка: <b>${g.checked_at ? fmtDate(g.checked_at, true) : 'ще не було'}</b></p>
    <div class="g-cats">${g.cats.map(c => `<div><span>${c.icon} ${esc(c.name)}</span><span><b>${num(c.added)}</b>${c.added ? ` <button class="btn sm ghost" data-gdrop="${c.id}" title="Прибрати всі сайти цієї групи">✕ Прибрати</button>` : ''}</span></div>`).join('')}</div>
    <div class="row wrap"><button class="btn primary" id="g-chk">🔍 Перевірити нові сайти</button><button class="btn ghost" id="g-all">Показати й відхилені раніше</button></div>
    <label class="switch"><input type="checkbox" id="g-auto" ${g.auto ? 'checked' : ''}> Перевіряти раз на тиждень і питати мене, чи додати нові</label>
    <div class="row wrap"><input id="g-u" placeholder="Чи заблоковано сайт? напр. roblox.com"><button class="btn" id="g-test">Перевірити</button></div><div id="g-res"></div>`;
  const check = (btn, all) => busy(btn, '⏳ Перевіряю списки…', async () => { report(await api('/guard/check', { body: { all } }), () => guardCard(box)); });
  $('#g-chk', box).onclick = e => check(e.currentTarget, false);
  $('#g-all', box).onclick = e => check(e.currentTarget, true);
  $('#g-auto', box).onchange = async e => { await put('/guard', { auto: e.target.checked }); toast(e.target.checked ? 'Питатиму раз на тиждень' : 'Автоматичну перевірку вимкнено'); };
  $$('[data-gdrop]', box).forEach(b => b.onclick = async () => {
    if (!confirm('Прибрати всі сайти цієї групи із заборонених?\nПовернути їх можна кнопкою «Показати й відхилені раніше».')) return;
    await del('/guard/cat/' + b.dataset.gdrop); guardCard(box);
  });
  const test = async () => {
    const u = $('#g-u', box).value.trim(); if (!u) return;
    const r = await api('/guard/site?u=' + encodeURIComponent(u)), out = $('#g-res', box);
    if (!r.blocked) { out.innerHTML = `<p>✅ <b>${esc(r.site)}</b> не заблоковано.</p>`; return; }
    out.innerHTML = `<p>🚫 <b>${esc(r.site)}</b> заблоковано записом <code>${esc(r.by)}</code> ${r.source === 'text' ? '— це ваш список «🎮 Заборонені сайти» вище, приберіть рядок там.' : `(${esc(r.cat || 'список')}) <button class="btn sm" id="g-ok">Дозволити</button>`}</p>`;
    $('#g-ok', out)?.addEventListener('click', async () => { await api('/guard/allow', { body: { site: r.by } }); toast(r.by + ' дозволено'); await guardCard(box); });
  };
  $('#g-test', box).onclick = test;
  $('#g-u', box).onkeydown = e => { if (e.key === 'Enter') test(); };
}

// Звіт: скільки нових сайтів знайдено — і питання, чи додати
const LIMIT = 300;
function report(r, done) {
  const err = r.errors.length ? `<p class="warn-text">⚠️ Не вдалося перевірити: ${esc(r.errors.join('; '))}</p>` : '';
  if (!r.total) { modal(`<h3>✅ Нових сайтів не знайдено</h3><p>Усе зі списків уже заблоковано або відхилено вами раніше.</p>${err}`); done(); return; }
  const off = new Set(), m = modal(`<h3>🛡 Знайдено нових потенційно небезпечних сайтів: ${num(r.total)}</h3>
    <p>Додати їх до заборонених? Зніміть позначку з групи або окремого сайту, якщо він потрібен.</p>${err}
    ${r.cats.filter(c => c.count).map(c => `<div class="g-cat"><label class="switch"><input type="checkbox" data-gc="${c.id}" checked> ${c.icon} <b>${esc(c.name)}</b> — ${num(c.count)}</label>
      <details data-gd="${c.id}"><summary>Переглянути сайти</summary><input placeholder="Пошук у цій групі" class="g-q"><div class="g-list"></div></details></div>`).join('')}
    <div class="row wrap"><button class="btn primary" id="g-add"></button><button class="btn ghost" id="g-no">Не додавати жодного</button></div>
    <p class="hint">Сайти, які ви не додасте, більше не пропонуватимуться. Закриєте вікно (✕) — спитаю іншого разу.</p>`, { wide: true });
  const on = () => $$('[data-gc]', m.el).filter(x => x.checked).map(x => x.dataset.gc);
  const count = () => {
    const ids = on(), n = r.cats.filter(c => ids.includes(c.id)).reduce((s, c) => s + c.domains.filter(d => !off.has(d)).length, 0);
    $('#g-add', m.el).textContent = `✔ Додати ${num(n)}`; $('#g-add', m.el).disabled = !n;
  };
  $$('[data-gc]', m.el).forEach(x => x.onchange = count);
  $$('[data-gd]', m.el).forEach(d => {
    const c = r.cats.find(x => x.id === d.dataset.gd), list = $('.g-list', d), q = $('.g-q', d);
    const draw = () => {
      const f = c.domains.filter(x => x.includes(q.value.trim().toLowerCase()));
      list.innerHTML = f.slice(0, LIMIT).map(x => `<label><input type="checkbox" value="${esc(x)}" ${off.has(x) ? '' : 'checked'}> ${esc(x)}</label>`).join('') + (f.length > LIMIT ? `<p class="hint">…ще ${num(f.length - LIMIT)}. Скористайтеся пошуком.</p>` : '') || '<p class="muted">Немає</p>';
    };
    d.ontoggle = () => { if (d.open) draw(); };
    q.oninput = draw;
    list.onchange = e => { if (e.target.checked) off.delete(e.target.value); else off.add(e.target.value); count(); };
  });
  const send = add => async e => {
    await busy(e.currentTarget, '⏳ Зберігаю…', async () => {
      const x = await api('/guard/decide', { body: { at: r.at, add, except: [...off] } });
      m.close(); toast(x.added ? `Додано сайтів: ${num(x.added)}` : 'Нічого не додано'); done();
    });
  };
  $('#g-add', m.el).onclick = e => send(on())(e);
  $('#g-no', m.el).onclick = send([]);
  count();
}

// ---------- Заборонити програму чи гру за назвою ----------
export function findAppDialog(query, done) {
  const m = modal(`<h3>🔎 Заборонити програму чи гру за назвою</h3>
    <div class="row wrap"><input id="fa-q" placeholder="напр. Roblox, майнкрафт, Telegram" value="${esc(query || '')}"><button class="btn primary" id="fa-go">Знайти</button></div>
    <div id="fa-r"></div>`, { wide: true });
  const box = $('#fa-r', m.el), q = $('#fa-q', m.el);
  const go = () => busy($('#fa-go', m.el), '⏳ Шукаю…', async () => {
    const r = await api('/guard/find-app?q=' + encodeURIComponent(q.value)); draw(r);
  });
  $('#fa-go', m.el).onclick = go; q.onkeydown = e => { if (e.key === 'Enter') go(); };
  function draw(r) {
    const err = r.errors.length ? `<p class="warn-text">⚠️ ${esc(r.errors.join('; '))}</p>` : '';
    if (!r.results.length) {
      box.innerHTML = `${err}<p>Не знайдено програми «${esc(r.query)}». Спробуйте повну назву англійською. Або запустіть програму на ПК і заборонте її з вікна <b>📋 Процеси</b> на сторінці «Комп'ютери»: там видно точну назву файлу.</p>`; return;
    }
    const any = r.results.some(o => o.exact);
    box.innerHTML = `${err}<p>Знайдено варіантів: <b>${r.results.length}</b>. Позначте, що заборонити.</p>` + r.results.map((o, i) => {
      const main = any ? o.exact && i === r.results.findIndex(x => x.exact) : false;
      const box1 = (kind, v, warn) => `<label><input type="checkbox" data-k="${kind}" value="${esc(v)}" ${main && !warn ? 'checked' : ''}> <code>${esc(v)}</code>${warn ? ' <small class="warn-text" title="Так називаються файли різних програм">⚠️ цю назву мають і інші програми</small>' : ''}</label>`;
      return `<details class="g-cat" ${main || (!any && i === 0) ? 'open' : ''}><summary><b>${esc(o.name)}</b> <small class="muted">${esc(o.source)}</small></summary>
        ${o.apps.length ? `<div class="g-sub">Файли програми</div><div class="g-list">${o.apps.map(a => box1('app', a.name, a.warn)).join('')}</div>` : ''}
        ${o.sites.length ? `<div class="g-sub">Сайти</div><div class="g-list">${o.sites.map(s => box1('site', s)).join('')}</div>` : ''}</details>`;
    }).join('') + '<div class="row"><button class="btn primary" id="fa-add"></button></div>';
    const sel = k => [...new Set($$(`[data-k="${k}"]:checked`, box).map(x => x.value))];
    const count = () => { const a = sel('app').length, s = sel('site').length; $('#fa-add', box).textContent = `🚫 Заборонити: програм ${a}, сайтів ${s}`; $('#fa-add', box).disabled = !(a + s); };
    box.onchange = count; count();
    $('#fa-add', box).onclick = e => busy(e.currentTarget, '⏳', async () => {
      const x = await api('/guard/block', { body: { apps: sel('app'), sites: sel('site'), title: r.query } });
      m.close(); toast(x.apps.length + x.sites.length ? `Заборонено: програм ${x.apps.length}, сайтів ${x.sites.length}` : 'Усе це вже заборонено', 'ok', 5000);
      done?.(x);
    });
  }
  if (query) go(); else q.focus();
}

// ---------- Додати програму для практичних або ШІ-сервіс за назвою ----------
const OS = { win: '🪟 Windows', linux: '🐧 Linux', both: 'Обидві системи' };
export function addAppDialog(kind, query, done) {
  const apps = kind === 'apps';
  const m = modal(`<h3>${apps ? '🔎 Додати програму для практичних робіт' : '🔎 Додати ШІ-сервіс'}</h3>
    <div class="row wrap"><input id="aa-q" placeholder="${apps ? 'напр. GIMP, пайтон, Audacity' : 'напр. Perplexity, гамма або адреса сайту'}" value="${esc(query || '')}">${apps ? '' : '<button class="btn primary" data-os="">Знайти</button>'}</div>
    ${apps ? `<p><b>Яка система на учнівських комп'ютерах?</b></p><div class="row wrap">${Object.entries(OS).map(([k, t]) => `<button class="btn" data-os="${k}">${t}</button>`).join('')}</div>` : ''}
    <div id="aa-r"></div>`, { wide: true });
  const box = $('#aa-r', m.el), q = $('#aa-q', m.el); let os = apps ? null : '';
  const go = b => {
    if (!q.value.trim()) { q.focus(); return toast('Введіть назву', 'err'); }
    os = b.dataset.os; $$('[data-os]', m.el).forEach(x => x.classList.toggle('primary', x === b));
    return busy(b, '⏳ Шукаю…', async () => draw(await api(`/finder/${kind}?os=${os}&q=` + encodeURIComponent(q.value))));
  };
  $$('[data-os]', m.el).forEach(b => b.onclick = () => go(b));
  q.onkeydown = e => { if (e.key !== 'Enter') return; if (os === null) toast('Оберіть: Windows чи Linux', 'info'); else go($(`[data-os="${os}"]`, m.el)); };
  function draw(r) {
    const err = r.errors.length ? `<p class="warn-text">⚠️ ${esc(r.errors.join('; '))}</p>` : '';
    if (!r.results.length) {
      box.innerHTML = `${err}<p>Не знайдено «${esc(r.query)}»${apps && os !== 'both' ? ` для ${OS[os].slice(3)}` : ''}. Спробуйте повну назву англійською.</p>
        <p class="hint">${apps ? 'Або запустіть програму на ПК учня й відкрийте <b>📋 Процеси</b> на сторінці «Комп\'ютери»: там видно точну назву файлу. Допишіть рядок у список: <code>Назва | файл.exe |</code> для Windows, <code>Назва | | команда</code> для Linux.' : 'Або вставте сюди адресу сайту.'}</p>`; return;
    }
    const first = r.results.findIndex(o => o.exact && !o.have);
    const line = (t, l) => l.length ? `<div class="small muted">${t}: <code>${esc(l[0])}</code>${l.length > 1 ? ` <span title="${esc(l.join('\n'))}">і ще ${l.length - 1} запасних</span>` : ''}</div>` : '';
    box.innerHTML = `${err}<p>Знайдено варіантів: <b>${r.results.length}</b>. Позначте, що додати.</p>${r.results.map((o, i) => `<label class="g-cat aa-row"><input type="checkbox" data-i="${i}" ${i === first ? 'checked' : ''} ${o.have ? 'disabled' : ''}>
      <span><b>${esc(o.name)}</b> <small class="muted">${esc(o.source)}</small>${o.have ? ' <small class="ok-text">✓ уже в списку</small>' : ''}
      ${o.info ? `<div class="small">${esc(o.info)}</div>` : ''}${apps ? line('Windows', o.win) + line('Linux', o.linux) + (os === 'both' && !(o.win.length && o.linux.length) ? `<div class="small muted">Для ${o.win.length ? 'Linux' : 'Windows'} не знайдено</div>` : '') : `<div class="small">${esc(o.url)}</div>`}
      ${o.blocked ? `<div class="small warn-text">⚠️ Зараз ${apps ? 'ця програма у списку заборонених: кіоск закриватиме її' : 'цей сайт заблоковано: він не відкриється'}. Спершу приберіть заборону.</div>` : ''}</span></label>`).join('')}
      <div class="row"><button class="btn primary" id="aa-add"></button></div>
      <p class="hint">${apps ? 'Кнопка з\'явиться в учня лише на тих ПК, де програму встановлено.' : 'Перевірте вікові обмеження сервісу: багато з них дозволені лише з 13 або 18 років.'}</p>`;
    const sel = () => $$('[data-i]:checked', box).map(x => r.results[x.dataset.i]);
    const count = () => { const n = sel().length; $('#aa-add', box).textContent = `➕ Додати до списку${n ? `: ${n}` : ''}`; $('#aa-add', box).disabled = !n; };
    box.onchange = count; count();
    $('#aa-add', box).onclick = e => busy(e.currentTarget, '⏳', async () => {
      const x = await api('/finder/' + kind, { body: { items: sel() } });
      m.close(); toast(x.changed.length ? 'Додано: ' + x.changed.map(c => c.name).join(', ') : 'Усе це вже є у списку', 'ok', 5000); done?.(x.changed);
    });
  }
  if (query && !apps) go($('[data-os]', m.el)); else if (!query) q.focus();
}

// ---------- Диспетчер завдань ПК учня ----------
export function processDialog(id, pc) {
  let timer = null, closed = false, procs = [];
  const m = modal(`<h3>📋 Процеси — ПК ${esc(pc)}</h3>
    <div class="row wrap"><button class="btn sm" id="pr-r">🔄 Оновити</button><label class="switch"><input type="checkbox" id="pr-a"> кожні 10 с</label><input id="pr-q" placeholder="Пошук програми"></div>
    <div id="pr"><p class="muted">⏳ Запитую комп'ютер…</p></div>`, { wide: true, onClose: () => { closed = true; clearTimeout(timer); } });
  const box = $('#pr', m.el);
  let bgOpen = false;
  const row = p => `<tr class="${p.blocked ? 'pr-bad' : ''}"><td><b>${esc(p.desc || p.name.replace(/\.exe$/i, ''))}</b><br><code>${esc(p.name)}</code>${p.count > 1 ? ` <small class="muted">×${p.count}</small>` : ''}${p.title ? `<div class="small">${esc(p.title)}</div>` : ''}</td>
    <td class="pr-n">${p.cpu == null ? '—' : p.cpu.toLocaleString('uk-UA') + ' %'}</td><td class="pr-n">${p.mem == null ? '—' : num(p.mem) + ' МБ'}</td>
    <td class="row-actions">${p.system ? '<small class="muted">системний</small>' : `<button class="btn sm" data-kill="${p.pid}">✕ Завершити</button> ${p.blocked ? '<small class="warn-text">🚫 заборонено</small>' : p.can_block ? `<button class="btn sm ghost" data-ban="${esc(p.name)}" title="Кіоск закриватиме її на всіх ПК під час уроку">🚫 Заборонити</button>` : ''}`}</td></tr>`;
  const table = l => `<div class="pr-wrap"><table class="tbl compact"><thead><tr><th>Програма</th><th>Процесор</th><th>Пам'ять</th><th></th></tr></thead><tbody>${l.map(row).join('')}</tbody></table></div>`;
  function draw() {
    const q = $('#pr-q', m.el).value.trim().toLowerCase(), by = new Map();
    // Однакові процеси (вкладки браузера тощо) — одним рядком
    for (const p of procs) {
      const o = by.get(p.name);
      if (!o) by.set(p.name, { ...p, count: 1 });
      else { o.count++; o.mem = o.mem == null ? null : o.mem + p.mem; o.cpu = o.cpu == null ? p.cpu : Math.round((o.cpu + (p.cpu || 0)) * 10) / 10; if (p.title && !o.title) { o.title = p.title; o.pid = p.pid; } o.desc ||= p.desc; }
    }
    const l = [...by.values()].filter(p => (p.name + p.desc + p.title).toLowerCase().includes(q)).sort((a, b) => (b.cpu || 0) - (a.cpu || 0) || (b.mem || 0) - (a.mem || 0));
    const front = l.filter(p => p.title && !p.system), back = l.filter(p => !front.includes(p));
    box.innerHTML = `${front.length ? `<h4>Відкриті програми (${front.length})</h4>${table(front)}` : ''}
      ${back.length ? `<details ${bgOpen || q || !front.length ? 'open' : ''}><summary>Інші й фонові процеси (${back.length})</summary>${table(back)}</details>` : ''}
      ${l.length ? '' : '<p class="muted">Нічого не знайдено</p>'}`;
    const d = $('details', box); if (d) d.ontoggle = () => { bgOpen = d.open; };
    $$('[data-kill]', box).forEach(b => b.onclick = async () => {
      const p = by.get(procs.find(x => x.pid === +b.dataset.kill)?.name); if (!p) return;
      if (!confirm(`Завершити «${p.desc || p.name}» на ПК ${pc}?\n\nНезбережена робота учня в цій програмі буде втрачена.`)) return;
      await busy(b, '⏳', async () => {
        for (const x of procs.filter(x => x.name === p.name).sort((a, z) => !!z.title - !!a.title)) {
          try { await api(`/devices/${id}/processes/kill`, { body: { pid: x.pid, name: x.name } }); } catch (e) { if (!/вже завершено/.test(e.message)) throw e; }
        }
        toast(`«${p.desc || p.name}» завершено`);
      });
      load();
    });
    $$('[data-ban]', box).forEach(b => b.onclick = async () => {
      if (!confirm(`Заборонити «${b.dataset.ban}» на всіх ПК?\n\nПід час уроку кіоск закриватиме цю програму сам. Прибрати заборону можна в ⚙️ Налаштуваннях.`)) return;
      await busy(b, '⏳', async () => { await api('/guard/block', { body: { apps: [b.dataset.ban] } }); toast(`${b.dataset.ban} заборонено`); });
      load();
    });
  }
  async function load() {
    clearTimeout(timer);
    try { const r = await api(`/devices/${id}/processes`); if (closed) return; procs = r.procs; draw(); }
    catch (e) { if (closed) return; box.innerHTML = `<p class="warn-text">${esc(e.message)}</p>`; }
    if (!closed && $('#pr-a', m.el).checked) timer = setTimeout(load, 10000);
  }
  $('#pr-r', m.el).onclick = e => busy(e.currentTarget, '⏳ Оновлюю…', load);
  $('#pr-a', m.el).onchange = e => { if (e.target.checked) load(); else clearTimeout(timer); };
  $('#pr-q', m.el).oninput = draw;
  load();
}
