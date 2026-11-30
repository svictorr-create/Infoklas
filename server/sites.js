'use strict';
/*
 * Заборонені сайти: ігри, онлайн-ігри, ігрові платформи й сайти розробників ігор.
 * Кіоск не відкриває їх у своїх вікнах (посилання від вчителя, посилання для роботи, матеріали).
 * Вчитель доповнює список в ⚙️: по одному сайту в рядку, рядки з # — коментарі.
 * Сайт блокується разом з усіма піддоменами (roblox.com -> www.roblox.com, web.roblox.com…);
 * запис з шляхом (yandex.ru/games) блокує лише цей розділ сайту.
 */
const DEFAULT_SITES_TEXT = `# Онлайн-ігри в браузері
poki.com
crazygames.com
y8.com
friv.com
miniclip.com
kongregate.com
armorgames.com
addictinggames.com
coolmathgames.com
agame.com
gamedistribution.com
gamepix.com
silvergames.com
itch.io
gamejolt.com
newgrounds.com
lagged.com
kizi.com
igroutka.ru
yandex.ru/games
yandex.ua/games
games.mail.ru
# .io-ігри
agar.io
slither.io
diep.io
krunker.io
shellshock.io
zombsroyale.io
surviv.io
paper-io.com
hole-io.com
skribbl.io
# Ігрові платформи й хмарні ігри
roblox.com
now.gg
store.steampowered.com
steampowered.com
steamcommunity.com
epicgames.com
gog.com
boosteroid.com
play.geforcenow.com
xbox.com
playstation.com
nintendo.com
# Розробники й видавці ігор
fortnite.com
minecraft.net
mojang.com
ea.com
ubisoft.com
blizzard.com
battle.net
riotgames.com
leagueoflegends.com
playvalorant.com
rockstargames.com
supercell.com
pubg.com
krafton.com
wargaming.net
worldoftanks.eu
gaijin.net
warthunder.com
hoyoverse.com
mihoyo.com
valvesoftware.com
dota2.com
counter-strike.net
brawlstars.com
clashofclans.com
garena.com`;

// "https://www.Roblox.com/games/" -> "roblox.com/games"
function normSite(s) {
  return String(s || '').trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
}
function parseSites(text) {
  const out = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const s = normSite(line);
    if (/^[a-z0-9.-]+\.[a-z0-9-]+(\/.*)?$/.test(s)) out.add(s);
  }
  return [...out];
}

module.exports = { DEFAULT_SITES_TEXT, normSite, parseSites };
