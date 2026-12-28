'use strict';
/*
 * Пошук за назвою для списків «🧰 Програми для практичних робіт» і «🤖 ШІ-сервіси».
 * Програми: вбудований список → каталог Scoop (Windows, назва .exe) → Flathub (Linux). ШІ-сервіси: вбудований список → відкриті списки адрес (v2fly) → DuckDuckGo.
 * В інтернет іде лише назва, яку ввів учитель. Нічого не додається без його підтвердження.
 */
const { raw, text, v2list, score, fold, squash, latin, COMMON, DOMAIN } = require('./guard');
const { parseApps, DEFAULT_APPS_TEXT } = require('./apps');
const { parseServices } = require('./ai');

const PF = 'C:\\Program Files\\', P86 = 'C:\\Program Files (x86)\\', LOC = '%LOCALAPPDATA%\\Programs\\';
const py = ['314', '313', '312', '311', '310'].flatMap(v => [`${LOC}Python\\Python${v}\\pythonw.exe -m idlelib`, `${PF}Python${v}\\pythonw.exe -m idlelib`]);
const flat = id => '/var/lib/flatpak/exports/bin/' + id;   // є лише тоді, коли програму справді встановлено
// Найпоширеніше в школі: назва, як це пишуть, команди Windows, команди Linux
const KNOWN = [
  ['GIMP', 'гімп гимп графічний редактор', ['gimp-3.exe', PF + 'GIMP 3\\bin\\gimp-3.exe', PF + 'GIMP 3\\bin\\gimp-3.0.exe', PF + 'GIMP 2\\bin\\gimp-2.10.exe'], ['gimp', flat('org.gimp.GIMP')]],
  ['Inkscape', 'інкскейп векторний редактор', ['inkscape.exe', PF + 'Inkscape\\bin\\inkscape.exe'], ['inkscape', flat('org.inkscape.Inkscape')]],
  ['Krita', 'кріта малювання', ['krita.exe', PF + 'Krita (x64)\\bin\\krita.exe'], ['krita', flat('org.kde.krita')]],
  ['Paint.NET', 'пейнт нет', ['paintdotnet.exe', PF + 'paint.net\\paintdotnet.exe'], []],
  ['Tux Paint', 'тукс пейнт', ['tuxpaint.exe', PF + 'TuxPaint\\tuxpaint.exe'], ['tuxpaint', flat('org.tuxpaint.Tuxpaint')]],
  ['Blender', 'блендер 3d моделювання', ['blender-launcher.exe', 'blender.exe'], ['blender', flat('org.blender.Blender')]],
  ['Python IDLE', 'пайтон пітон python айдл idle', ['pythonw.exe -m idlelib', ...py], ['idle', 'idle3']],
  ['Thonny', 'тонні пайтон пітон python', ['thonny.exe', LOC + 'Thonny\\thonny.exe', PF + 'Thonny\\thonny.exe', P86 + 'Thonny\\thonny.exe'], ['thonny', flat('org.thonny.Thonny')]],
  ['PyCharm', 'пайчарм пайтон python', ['pycharm64.exe'], ['pycharm', 'pycharm-community', flat('com.jetbrains.PyCharm-Community')]],
  ['Visual Studio Code', 'vs code vscode вс код вскод', ['code.exe', LOC + 'Microsoft VS Code\\Code.exe', PF + 'Microsoft VS Code\\Code.exe'], ['code', flat('com.visualstudio.code')]],
  ['Visual Studio', 'візуал студіо студія', ['devenv.exe'], []],
  ['Notepad++', 'нотпад плюс', ['notepad++.exe', PF + 'Notepad++\\notepad++.exe', P86 + 'Notepad++\\notepad++.exe'], []],
  ['Code::Blocks', 'codeblocks код блокс', ['codeblocks.exe', PF + 'CodeBlocks\\codeblocks.exe', P86 + 'CodeBlocks\\codeblocks.exe'], ['codeblocks']],
  ['Dev-C++', 'dev cpp дев', ['devcpp.exe', P86 + 'Dev-Cpp\\devcpp.exe', P86 + 'Embarcadero\\Dev-Cpp\\devcpp.exe'], []],
  ['Lazarus', 'лазарус паскаль pascal', ['lazarus.exe', 'C:\\lazarus\\lazarus.exe'], ['lazarus-ide', 'startlazarus']],
  ['Geany', 'джіні', ['geany.exe', PF + 'Geany\\bin\\geany.exe'], ['geany', flat('org.geany.Geany')]],
  ['Arduino IDE', 'ардуіно ардуино', ['Arduino IDE.exe', LOC + 'Arduino IDE\\Arduino IDE.exe', PF + 'Arduino IDE\\Arduino IDE.exe', P86 + 'Arduino\\arduino.exe'], ['arduino', flat('cc.arduino.IDE2')]],
  ['Microsoft Access', 'аксес акцес бази даних', ['msaccess.exe'], []],
  ['Microsoft Publisher', 'паблішер публішер', ['mspub.exe'], []],
  ['LibreOffice Base', 'база даних бази даних', ['soffice.exe --base', PF + 'LibreOffice\\program\\sbase.exe'], ['libreoffice --base']],
  ['LibreOffice Draw', 'лібре дро', ['soffice.exe --draw', PF + 'LibreOffice\\program\\sdraw.exe'], ['libreoffice --draw']],
  ['GeoGebra', 'геогебра', ['geogebra.exe', '%LOCALAPPDATA%\\GeoGebra_6\\GeoGebra.exe'], ['geogebra', 'geogebra-classic', flat('org.geogebra.GeoGebra')]],
  ['Stellarium', 'стеларіум', ['stellarium.exe', PF + 'Stellarium\\stellarium.exe'], ['stellarium', flat('org.stellarium.Stellarium')]],
  ['Sweet Home 3D', 'світ хоум', ['SweetHome3D.exe', PF + 'Sweet Home 3D\\SweetHome3D.exe'], ['sweethome3d', flat('com.sweethome3d.Sweethome3d')]],
  ['Audacity', 'аудасіті аудасити звук', ['audacity.exe', PF + 'Audacity\\Audacity.exe'], ['audacity', flat('org.audacityteam.Audacity')]],
  ['Shotcut', 'шоткат відеоредактор монтаж', ['shotcut.exe', PF + 'Shotcut\\shotcut.exe'], ['shotcut', flat('org.shotcut.Shotcut')]],
  ['OpenShot', 'опеншот відеоредактор монтаж', ['openshot-qt.exe', PF + 'OpenShot Video Editor\\openshot-qt.exe'], ['openshot-qt', flat('org.openshot.OpenShot')]],
  ['Kdenlive', 'кденлайв відеоредактор монтаж', ['kdenlive.exe', PF + 'kdenlive\\bin\\kdenlive.exe'], ['kdenlive', flat('org.kde.kdenlive')]],
  ['OBS Studio', 'обс запис екрана', ['obs64.exe', PF + 'obs-studio\\bin\\64bit\\obs64.exe'], ['obs', flat('com.obsproject.Studio')]],
  ['VLC', 'влц плеєр', ['vlc.exe', PF + 'VideoLAN\\VLC\\vlc.exe', P86 + 'VideoLAN\\VLC\\vlc.exe'], ['vlc', flat('org.videolan.VLC')]],
  ['Canva', 'канва', ['Canva.exe', LOC + 'Canva\\Canva.exe'], []],
  ['7-Zip', '7zip архіватор', ['7zFM.exe', PF + '7-Zip\\7zFM.exe'], ['7zFM']],
  ['Adobe Acrobat Reader', 'акробат рідер pdf', ['acrobat.exe', 'acrord32.exe'], []],
  ['Google Chrome', 'хром гугл браузер', ['chrome.exe'], ['google-chrome']],
  ['Mozilla Firefox', 'фаєрфокс мозіла браузер', ['firefox.exe'], ['firefox']],
  ['Microsoft Edge', 'едж браузер', ['msedge.exe'], ['microsoft-edge']],
].map(([name, aka, win, linux]) => ({ name, aka, win, linux }));
// Стандартні програми теж можна знайти — наприклад, якщо вчитель їх колись видалив
const AKA = { Word: 'ворд', Excel: 'ексель', PowerPoint: 'павер поінт повер презентація', Scratch: 'скретч скреч', Paint: 'пейнт', Калькулятор: 'calculator', Блокнот: 'notepad' };
KNOWN.unshift(...parseApps(DEFAULT_APPS_TEXT).map(a => ({ name: a.name, aka: AKA[a.name] || '', win: a.win, linux: a.linux })));

const AI = [
  ['ChatGPT', 'чат гпт чатгпт chat gpt openai', 'https://chatgpt.com'], ['Gemini', 'джеміні гемині гугл google', 'https://gemini.google.com'], ['Copilot', 'копілот копилот microsoft bing', 'https://copilot.microsoft.com'],
  ['Claude', 'клод anthropic', 'https://claude.ai'], ['Perplexity', 'перплексіті', 'https://www.perplexity.ai'], ['DeepSeek', 'дипсік діпсік', 'https://chat.deepseek.com'], ['Grok', 'грок xai', 'https://grok.com'],
  ['Mistral Le Chat', 'містраль mistral', 'https://chat.mistral.ai'], ['NotebookLM', 'ноутбук лм', 'https://notebooklm.google.com'], ['Google AI Studio', 'гугл студіо', 'https://aistudio.google.com'], ['Qwen', 'квен', 'https://chat.qwen.ai'],
  ['Poe', 'по', 'https://poe.com'], ['HuggingChat', 'hugging face хагінг', 'https://huggingface.co/chat'], ['DeepL', 'діпл дипл перекладач', 'https://www.deepl.com'], ['Gamma', 'гамма гама презентації', 'https://gamma.app'],
  ['Canva', 'канва', 'https://www.canva.com'], ['Suno', 'суно музика', 'https://suno.com'], ['Ideogram', 'ідеограм малюнки', 'https://ideogram.ai'], ['Leonardo AI', 'леонардо малюнки', 'https://app.leonardo.ai'], ['Midjourney', 'міджорні малюнки', 'https://www.midjourney.com'],
  ['Adobe Firefly', 'файрфлай малюнки', 'https://firefly.adobe.com'], ['Grammarly', 'грамарлі', 'https://www.grammarly.com'], ['LanguageTool', 'перевірка тексту', 'https://languagetool.org'], ['Wolfram Alpha', 'вольфрам альфа математика', 'https://www.wolframalpha.com'],
  ['Teachable Machine', 'машинне навчання', 'https://teachablemachine.withgoogle.com'], ['Quick, Draw!', 'квік дро', 'https://quickdraw.withgoogle.com'], ['AutoDraw', 'автодро', 'https://www.autodraw.com'], ['Machine Learning for Kids', 'машинне навчання', 'https://machinelearningforkids.co.uk'],
].map(([name, aka, url]) => ({ name, aka, url }));

const uniq = a => [...new Set(a)];
/** Збіг із вбудованим списком: назва або «як це пишуть» (ціле слово чи вираз) */
const known = (list, q) => {
  const f = fold(q);
  return list.map(k => ({ ...k, score: Math.max(score(q, [k.name]), ` ${fold(k.aka)} `.includes(` ${f} `) ? 92 : 0) })).filter(k => k.score >= 45).sort((a, b) => b.score - a.score);
};
const need = q => { const s = String(q || '').trim().slice(0, 80); if (squash(s).length < 2) throw new Error('Введіть назву'); return s; };

async function scoop(name) {
  const f = fold(name).split(' '), slugs = uniq([f.join('-'), f.join(''), name.trim().toLowerCase()]).filter(s => /^[a-z0-9][a-z0-9.-]{1,59}$/.test(s));
  for (const s of slugs) for (const b of ['ScoopInstaller/Extras', 'ScoopInstaller/Nonportable']) {
    let j; const t = await text(`${raw}/${b}/master/bucket/${s}.json`, 8000); if (!t) continue;
    try { j = JSON.parse(t); } catch { continue; }
    const base = x => String(x).split(/[\\/]/).pop(), parts = [j, ...Object.values(j.architecture || {})];
    const cuts = parts.flatMap(p => p.shortcuts || []).filter(x => /\.exe$/i.test(x[0]));   // ярлики — це саме віконні програми
    const exes = cuts.length ? cuts.map(x => base(x[0])) : parts.flatMap(p => [p.bin || []].flat(2)).filter(x => /\.exe$/i.test(x)).map(base);
    const good = uniq(exes).filter(x => !COMMON.test(x.toLowerCase().replace(/\.exe$/, ''))).slice(0, 3);
    if (good.length) return { name: cuts.length ? base(cuts[0][1] || name) : name, win: good, info: String(j.description || '') };
  }
  return null;
}
async function flathub(q) {
  const r = await fetch(process.env.INFOKLAS_FLATHUB || 'https://flathub.org/api/v2/search', { method: 'POST', headers: { 'content-type': 'application/json', 'User-Agent': 'InfoKlas-server' }, body: JSON.stringify({ query: q, hits_per_page: 10 }), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('flathub.org: відповідь ' + r.status);
  return ((await r.json()).hits || []).filter(h => /^[\w.-]+$/.test(h.app_id || '') && h.name && h.main_categories !== 'game').map(h => {
    const s = squash(h.name), slug = fold(h.name).replace(/ /g, '-');
    return { name: h.name, linux: uniq([slug, s].filter(x => /^[a-z0-9-]{2,}$/.test(x) && !COMMON.test(x)).concat(flat(h.app_id))), info: String(h.summary || ''), score: score(q, [h.name]) };
  });
}

/** os: win | linux | both. text — теперішній список учителя, blocked — заборонені програми */
async function findApps(query, os, listText, blocked) {
  const q0 = need(query), win = os !== 'linux', lin = os !== 'win', errors = [];
  const out = known(KNOWN, q0).map(k => ({ ...k, source: 'вбудований список' }));
  const q = latin(q0), exact = out.some(o => o.score >= 90);
  const add = (r, sc, source) => {
    const same = out.find(o => squash(o.name) === squash(r.name));
    if (!same && !r.linux && out.some(o => o.win.some(c => r.win.includes(c)))) return;   // та сама програма під іншою назвою
    if (!same) { out.push({ win: [], linux: [], ...r, score: sc, source }); return; }
    if (same.source !== 'вбудований список') { same.win = uniq([...same.win, ...(r.win || [])]); same.linux = uniq([...same.linux, ...(r.linux || [])]); if (!same.source.includes(source)) same.source += ', ' + source; }
    same.info ||= r.info;
  };
  if (!exact) {
    // Flathub терпимий до помилок у назві: допомагає знайти правильну назву і для Windows
    const [sc, fl] = await Promise.all([
      win ? scoop(q).catch(e => { errors.push(e.message); }) : null,
      flathub(q).catch(e => { errors.push(e.message); return []; }),
    ]);
    if (sc) add(sc, 95, 'каталог Scoop');
    // Є точний збіг — схожі за описом програми лише заважають; немає — показуємо кілька найближчих
    const good = fl.filter(h => h.score > 0), hits = (good.length ? good : sc ? [] : fl.slice(0, 3)).sort((a, b) => b.score - a.score).slice(0, 5);
    if (lin) hits.forEach(h => add(h, h.score, 'каталог Flathub'));
    if (win) await Promise.all(hits.filter(h => !out.some(o => o.win.length && squash(o.name) === squash(h.name))).slice(0, 4).map(async h => {
      const s = await scoop(h.name).catch(() => null); if (s) add({ ...s, name: h.name, info: h.info || s.info }, h.score, 'каталог Scoop');
    }));
  }
  const list = parseApps(listText), ban = new Set(blocked.map(b => b.toLowerCase().replace(/\.exe$/, '')));
  const key = c => c.split(/[\\/]/).pop().toLowerCase();
  const exe = c => c.replace(/(\.exe)\s.*$/i, '$1').split(/[\\/]/).pop().split(' --')[0].toLowerCase().replace(/\.exe$/, '');
  return { query: q0, os, errors: uniq(errors), results: out.sort((a, b) => b.score - a.score).slice(0, 8).map(o => {
    const w = win ? o.win : [], l = lin ? o.linux : [], cur = list.find(a => squash(a.name) === squash(o.name)) || list.find(a => a.win.some(c => w.some(x => key(x) === key(c))));
    return { name: o.name, source: o.source, info: (o.info || '').slice(0, 160), exact: o.score >= 90, win: w, linux: l,
      have: !!cur && (!w.length || cur.win.length > 0) && (!l.length || cur.linux.length > 0), blocked: [...w, ...l].some(c => ban.has(exe(c))) };
  }).filter(o => o.win.length || o.linux.length) };
}

const SKIP_AI = /(^|\.)(vsassets\.io|cloudfront\.net|azureedge\.net|googleapis\.com|github\.io)$|usercontent\./;
async function findAi(query, listText, blockedBy) {
  const q0 = need(query), errors = [], list = parseServices(listText);
  const host = u => new URL(u).hostname.replace(/^www\./, ''), nice = h => { const p = h.replace(/^www\./, '').split('.'), n = p.length > 2 && p[0].length < 5 ? p[1] : p[0]; return n[0].toUpperCase() + n.slice(1); };
  let out = [];
  const typed = /^(?:https?:\/\/)?([^\s/]+\.[a-z]{2,}(?:\/\S*)?)$/i.exec(q0);   // учитель вставив адресу
  if (typed) {
    let u; try { u = new URL('https://' + typed[1]); } catch { throw new Error('Неправильна адреса'); }
    const k = AI.find(x => host(x.url) === host(u.href));
    out.push({ name: k?.name || nice(u.hostname), url: k?.url || u.href.replace(/\/$/, ''), source: 'ваша адреса', score: 100 });
  } else {
    out = known(AI, q0).map(k => ({ ...k, source: 'вбудований список' }));
    if (!out.some(o => o.score >= 90)) {
      const q = latin(q0), sq = squash(q).replace(/(.{3,})ai$/, '$1');
      const push = (name, url, source, sc) => { if (!out.some(o => host(o.url) === host(url))) out.push({ name, url, source, score: sc }); };
      await Promise.all([
        ...uniq([q, /\bai\b/i.test(q) ? q : q + ' ai']).map(async x => {
          const j = JSON.parse(await text('https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&q=' + encodeURIComponent(x), 8000));
          const u = j.OfficialWebsite || j.Results?.[0]?.FirstURL;
          if (/^https?:\/\//.test(u || '') && DOMAIN.test(new URL(u).hostname)) push(String(j.Heading || q0).replace(/\s*\(.*\)$/, ''), u.replace(/\/$/, ''), 'DuckDuckGo', score(q, [j.Heading, host(u).split('.')[0]]) >= 45 ? 90 : 30);
        }),
        v2list(['category-ai-!cn']).then(ds => [...ds].filter(d => !SKIP_AI.test(d)).map(d => { const p = d.split('.'), main = squash(p.at(-2)); return { d, n: p.length, s: main === sq || squash(d) === squash(q) ? 88 : sq.length > 3 && main.startsWith(sq) ? 50 : 0 }; })
          .filter(x => x.s).sort((a, b) => b.s - a.s || a.n - b.n).slice(0, 4).forEach(x => push(nice(x.d), 'https://' + x.d, 'список ШІ-сайтів v2fly', x.s))),
      ].map(p => p.catch(e => errors.push(e.message))));
    }
  }
  return { query: q0, errors: uniq(errors), results: out.sort((a, b) => b.score - a.score).slice(0, 8).map(o => ({
    name: o.name, url: o.url, source: o.source, exact: o.score >= 88, have: list.some(s => { try { return host(s.url) === host(o.url); } catch { return false; } }), blocked: !!blockedBy(o.url) })) };
}

// ---------- Додавання до списку ----------
const clean = (s, n) => String(s || '').replace(/[|\r\n\t]+/g, ' ').replace(/^[#\s]+/, '').trim().slice(0, n);
const title = l => squash(l.split('|')[0]);
/** Нові рядки дописує, а в наявному рядку заповнює порожню колонку (Windows чи Linux). Повертає новий текст і змінені рядки */
function addApps(listText, items) {
  const lines = String(listText).trimEnd().split('\n'), changed = [];
  for (const it of (Array.isArray(items) ? items : []).slice(0, 20)) {
    const name = clean(it.name, 60), cmd = a => (Array.isArray(a) ? a : []).slice(0, 15).map(c => clean(c, 200).replace(/;/g, ' ')).filter(Boolean).join('; ');
    const win = cmd(it.win), lin = cmd(it.linux); if (!squash(name) || !(win || lin)) continue;
    const i = lines.findIndex(l => l.trim() && !l.trim().startsWith('#') && title(l) === squash(name));
    if (i < 0) { const line = `${name} | ${win} | ${lin}`.trimEnd(); lines.push(line); changed.push({ name, line }); continue; }
    const [t, w = '', l = ''] = lines[i].split('|').map(s => s.trim()), line = `${t} | ${w || win} | ${l || lin}`.trimEnd();
    if (line !== lines[i].trim()) { lines[i] = line; changed.push({ name, line }); }
  }
  return { text: lines.join('\n'), changed };
}
function addAi(listText, items) {
  const lines = String(listText).trimEnd().split('\n'), changed = [];
  for (const it of (Array.isArray(items) ? items : []).slice(0, 20)) {
    const name = clean(it.name, 60), url = clean(it.url, 300).replace(/\s/g, '');
    if (!name || !/^https?:\/\/[^/]+\.[^/]+/i.test(url) || parseServices(lines.join('\n')).some(s => s.url.replace(/\/$/, '') === url.replace(/\/$/, ''))) continue;
    const line = `${name} | ${url}`; lines.push(line); changed.push({ name, line });
  }
  return { text: lines.join('\n'), changed };
}

module.exports = { findApps, findAi, addApps, addAi };
