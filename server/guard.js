'use strict';
/*
 * 1) Оновлюваний список небажаних сайтів: сервер бере відкриті списки з GitHub, порівнює з тим, що вже заблоковано,
 *    і питає вчителя, чи додати нові. Сам нічого не додає.
 * 2) Пошук програми чи гри за назвою: назва .exe і сайти — у відкритих базах (Discord, Scoop, Steam, v2fly).
 *    В інтернет ідуть лише запити по списки й назва програми, яку ввів учитель.
 */
const fs = require('fs');
const path = require('path');
const { all, get, run, tx, db, DATA_DIR } = require('./db');
const { normSite } = require('./sites');
const { translit } = require('./util');

db.exec("CREATE TABLE IF NOT EXISTS site_list (domain TEXT PRIMARY KEY, cat TEXT NOT NULL, state TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP)");  // state: added | skipped

const RAW = process.env.INFOKLAS_GH_RAW || 'https://raw.githubusercontent.com', V2 = RAW + '/v2fly/domain-list-community/master/data/';   // підміна — для тестів
const CACHE = path.join(DATA_DIR, 'cache');
const DOMAIN = /^(?=.{4,253}$)([a-z0-9_](?:[a-z0-9_-]{0,62})\.)+[a-z][a-z0-9-]{1,62}$/;

const CATS = {
  games: { icon: '🎮', name: 'Ігри та ігрові платформи', v2: ['category-games-!cn'] },
  adult: { icon: '🔞', name: 'Сайти для дорослих', v2: ['category-porn'] },
  gambling: { icon: '🎰', name: 'Азартні ігри й казино', hosts: [RAW + '/StevenBlack/hosts/master/extensions/gambling/sinfonietta/hosts'] },
  bypass: { icon: '🕳', name: 'Обхід блокувань (VPN, проксі)', v2: ['category-vpnservices', 'category-anticensorship'] },
};
// Потрібні для навчання або спільні для тисяч сайтів адреси — зі списків ніколи не пропонуємо
const SAFE = ['google.com', 'google.com.ua', 'youtube.com', 'youtu.be', 'googleapis.com', 'gstatic.com', 'googleusercontent.com', 'googlevideo.com', 'ytimg.com',
  'microsoft.com', 'office.com', 'office365.com', 'live.com', 'microsoftonline.com', 'windows.com', 'windowsupdate.com', 'bing.com', 'apple.com', 'icloud.com', 'amazon.com',
  'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'reddit.com', 'discord.com', 'discord.gg', 'twitch.tv', 'linktr.ee',
  'wikipedia.org', 'wikimedia.org', 'mit.edu', 'scratch.mit.edu', 'code.org', 'python.org', 'mozilla.org', 'w3schools.com', 'stackoverflow.com', 'github.com', 'github.io', 'githubusercontent.com', 'gitlab.com', 'gitlab.io',
  'unity.com', 'unity3d.com', 'unrealengine.com', 'godotengine.org', 'artstation.com', 'fab.com', 'sketchfab.com', 'canva.com', 'minecraft.makecode.com', 'education.minecraft.net',
  'eff.org', 'haveibeenpwned.com', 'pwnedpasswords.com', 'jitsi.org', 'citizenlab.ca', 'citizenlab.org', 'prometheus.org.ua', 'mon.gov.ua', 'e-journal.iea.gov.ua', 'naurok.com.ua', 'vseosvita.ua', 'learningapps.org', 'kahoot.it', 'kahoot.com', 'diia.gov.ua', 'osvita.diia.gov.ua',
  'cloudfront.net', 'akamaized.net', 'akamaihd.net', 'akamai.net', 'amazonaws.com', 'azureedge.net', 'azurewebsites.net', 'cloudflare.com', 'workers.dev', 'pages.dev', 'fastly.net', 'herokuapp.com', 'vercel.app', 'netlify.app',
  'blogspot.com', 'wordpress.com', 'tumblr.com', 'wixsite.com', 'weebly.com', 'com.ua', 'org.ua', 'net.ua', 'in.ua', 'co.uk', 'com.br', 'co.jp', 'com.au'];
const parents = d => { const p = d.split('.'); return p.slice(0, -1).map((x, i) => p.slice(i).join('.')); };   // a.b.com -> a.b.com, b.com
const SAFE_UP = new Set(SAFE.flatMap(parents));   // сам захищений сайт і все, що над ним
const isSafe = d => SAFE_UP.has(d) || /(^|\.)(gov|edu)\.ua$/.test(d);
const covered = (d, set) => parents(d).some(x => set.has(x));

async function text(url, ms = 20000) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'InfoKlas-server' }, signal: AbortSignal.timeout(ms) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('відповідь ' + r.status);
      return await r.text();
    } catch (e) { if (i) throw new Error(`${new URL(url).host}: ${e.name === 'TimeoutError' ? 'немає відповіді' : e.message}`); }
  }
}
// Список v2fly: рядки «domain», «full:domain», «include:інший-список»; шаблони (regexp, keyword) пропускаємо
async function v2list(roots, follow = true) {
  const seen = new Set(roots), queue = [...roots], out = new Set(); let busy = 0, err = null;
  const worker = async () => {
    while ((queue.length || busy) && !err) {
      const n = queue.shift();
      if (!n) { await new Promise(r => setTimeout(r, 15)); continue; }
      busy++;
      try {
        const t = await text(V2 + encodeURIComponent(n));
        if (t === null && roots.includes(n) && follow) throw new Error(`список ${n} не знайдено`);
        for (const raw of (t || '').split('\n')) {
          const m = /^(?:(\w+):)?(\S+)/.exec(raw.replace(/#.*/, '').trim()); if (!m) continue;
          if (m[1] === 'include') { if (follow && seen.size < 400 && !seen.has(m[2])) { seen.add(m[2]); queue.push(m[2]); } }
          else if (!m[1] || m[1] === 'domain' || m[1] === 'full') out.add(m[2].toLowerCase());
        }
      } catch (e) { err = e; } finally { busy--; }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (err) throw err;
  return out;
}
async function loadCat(c) {
  const out = c.v2 ? await v2list(c.v2) : new Set();
  for (const u of c.hosts || []) for (const l of ((await text(u)) || '').split('\n')) {
    const m = /^(?:0\.0\.0\.0|127\.0\.0\.1)\s+(\S+)/.exec(l); if (m) out.add(normSite(m[1]));
  }
  return [...out].filter(d => DOMAIN.test(d) && !isSafe(d));
}

const added = () => all("SELECT domain FROM site_list WHERE state='added'").map(r => r.domain);
let pending = null;   // результат останньої перевірки: { at, cats: { games: [...] }, errors }
/** Нові сайти, яких ще немає ні в списку вчителя (base), ні серед доданих. withSkipped — показати й відхилені раніше */
async function check(base, withSkipped = false) {
  const errors = [], lists = {};
  await Promise.all(Object.entries(CATS).map(async ([id, c]) => {
    try { lists[id] = await loadCat(c); } catch (e) { lists[id] = []; errors.push(`${c.name}: ${e.message}`); }
  }));
  if (errors.length === Object.keys(CATS).length) throw new Error('Не вдалося завантажити списки. Перевірте інтернет на сервері. ' + errors[0]);
  const union = new Set(Object.values(lists).flat());
  const have = new Set([...base.filter(s => !s.includes('/')), ...added()]);
  const skipped = new Set(all("SELECT domain FROM site_list WHERE state='skipped'").map(r => r.domain));
  const taken = new Set(), cats = {};
  for (const id of Object.keys(CATS)) {
    cats[id] = lists[id].filter(d => {
      if (taken.has(d) || covered(d, have) || parents(d).slice(1).some(x => union.has(x))) return false;   // піддомен блокується разом із сайтом
      if (!withSkipped && covered(d, skipped)) return false;
      taken.add(d); return true;
    }).sort();
  }
  pending = { at: Date.now(), cats, errors };
  return report();
}
function report() {
  if (!pending) return null;
  const cats = Object.entries(CATS).map(([id, c]) => ({ id, icon: c.icon, name: c.name, count: pending.cats[id].length, domains: pending.cats[id] }));
  return { at: pending.at, total: cats.reduce((n, c) => n + c.count, 0), cats, errors: pending.errors };
}
/** Відповідь учителя: категорії add — додати (крім except), решту більше не пропонувати */
function decide(at, add = [], except = []) {
  if (!pending || pending.at !== at) throw new Error('Перевірка застаріла — натисніть «Перевірити нові сайти» ще раз');
  const no = new Set(except); let n = 0;
  tx(() => {
    for (const [id, list] of Object.entries(pending.cats)) for (const d of list) {
      const yes = add.includes(id) && !no.has(d); if (yes) n++;
      run('INSERT INTO site_list(domain,cat,state) VALUES(?,?,?) ON CONFLICT(domain) DO UPDATE SET cat=excluded.cat, state=excluded.state, at=CURRENT_TIMESTAMP', d, id, yes ? 'added' : 'skipped');
    }
  });
  pending = null;
  return n;
}
const summary = () => Object.entries(CATS).map(([id, c]) => ({ id, icon: c.icon, name: c.name, added: get("SELECT COUNT(*) n FROM site_list WHERE cat=? AND state='added'", id).n }));
const dropCat = id => run("UPDATE site_list SET state='skipped' WHERE cat=? AND state='added'", id);
const allow = d => run("UPDATE site_list SET state='skipped' WHERE domain=?", d);
/** Чи заблоковано сайт і яким записом */
function test(url, base) {
  const s = normSite(url), host = s.split('/')[0];
  const own = base.find(b => b.includes('/') ? (s === b || s.startsWith(b + '/')) : (host === b || host.endsWith('.' + b)));
  if (own) return { site: s, blocked: true, by: own, source: 'text' };
  const r = parents(host).map(d => get("SELECT domain, cat FROM site_list WHERE domain=? AND state='added'", d)).find(Boolean);
  return r ? { site: s, blocked: true, by: r.domain, source: 'list', cat: CATS[r.cat]?.name } : { site: s, blocked: false };
}

// ---------- Пошук програми за назвою ----------
// Системні й навчальні програми: блокувати їх не можна — зламається Windows, кіоск або урок
const KEEP = new Set(['explorer', 'svchost', 'csrss', 'winlogon', 'wininit', 'services', 'lsass', 'smss', 'dwm', 'system', 'taskhostw', 'sihost', 'ctfmon', 'conhost', 'fontdrvhost',
  'runtimebroker', 'searchhost', 'startmenuexperiencehost', 'shellexperiencehost', 'textinputhost', 'applicationframehost', 'dllhost', 'rundll32', 'cmd', 'powershell', 'msiexec', 'node',
  'winword', 'excel', 'powerpnt', 'soffice', 'notepad', 'mspaint', 'calc', 'calculatorapp', 'python', 'pythonw', 'code', 'scratch 3', 'infoklas kiosk', 'infoklas-kiosk',
  'veyon-server', 'veyon-service', 'veyon-worker', 'veyon-master', 'cinnamon', 'xorg', 'systemd', 'nemo']);
const exeKey = n => String(n || '').trim().toLowerCase().replace(/\.exe$/, '');
const canBlock = n => { const k = exeKey(n); return !!k && !KEEP.has(k); };
const COMMON = /^(java|javaw|game|gameclient|launcher|launch|client|start|setup|install|installer|update|updater|main|app|run|play|player|engine|nw|hl2|dosbox|autorun|default|server|test|build|unins000|electron|browser|firefox|chrome|msedge|windows10universal)$/;

// Найпоширеніше в школі — без інтернету; aka — як це пишуть українською
const KNOWN = [
  { name: 'Roblox', aka: 'роблокс', win: ['robloxplayerbeta.exe', 'robloxplayerlauncher.exe', 'windows10universal.exe'], sites: ['roblox.com', 'rbxcdn.com'] },
  { name: 'Minecraft', aka: 'майнкрафт майн', win: ['minecraft.exe', 'minecraftlauncher.exe', 'minecraft.windows.exe', 'javaw.exe'], linux: ['minecraft-launcher'], sites: ['minecraft.net'] },
  { name: 'TLauncher (Minecraft)', aka: 'тлаунчер tlauncher', win: ['tlauncher.exe', 'javaw.exe'], sites: ['tlauncher.org'] },
  { name: 'Steam', aka: 'стім стим', win: ['steam.exe', 'steamwebhelper.exe'], linux: ['steam'], sites: ['steampowered.com', 'steamcommunity.com'] },
  { name: 'Epic Games Launcher', aka: 'епік геймс epic games', win: ['epicgameslauncher.exe', 'epicwebhelper.exe'], sites: ['epicgames.com'] },
  { name: 'Counter-Strike 2', aka: 'кс cs кс2 cs2 контр страйк контра counter strike', win: ['cs2.exe'], linux: ['cs2'], sites: ['counter-strike.net'] },
  { name: 'Counter-Strike: Global Offensive', aka: 'ксго csgo кс го', win: ['csgo.exe'], sites: ['counter-strike.net'] },
  { name: 'Dota 2', aka: 'дота дота 2 dota', win: ['dota2.exe'], linux: ['dota2'], sites: ['dota2.com'] },
  { name: 'Fortnite', aka: 'фортнайт', win: ['fortniteclient-win64-shipping.exe', 'fortnitelauncher.exe'], sites: ['fortnite.com'] },
  { name: 'BlueStacks (мобільні ігри на ПК)', aka: 'блюстакс bluestacks бравл старс brawl stars', win: ['hd-player.exe', 'bluestacks.exe'], sites: ['bluestacks.com'] },
  { name: 'Discord', aka: 'діскорд дискорд', win: ['discord.exe'], linux: ['discord'], sites: ['discord.com', 'discord.gg', 'discordapp.com'] },
  { name: 'Telegram', aka: 'телеграм телеграмм', win: ['telegram.exe'], linux: ['telegram-desktop'], sites: ['telegram.org', 't.me'] },
  { name: 'Viber', aka: 'вайбер', win: ['viber.exe'], linux: ['viber'], sites: ['viber.com'] },
  { name: 'WhatsApp', aka: 'ватсап вотсап', win: ['whatsapp.exe'], sites: ['whatsapp.com'] },
  { name: 'TikTok', aka: 'тікток тик ток тік ток', win: ['tiktok.exe'], sites: ['tiktok.com'] },
  { name: 'Opera', aka: 'опера opera gx', win: ['opera.exe'], linux: ['opera'], sites: [] },
];
const fold = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const squash = s => fold(s).replace(/ /g, '');
const latin = q => /[а-яіїєґ]/i.test(q) ? translit(q) : q;

let games = null, gamesTimer = null;   // [{ n: назва, a: [інші назви], w: [.exe], l: [linux], s: Steam id }]
async function gameDb() {
  if (games) return games;
  const file = path.join(CACHE, 'games.json');
  let old = null; try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* ще не завантажували */ }
  if (!old || Date.now() - old.at > 7 * 86400000) {
    try {
      const raw = JSON.parse(await text(process.env.INFOKLAS_GAMES_URL || 'https://discord.com/api/v9/applications/detectable', 60000));
      const base = n => String(n).replace(/^>/, '').split(/[\\/]/).pop().toLowerCase();
      const list = raw.map(g => ({
        n: String(g.name), a: (g.aliases || []).filter(a => a !== g.name),
        w: [...new Set((g.executables || []).filter(e => e.os === 'win32').map(e => base(e.name)).filter(n => /\.exe$/.test(n)))],
        l: [...new Set((g.executables || []).filter(e => e.os === 'linux').map(e => base(e.name)))],
        s: (g.third_party_skus || []).find(k => k.distributor === 'steam')?.id || null,
      })).filter(g => g.w.length);
      if (list.length < 100) throw new Error('порожня база');
      old = { at: Date.now(), list };
      fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(file, JSON.stringify(old));
    } catch (e) { if (!old) throw new Error('База ігор недоступна: ' + e.message); console.error('Оновлення бази ігор:', e.message); }
  }
  games = old.list; games.uses = {};
  for (const g of games) for (const w of g.w) games.uses[w] = (games.uses[w] || 0) + 1;
  clearTimeout(gamesTimer); gamesTimer = setTimeout(() => { games = null; }, 15 * 60000); gamesTimer.unref();   // не тримати в пам'яті постійно
  return games;
}
const score = (q, names) => {
  const sq = squash(q), words = fold(q).split(' '); let best = 0;
  for (const n of names) {
    const sn = squash(n); if (!sn) continue;
    const s = sn === sq ? 100 : sq.length < 3 ? 0 : sn.startsWith(sq) ? 70 - Math.min(20, (sn.length - sq.length) / 2) : words.every(w => fold(n).split(' ').includes(w)) ? 45 : sq.length > 4 && sn.includes(sq) ? 30 : 0;
    if (s > best) best = s;
  }
  return best;
};
const siteOk = s => { const h = normSite(s).split('/')[0]; return DOMAIN.test(h) && !(isSafe(h) && !/^discord\./.test(h)) ? h : null; };
async function steamSite(id) {
  try { const u = JSON.parse(await text('https://store.steampowered.com/api/appdetails?filters=basic&appids=' + id, 8000))[id]?.data?.website; return u ? siteOk(u) : null; } catch { return null; }
}
// Scoop — каталог звичайних програм (месенджери, браузери, плеєри…): «bucket/назва.json»
async function scoop(q) {
  const f = fold(q).split(' '), slugs = [...new Set([f.join('-'), f.join('')])].filter(s => /^[a-z0-9-]{2,60}$/.test(s));
  for (const s of slugs) for (const b of ['ScoopInstaller/Extras', 'Calinou/scoop-games', 'ScoopInstaller/Nonportable']) {
    let j; try { j = JSON.parse(await text(`${RAW}/${b}/master/bucket/${s}.json`, 8000)); } catch { continue; }
    if (!j) continue;
    const parts = [j, ...Object.values(j.architecture || {})];
    const exes = parts.flatMap(p => [...(p.shortcuts || []).map(x => x[0]), ...[p.bin || []].flat(2)])
      .filter(x => /\.exe$/i.test(x)).map(x => String(x).split(/[\\/]/).pop().toLowerCase());
    const site = j.homepage ? siteOk(j.homepage) : null;
    if (exes.length || site) return { name: q, win: [...new Set(exes)], linux: [], sites: site ? [site] : [], source: 'каталог Scoop', score: 90 };
  }
  return null;
}
/** Пошук: перелік варіантів з .exe та сайтами. warn — назву має багато програм, тож сама вона не позначена */
async function findApp(query) {
  const q0 = String(query || '').trim().slice(0, 80); if (squash(q0).length < 2) throw new Error('Введіть назву програми чи гри');
  const errors = [], out = [];
  for (const k of KNOWN) {
    const words = fold(k.aka), s = Math.max(score(q0, [k.name]), squash(k.aka).length && ` ${words} `.includes(` ${fold(q0)} `) ? 95 : 0);
    if (s >= 45) out.push({ name: k.name, win: k.win, linux: k.linux || [], sites: k.sites, source: 'вбудований список', score: s + 5 });
  }
  const q = out.length && /[а-яіїєґ]/i.test(q0) ? out.sort((a, b) => b.score - a.score)[0].name.replace(/ \(.*/, '') : latin(q0);
  let uses = {};
  try {
    const list = await gameDb(); uses = list.uses;
    const hits = list.map(g => ({ g, s: score(q, [g.n, ...g.a]) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s || a.g.n.length - b.g.n.length).slice(0, 8);
    for (const { g, s } of hits) {
      const same = out.find(o => squash(o.name) === squash(g.n));
      if (same) { same.win = [...new Set([...same.win, ...g.w])]; same.linux = [...new Set([...same.linux, ...g.l])]; same.source += ', база ігор Discord'; }
      else out.push({ name: g.n, win: g.w, linux: g.l, sites: [], steam: g.s, source: 'база ігор Discord', score: s });
    }
  } catch (e) { errors.push(e.message); }
  if (!out.some(o => o.score >= 90)) { try { const s = await scoop(q); if (s) out.push(s); } catch (e) { errors.push(e.message); } }
  out.sort((a, b) => b.score - a.score);
  // Сайти: офіційна адреса зі Steam і домени компанії зі списку v2fly
  await Promise.all(out.slice(0, 3).map(async (o, i) => {
    const jobs = [];
    if (o.steam) jobs.push(steamSite(o.steam).then(s => s ? [s] : []));
    const slug = squash(o.name);
    if (i === 0 && o.score >= 90 && /^[a-z0-9]{3,40}$/.test(slug)) jobs.push(v2list([slug], false).then(s => [...s].filter(siteOk).slice(0, 40)).catch(() => []));
    const found = new Set([...o.sites, ...(await Promise.all(jobs)).flat()]);
    o.sites = [...found].filter(d => !parents(d).slice(1).some(x => found.has(x)));
  }));
  return {
    query: q0, errors,
    results: out.slice(0, 8).map(o => ({
      name: o.name, source: o.source, exact: o.score >= 90, sites: o.sites,
      apps: [...o.win, ...o.linux].filter(canBlock).slice(0, 25).map(n => ({ name: n, warn: COMMON.test(exeKey(n)) || (uses[n] || 0) > 2 })),
    })).filter(o => o.apps.length || o.sites.length),
  };
}

module.exports = { raw: RAW, text, v2list, score, fold, squash, latin, COMMON, DOMAIN, CATS, added, check, report, decide, summary, dropCat, allow, test, findApp, canBlock, KNOWN, exeKey };
