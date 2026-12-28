// Спільне ядро: API, рендер, маршрутизація, сповіщення, сокет
export const state = { user: null, pc: null, socket: null, kiosk: window.kiosk || null };

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export async function api(path, opts = {}) {
  const o = { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: {}, credentials: 'same-origin' };
  if (opts.body instanceof FormData) o.body = opts.body;
  else if (opts.body !== undefined) { o.body = JSON.stringify(opts.body); o.headers['content-type'] = 'application/json'; }
  const r = await fetch('/api' + path, o);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login' && path !== '/me') { location.hash = '#/login'; throw new Error(data.error || 'Потрібно увійти'); }
  if (!r.ok) { const e = new Error(data.error || 'Помилка ' + r.status); if (path !== '/me') toast(e.message, 'err'); throw e; }
  return data;
}
export const put = (p, body) => api(p, { method: 'PUT', body });
export const del = p => api(p, { method: 'DELETE' });

// ---------- Мінімальний Markdown (безпечний: спершу екранування) ----------
// ---------- Форматований текст: HTML з візуального редактора (як у Word) або Markdown (старі уроки) ----------
export const isHtml = s => /^\s*<(p|div|h[1-6]|ul|ol|table|blockquote|span|b|i|u|s|strong|em|img|br|pre|figure|video|iframe|hr|a|font|sub|sup|mark)[\s>\/]/i.test(String(s || ''));
const SAFE_TAGS = new Set(['P', 'BR', 'DIV', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'MARK', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'A', 'IMG', 'VIDEO', 'IFRAME', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'HR', 'FONT', 'FIGURE', 'FIGCAPTION']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'NOSCRIPT', 'TEMPLATE', 'XML']);
const SAFE_CSS = /^(color|background-color|background|font-size|font-weight|font-style|text-decoration|text-decoration-line|text-align|margin-left|padding-left)$/;
const safeUrl = (u, media) => { u = String(u || '').trim(); return /^(https?:\/\/|\/(?!\/))/i.test(u) || (!media && /^(#|mailto:)/i.test(u)) ? u : ''; };
const YT_EMBED = /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\/[\w-]{11}/;
// Очищення HTML: лише безпечні теги, атрибути й стилі (і для вставлення з Word, і для показу учням)
export function sanitizeHtml(html, { render = false } = {}) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  const walk = node => {
    for (const el of [...node.childNodes]) {
      if (el.nodeType === 8) { el.remove(); continue; }
      if (el.nodeType !== 1) continue;
      const tag = el.tagName.toUpperCase();
      if (DROP_TAGS.has(tag) || tag.includes(':')) { el.remove(); continue; }
      walk(el);
      if (!SAFE_TAGS.has(tag)) { el.replaceWith(...el.childNodes); continue; }
      const keep = {};
      if (tag === 'A') { const h = safeUrl(el.getAttribute('href')); if (h) keep.href = h; }
      if (tag === 'IMG') { const u = safeUrl(el.getAttribute('src'), true); if (!u) { el.remove(); continue; } keep.src = u; keep.alt = el.getAttribute('alt') || ''; if (el.getAttribute('width')) keep.width = el.getAttribute('width').replace(/\D/g, ''); }
      if (tag === 'VIDEO') { const u = safeUrl(el.getAttribute('src'), true); if (!u) { el.remove(); continue; } keep.src = u; }
      if (tag === 'IFRAME') { const u = String(el.getAttribute('src') || ''); if (!YT_EMBED.test(u)) { el.remove(); continue; } keep.src = u; }
      if (tag === 'TD' || tag === 'TH') { for (const a of ['colspan', 'rowspan']) if (/^\d{1,2}$/.test(el.getAttribute(a) || '')) keep[a] = el.getAttribute(a); }
      if (tag === 'FONT' && el.getAttribute('color')) keep.style = 'color:' + el.getAttribute('color').replace(/[^#\w(),. ]/g, '');
      const align = el.getAttribute('align'); if (align && /^(left|right|center|justify)$/i.test(align)) keep.style = (keep.style ? keep.style + ';' : '') + 'text-align:' + align.toLowerCase();
      const st = el.getAttribute('style');
      if (st) {
        const ok = st.split(';').map(d => d.split(':')).filter(([k, v]) => k && v && SAFE_CSS.test(k.trim().toLowerCase()) && !/url\(|expression|javascript|var\(/i.test(v) && !/^(mso|windowtext)/i.test(v.trim()))
          .map(([k, v]) => `${k.trim().toLowerCase()}:${v.trim()}`).join(';');
        if (ok) keep.style = (keep.style ? keep.style + ';' : '') + ok;
      }
      for (const a of [...el.attributes]) el.removeAttribute(a.name);
      for (const [k, v] of Object.entries(keep)) el.setAttribute(k, v);
      if (render) {
        if (tag === 'A') { el.target = '_blank'; el.rel = 'noopener'; }
        if (tag === 'IMG') { el.className = 'md-img zoomable'; el.title = 'Натисни, щоб збільшити'; }
        if (tag === 'VIDEO') { el.className = 'md-video'; el.controls = true; el.preload = 'metadata'; }
        if (tag === 'TABLE') el.className = 'md-table';
        if (tag === 'IFRAME') { el.setAttribute('allowfullscreen', ''); el.setAttribute('loading', 'lazy'); const w = document.createElement('span'); w.className = 'md-yt'; el.replaceWith(w); w.append(el); }
      } else if (tag === 'IFRAME') el.setAttribute('allowfullscreen', '');
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
export function md(src) {
  if (!src) return '';
  if (isHtml(src)) {
    // HTML з редактора; медіа кроку (окремі рядки ![підпис](адреса)) — як і раніше
    return sanitizeHtml(String(src), { render: true }).replace(/!\[([^\]<]*)\]\(([^)\s<]+)\)/g, (m, a, u) => /^(https?:|\/)/.test(u) ? mediaHtml(a, u) : m);
  }
  const lines = esc(src).split('\n');
  let html = '', list = null, table = null;
  const inline = t => t
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, a, u) => /^(https?:|\/)/.test(u) ? mediaHtml(a, u) : m)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, a, u) => /^(https?:|\/|#)/.test(u) ? `<a href="${u}" target="_blank" rel="noopener">${a}</a>` : m)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  const close = () => { if (list) { html += `</${list}>`; list = null; } if (table) { html += '</tbody></table>'; table = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    let m;
    if (/^\|.*\|$/.test(l.trim())) {
      const cells = l.trim().slice(1, -1).split('|').map(c => c.trim());
      if (cells.every(c => /^:?-+:?$/.test(c))) continue;
      if (!table) { close(); html += '<table class="md-table"><thead><tr>' + cells.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'; table = true; continue; }
      html += '<tr>' + cells.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>'; continue;
    }
    if ((m = /^(#{1,4})\s+(.*)$/.exec(l))) { close(); const n = Math.min(4, m[1].length + 1); html += `<h${n}>${inline(m[2])}</h${n}>`; continue; }
    if ((m = /^\s*[-*•]\s+(.*)$/.exec(l))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; continue; }
    close();
    if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  close();
  return html;
}

// Зображення / відео-файл / YouTube у тексті (кроки інструкційної картки, конспект)
export const YT_RE = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/;
export const VIDEO_RE = /\.(mp4|webm|ogv|ogg|mov|m4v)(\?|$)/i;
function mediaHtml(alt, url) {
  const yt = YT_RE.exec(url);
  const cap = alt ? `<span class="md-cap">${alt}</span>` : '';
  if (yt) return `<span class="md-media"><span class="md-yt"><iframe src="https://www.youtube-nocookie.com/embed/${yt[1]}" allowfullscreen loading="lazy" title="${alt || 'Відео'}"></iframe></span>${cap}</span>`;
  if (VIDEO_RE.test(url)) return `<span class="md-media"><video class="md-video" src="${url}" controls preload="metadata"></video>${cap}</span>`;
  return `<span class="md-media"><img src="${url}" alt="${alt}" class="md-img zoomable" title="Натисни, щоб збільшити">${cap}</span>`;
}
// Текст кроку без медіа й розмітки — для коротких підписів
export const plainText = t => String(t || '').replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/[*`#]/g, '').replace(/\s+/g, ' ').trim();

// ---------- Тости, модальні вікна ----------
export function toast(msg, kind = 'ok', ms = 3500) {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg;
  box.append(t);
  setTimeout(() => t.remove(), ms);
}
export function modal(html, { wide = false, onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-bg';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}"><button class="modal-x" title="Закрити">✕</button>${html}</div>`;
  const close = () => { wrap.remove(); onClose && onClose(); };
  wrap.addEventListener('mousedown', e => { if (e.target === wrap) close(); });
  $('.modal-x', wrap).onclick = close;
  document.body.append(wrap);
  return { el: $('.modal', wrap), close };
}
// Клік по зображенню в кроці чи матеріалах — збільшити
document.addEventListener('click', e => {
  const img = e.target.closest?.('img.zoomable');
  if (!img || img.closest('.modal')) return;
  modal(`<img src="${img.src}" class="zoom-full" alt="">`, { wide: true });
});
export function confirmBox(text) { return Promise.resolve(window.confirm(text)); }

// РРРР-ММ-ДД за місцевим часом (toISOString дає UTC — після півночі це ще вчора)
export const isoDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function fmtDate(s, withTime = false) {
  if (!s) return '';
  const d = new Date(s.includes('T') || s.length <= 10 ? s : s.replace(' ', 'T') + 'Z');
  return withTime ? d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// ---------- Статуси уроку (спільна легенда) ----------
export const STATES = {
  mastered: { icon: '⭐', label: 'Вміє (підтверджено вчителем)', cls: 'st-mastered' },
  done_self: { icon: '✋', label: 'Виконано самостійно', cls: 'st-self' },
  done_group: { icon: '👥', label: 'Виконано в групі (спостереження)', cls: 'st-group' },
  partial: { icon: '◐', label: 'Виконано частково', cls: 'st-partial' },
  struggling: { icon: '⚠️', label: 'Потрібна допомога', cls: 'st-struggling' },
  idle: { icon: '💤', label: 'На уроці, але роботу не розпочато', cls: 'st-idle' },
  missed: { icon: '✗', label: 'Урок пропущено', cls: 'st-missed' },
  cancelled: { icon: '🚨', label: 'Урок не відбувся', cls: 'st-cancelled' },
  none: { icon: '·', label: 'Ще не розпочато', cls: 'st-none' },
};

// ---------- Маршрутизатор ----------
const routes = [];
export function route(pattern, handler) { routes.push({ re: new RegExp('^' + pattern.replace(/:\w+/g, '([^/]+)') + '$'), handler }); }
export let currentCleanup = null;
export function onLeave(fn) { currentCleanup = fn; }
// Незбережені зміни: сторінка повідомляє функцію, що повертає true, якщо є що втратити
let leaveGuard = null;
export function setLeaveGuard(fn) { leaveGuard = fn; }
export const hasUnsaved = () => { try { return !!leaveGuard?.(); } catch { return false; } };
window.addEventListener('beforeunload', e => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = ''; } });
export async function render() {
  leaveGuard = null;
  const hash = location.hash.slice(1) || '/';
  if (currentCleanup) { try { currentCleanup(); } catch {} currentCleanup = null; }
  document.querySelectorAll('.modal-bg').forEach(m => m.remove());
  for (const r of routes) {
    const m = r.re.exec(hash);
    if (m) { try { await r.handler(...m.slice(1).map(decodeURIComponent)); } catch (e) { console.error(e); } return; }
  }
  location.hash = '#/';
}

// ---------- Сповіщення ----------
// Сигнал порушення: два короткі тони. Браузер дозволяє звук лише після першого кліку на сторінці
let audio = null;
const unlockAudio = () => { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch {} };
export const violationSound = { get on() { return localStorage.getItem('violSound') !== '0'; }, set on(v) { localStorage.setItem('violSound', v ? '1' : '0'); } };
export function initAlarm() { for (const e of ['pointerdown', 'keydown']) document.addEventListener(e, unlockAudio, { capture: true, passive: true }); unlockAudio(); }
export function alarm() {
  if (!violationSound.on) return;
  unlockAudio(); if (!audio) return;
  [[660, 0], [440, .2]].forEach(([f, t]) => {
    const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + t;
    o.type = 'triangle'; o.frequency.value = f; g.gain.setValueAtTime(.22, at); g.gain.exponentialRampToValueAtTime(.001, at + .18);
    o.connect(g); g.connect(audio.destination); o.start(at); o.stop(at + .19);
  });
}
export function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.15);
  } catch {}
}
export function systemNotify(text) {
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification('Навчальна система', { body: text });
}

// Номер комп'ютера: з кіоску або збережений у браузері (налаштовує вчитель)
export function pcHostname() { return state.kiosk?.hostname || ''; }
export function pcNumber() { return state.kiosk?.computerNo || localStorage.getItem('pcNo') || ''; }
