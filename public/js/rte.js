// Візуальний редактор тексту «як у Word»: панель кнопок + поле, у якому одразу видно форматування.
// Підміняє звичайне <textarea>: textarea лишається в DOM (прихована), а її .value читає/записує
// вміст редактора — тому код, що працює з полем (збереження, шаблон, імпорт з Word), не змінюється.
// Зберігається очищений HTML; старі тексти в Markdown відкриваються й показуються як раніше.
import { api, toast, md, isHtml, sanitizeHtml, esc } from './core.js';

const NATIVE = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
const COLORS = ['#000000', '#7f7f7f', '#c00000', '#ff0000', '#ffc000', '#00b050', '#0070c0', '#002060', '#7030a0', '#e36c09'];
const MARKS = ['#ffff00', '#00ff00', '#00ffff', '#ff99cc', '#ffd966', '#c5e0b3', '#bdd7ee', 'transparent'];
const SIZES = [['Малий', '0.85em'], ['Звичайний', ''], ['Великий', '1.25em'], ['Дуже великий', '1.6em'], ['Величезний', '2em']];

const B = (cmd, label, title, extra = '') => `<button type="button" class="rte-b" data-cmd="${cmd}" title="${title}"${extra}>${label}</button>`;
function toolbar(full) {
  return `<div class="rte-bar" role="toolbar">
    ${B('undo', '↶', 'Скасувати (Ctrl+Z)')}${B('redo', '↷', 'Повторити (Ctrl+Y)')}<span class="rte-sep"></span>
    ${full ? `<select class="rte-sel" data-sel="block" title="Стиль абзацу">
      <option value="p">Текст</option><option value="h2">Заголовок 1</option><option value="h3">Заголовок 2</option><option value="h4">Заголовок 3</option><option value="blockquote">Цитата / важливо</option></select>` : ''}
    <select class="rte-sel" data-sel="size" title="Розмір шрифту">${SIZES.map(([n, v]) => `<option value="${v}" ${v ? '' : 'selected'}>${n}</option>`).join('')}</select><span class="rte-sep"></span>
    ${B('bold', '<b>Ж</b>', 'Жирний (Ctrl+B)')}${B('italic', '<i>К</i>', 'Курсив (Ctrl+I)')}${B('underline', '<u>П</u>', 'Підкреслений (Ctrl+U)')}${B('strikeThrough', '<s>З</s>', 'Закреслений')}
    ${full ? B('superscript', 'x²', 'Верхній індекс') + B('subscript', 'x₂', 'Нижній індекс') : ''}
    <span class="rte-pop"><button type="button" class="rte-b rte-color" data-pop="color" title="Колір тексту"><span>А</span><i style="background:#c00000"></i></button>
      <span class="rte-menu" data-menu="color">${COLORS.map(c => `<button type="button" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('')}</span></span>
    <span class="rte-pop"><button type="button" class="rte-b rte-color" data-pop="mark" title="Виділення кольором (маркер)"><span>🖍</span><i style="background:#ffff00"></i></button>
      <span class="rte-menu" data-menu="mark">${MARKS.map(c => `<button type="button" data-mark="${c}" style="background:${c === 'transparent' ? '#fff' : c}" title="${c === 'transparent' ? 'Без виділення' : c}">${c === 'transparent' ? '✕' : ''}</button>`).join('')}</span></span>
    <span class="rte-sep"></span>
    ${B('insertUnorderedList', '•≡', 'Маркований список')}${B('insertOrderedList', '1≡', 'Нумерований список')}
    ${full ? B('outdent', '⇤', 'Зменшити відступ') + B('indent', '⇥', 'Збільшити відступ') : ''}
    <span class="rte-sep"></span>
    ${B('justifyLeft', '⯇≡', 'За лівим краєм')}${B('justifyCenter', '≡', 'По центру')}${B('justifyRight', '≡⯈', 'За правим краєм')}${full ? B('justifyFull', '☰', 'По ширині') : ''}
    <span class="rte-sep"></span>
    ${B('link', '🔗', 'Посилання')}
    ${full ? B('image', '🖼', 'Зображення з комп\'ютера (або вставте скриншот Ctrl+V)') + B('youtube', '▶', 'Відео YouTube') + B('table', '▦', 'Таблиця') + B('insertHorizontalRule', '―', 'Горизонтальна лінія') : ''}
    ${B('removeFormat', '🧹', 'Очистити форматування')}
    <span class="rte-table-tools" hidden><span class="rte-sep"></span>${B('rowAdd', '+рядок', 'Додати рядок нижче')}${B('colAdd', '+стовп.', 'Додати стовпець праворуч')}${B('rowDel', '−рядок', 'Видалити рядок')}${B('colDel', '−стовп.', 'Видалити стовпець')}</span>
  </div>`;
}

// Порожній вміст (лише <br>, пробіли) — зберігаємо як порожній рядок
const isEmpty = el => !el.textContent.trim() && !el.querySelector('img,video,iframe,table,hr');

/**
 * Перетворює textarea на візуальний редактор.
 * opts.full — повна панель (заголовки, таблиці, зображення); інакше компактна.
 * opts.onFiles(files) — свій обробник вставлених/перетягнутих файлів (кроки: медіа окремим списком).
 * opts.onInput(value) — виклик після кожної зміни.
 */
export function richEditor(ta, opts = {}) {
  if (!ta || ta._rte) return ta?._rte;
  const full = !!opts.full;
  const wrap = document.createElement('div');
  wrap.className = 'rte' + (full ? ' rte-full' : ' rte-compact');
  wrap.innerHTML = toolbar(full) + `<div class="rte-area theory" contenteditable="true" spellcheck="true" lang="uk"></div>`;
  const area = wrap.querySelector('.rte-area');
  const rows = +ta.getAttribute('rows') || 3;
  area.style.minHeight = Math.max(2.6, rows * 1.55) + 'em';
  if (ta.placeholder) area.dataset.ph = ta.placeholder.split(/\n|&#10;/)[0];
  ta.after(wrap); ta.hidden = true;

  const toHtml = v => { v = String(v || ''); return isHtml(v) ? sanitizeHtml(v) : sanitizeHtml(md(v).replace(/<span class="md-cap">([^<]*)<\/span>/g, '<br><i>$1</i>')); };
  const getValue = () => isEmpty(area) ? '' : sanitizeHtml(area.innerHTML).replace(/(<p><br><\/p>|<br>)+$/g, '');
  const sync = () => { NATIVE.set.call(ta, getValue()); area.classList.toggle('empty', isEmpty(area)); opts.onInput?.(NATIVE.get.call(ta)); ta.dispatchEvent(new Event('input', { bubbles: true })); };
  const setValue = v => { area.innerHTML = toHtml(v); NATIVE.set.call(ta, getValue()); area.classList.toggle('empty', isEmpty(area)); };
  setValue(NATIVE.get.call(ta));
  // старий код звертається до textarea.value / .focus() — перенаправляємо в редактор
  Object.defineProperty(ta, 'value', { configurable: true, get: () => NATIVE.get.call(ta), set: v => setValue(v) });
  ta.focus = () => { area.focus(); placeEnd(); };

  let saved = null;
  const saveSel = () => { const s = getSelection(); if (s.rangeCount && area.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); };
  const restoreSel = () => { if (document.activeElement === area && area.contains(getSelection().anchorNode)) return; area.focus(); if (saved) { const s = getSelection(); s.removeAllRanges(); s.addRange(saved); } };
  const placeEnd = () => { const r = document.createRange(); r.selectNodeContents(area); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
  const exec = (cmd, val = null) => { restoreSel(); document.execCommand('styleWithCSS', false, true); document.execCommand(cmd, false, val); sync(); saveSel(); refresh(); };
  const insertHTML = html => { restoreSel(); if (!area.contains(getSelection().anchorNode)) placeEnd(); document.execCommand('insertHTML', false, html); sync(); saveSel(); };
  const cell = () => { const n = getSelection().anchorNode; const el = n && (n.nodeType === 1 ? n : n.parentElement); return el && area.contains(el) ? el.closest('td,th') : null; };

  // стан кнопок (Ж/К/П натиснуті, стиль абзацу)
  const refresh = () => {
    if (!area.contains(getSelection().anchorNode)) return;
    wrap.querySelectorAll('[data-cmd]').forEach(b => { try { b.classList.toggle('on', ['bold', 'italic', 'underline', 'strikeThrough', 'superscript', 'subscript', 'insertUnorderedList', 'insertOrderedList', 'justifyCenter', 'justifyRight', 'justifyFull'].includes(b.dataset.cmd) && document.queryCommandState(b.dataset.cmd)); } catch {} });
    const blk = wrap.querySelector('[data-sel=block]');
    if (blk) { const v = String(document.queryCommandValue('formatBlock') || 'p').toLowerCase(); blk.value = ['h2', 'h3', 'h4', 'blockquote'].includes(v) ? v : 'p'; }
    wrap.querySelector('.rte-table-tools').hidden = !cell();
  };
  const onSel = () => { if (!wrap.isConnected) return document.removeEventListener('selectionchange', onSel); if (area.contains(getSelection().anchorNode)) { saveSel(); refresh(); } };
  document.addEventListener('selectionchange', onSel);

  // ---- зображення / файли ----
  const uploadImg = async f => {
    const fd = new FormData(); fd.append('file', f, f.name || 'зображення.png');
    const r = await api('/upload-media', { body: fd });
    if (/^video\//.test(f.type)) insertHTML(`<video src="${esc(r.url)}"></video><p><br></p>`);
    else insertHTML(`<img src="${esc(r.url)}" alt="">`);
  };
  const takeFiles = files => {
    files = [...files].filter(f => /^(image|video)\//.test(f.type));
    if (!files.length) return false;
    if (opts.onFiles) opts.onFiles(files);
    else if (full) files.forEach(f => uploadImg(f).catch(e => toast(e.message, 'err')));
    else return false;
    return true;
  };
  area.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length && takeFiles(files)) { e.preventDefault(); return; }
    const html = e.clipboardData?.getData('text/html');
    if (html) {
      // вставлення з Word / сайту: лише безпечне форматування, без «сміття» Office
      e.preventDefault();
      const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html) || [, html])[1].replace(/<!--\[if[\s\S]*?endif\]-->/gi, '').replace(/<!--(StartFragment|EndFragment)-->/g, '');
      insertHTML(sanitizeHtml(body).replace(/<p>(\s|&nbsp;)*<\/p>/g, ''));
    }
  });
  area.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  area.addEventListener('drop', e => { if (e.dataTransfer?.files?.length && takeFiles(e.dataTransfer.files)) { e.preventDefault(); e.stopPropagation(); } });
  area.addEventListener('focus', () => { try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {} });
  area.addEventListener('input', sync);
  area.addEventListener('blur', sync);
  area.addEventListener('keydown', e => {
    // Tab у таблиці — наступна клітинка; поза таблицею — відступ у списку
    if (e.key === 'Tab') { const c = cell(); if (c) { e.preventDefault(); const all = [...c.closest('table').querySelectorAll('td,th')]; const n = all[all.indexOf(c) + (e.shiftKey ? -1 : 1)]; if (n) { const r = document.createRange(); r.selectNodeContents(n); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } } else if (full && getSelection().anchorNode?.parentElement?.closest('li')) { e.preventDefault(); exec(e.shiftKey ? 'outdent' : 'indent'); } }
  });

  // ---- кнопки панелі ----
  wrap.querySelector('.rte-bar').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); }); // не забирати виділення з тексту
  wrap.querySelector('.rte-bar').addEventListener('click', async e => {
    const pop = e.target.closest('[data-pop]');
    if (pop) { const m = wrap.querySelector(`[data-menu=${pop.dataset.pop}]`); const open = !m.classList.contains('open'); wrap.querySelectorAll('.rte-menu').forEach(x => x.classList.remove('open')); m.classList.toggle('open', open); return; }
    const col = e.target.closest('[data-color]'); if (col) { exec('foreColor', col.dataset.color); wrap.querySelector('[data-pop=color] i').style.background = col.dataset.color; col.parentElement.classList.remove('open'); return; }
    const mk = e.target.closest('[data-mark]'); if (mk) { exec('hiliteColor', mk.dataset.mark); if (mk.dataset.mark !== 'transparent') wrap.querySelector('[data-pop=mark] i').style.background = mk.dataset.mark; mk.parentElement.classList.remove('open'); return; }
    const b = e.target.closest('[data-cmd]'); if (!b) return;
    const c = b.dataset.cmd;
    if (c === 'link') {
      restoreSel(); const sel = getSelection().toString();
      let u = prompt('Адреса посилання (напр. https://…)', 'https://'); if (!u || u === 'https://') return;
      if (!/^(https?:\/\/|\/|#|mailto:)/i.test(u)) u = 'https://' + u;
      if (sel) exec('createLink', u); else insertHTML(`<a href="${esc(u)}">${esc(u)}</a>&nbsp;`);
    } else if (c === 'image') {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*,video/*'; inp.multiple = true;
      inp.onchange = () => takeFiles(inp.files); saveSel(); inp.click();
    } else if (c === 'youtube') {
      const u = prompt('Посилання на відео YouTube'); if (!u) return;
      const m = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(u);
      if (!m) return toast('Це не схоже на посилання YouTube', 'err');
      insertHTML(`<iframe src="https://www.youtube-nocookie.com/embed/${m[1]}"></iframe><p><br></p>`);
    } else if (c === 'table') {
      const s = prompt('Розмір таблиці: стовпців × рядків', '3 × 3'); if (!s) return;
      const [cols, rowsN] = (s.match(/\d+/g) || [3, 3]).map(Number);
      const cc = Math.min(Math.max(cols || 3, 1), 12), rr = Math.min(Math.max(rowsN || 3, 1), 50);
      // таблицю вставляємо через DOM: insertHTML у Chrome розбиває thead/рядки
      restoreSel(); if (!area.contains(getSelection().anchorNode)) placeEnd();
      const tbl = document.createElement('table');
      tbl.innerHTML = `<thead><tr>${'<th><br></th>'.repeat(cc)}</tr></thead><tbody>${`<tr>${'<td><br></td>'.repeat(cc)}</tr>`.repeat(Math.max(rr - 1, 1))}</tbody>`;
      let blk = getSelection().anchorNode; while (blk && blk.parentNode !== area) blk = blk.parentNode;
      const after = document.createElement('p'); after.innerHTML = '<br>';
      if (!blk || blk === area) area.append(tbl, after);
      else if (!blk.textContent.trim() && !blk.querySelector?.('img,video,iframe,table')) blk.replaceWith(tbl, after);
      else blk.after(tbl, after);
      const r = document.createRange(); r.selectNodeContents(tbl.querySelector('th')); r.collapse(true); const sl = getSelection(); sl.removeAllRanges(); sl.addRange(r);
      sync(); saveSel(); refresh();
    } else if (['rowAdd', 'colAdd', 'rowDel', 'colDel'].includes(c)) {
      const td = cell(); if (!td) return;
      const tr = td.parentElement, table = td.closest('table'), idx = [...tr.children].indexOf(td);
      if (c === 'rowAdd') { const n = tr.cloneNode(true); n.querySelectorAll('td,th').forEach(x => { const d = document.createElement(tr.parentElement.tagName === 'THEAD' ? 'td' : x.tagName); d.innerHTML = '<br>'; x.replaceWith(d); }); if (tr.parentElement.tagName === 'THEAD') { let tb = table.tBodies[0]; if (!tb) { tb = table.createTBody(); } tb.prepend(n); } else tr.after(n); }
      if (c === 'colAdd') table.querySelectorAll('tr').forEach(r => { const ref = r.children[idx]; const d = document.createElement(ref?.tagName === 'TH' ? 'th' : 'td'); d.innerHTML = '<br>'; (ref || r.lastElementChild).after(d); });
      if (c === 'rowDel') { if (table.rows.length > 1) tr.remove(); else table.remove(); }
      if (c === 'colDel') { if (tr.children.length > 1) table.querySelectorAll('tr').forEach(r => r.children[idx]?.remove()); else table.remove(); }
      sync(); refresh();
    } else if (c === 'removeFormat') { exec('removeFormat'); exec('formatBlock', 'p'); }
    else exec(c);
  });
  wrap.querySelector('.rte-bar').addEventListener('change', e => {
    const s = e.target.closest('[data-sel]'); if (!s) return;
    if (s.dataset.sel === 'block') {
      // заголовок/цитата в пункті списку — спершу вийти зі списку (інакше браузер кладе список у заголовок)
      restoreSel(); const an = getSelection().anchorNode; const li = (an?.nodeType === 1 ? an : an?.parentElement)?.closest('li');
      if (li && area.contains(li)) exec(li.parentElement.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList');
      exec('formatBlock', s.value);
    }
    if (s.dataset.sel === 'size') {
      restoreSel();
      // розмір — через тимчасовий fontSize=7, потім заміна на відносний розмір
      document.execCommand('styleWithCSS', false, false); document.execCommand('fontSize', false, '7');
      area.querySelectorAll('font[size="7"]').forEach(f => { const sp = document.createElement('span'); if (s.value) sp.style.fontSize = s.value; sp.append(...f.childNodes); f.replaceWith(sp); });
      area.querySelectorAll('span[style*="xxx-large"]').forEach(sp => { sp.style.fontSize = s.value || ''; });
      sync(); s.value = '';
    }
    area.focus();
  });
  const onDown = e => { if (!wrap.isConnected) return document.removeEventListener('mousedown', onDown); if (!wrap.contains(e.target)) wrap.querySelectorAll('.rte-menu.open').forEach(m => m.classList.remove('open')); };
  document.addEventListener('mousedown', onDown);

  const api_ = { el: wrap, area, getValue, setValue, focus: () => ta.focus(), insertHTML, insertImageFile: f => uploadImg(f), append: v => { setValue((getValue() ? getValue() : '') + toHtml(v)); sync(); } };
  ta._rte = api_;
  return api_;
}
