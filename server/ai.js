'use strict';
/*
 * Правила використання сервісів штучного інтелекту (ШІ) на уроці.
 * Вчитель обирає рівень для уроку (у редакторі) або прямо під час уроку.
 *   deny  — 🚫 заборонено (правило для учня; технічно ШІ не блокується)
 *   help  — 💡 лише для пояснень і перевірки (не для готових відповідей)
 *   allow — ✅ дозволено, учень вказує, як використовував
 */
const LEVELS = {
  deny: { icon: '🚫', label: 'ШІ заборонено', hint: 'Виконуй самостійно, без ChatGPT, Gemini та інших ШІ-помічників. Вчитель може попросити пояснити, як ти виконував роботу.' },
  help: { icon: '💡', label: 'ШІ — лише для пояснень', hint: 'Можна попросити ШІ пояснити незрозуміле чи перевірити себе, але не робити завдання замість тебе. Наприкінці вкажи, як ти ним користувався.' },
  allow: { icon: '✅', label: 'ШІ дозволено', hint: 'Можна користуватися ШІ-помічниками. Наприкінці чесно вкажи, який сервіс і для чого використовував.' },
};
const norm = p => (LEVELS[p] ? p : 'deny');

// Кнопки ШІ-сервісів, які учень бачить, коли ШІ дозволено (рядок: іконка Назва | адреса)
const DEFAULT_SERVICES_TEXT = [
  '🤖 ChatGPT | https://chatgpt.com',
  '✨ Gemini | https://gemini.google.com',
  '🪁 Copilot | https://copilot.microsoft.com',
  '🧠 Claude | https://claude.ai',
].join('\n');

function parseServices(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [title, url = ''] = line.split('|').map(s => s.trim());
    if (!/^https?:\/\//i.test(url)) continue;
    const m = /^(\p{Extended_Pictographic}️?)\s*(.+)$/u.exec(title || '');
    out.push({ id: 'ai' + (out.length + 1), icon: m ? m[1] : '🤖', name: (m ? m[2] : title || url).trim(), url });
  }
  return out;
}

module.exports = { LEVELS, norm, DEFAULT_SERVICES_TEXT, parseServices };
