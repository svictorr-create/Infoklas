'use strict';
// Захист входу: обмеження кількості невдалих спроб, «свій» чи «зовнішній» запит, безпечна видача файлів учнів.
const net = require('net');
const path = require('path');

/**
 * Лічильник невдалих спроб. Після free невдач — пауза, що подвоюється від firstMs до maxMs.
 * Лічильник обнуляється після успіху або через forgetMs без нових невдач.
 */
class Limiter {
  constructor({ free, firstMs, maxMs, forgetMs }) { Object.assign(this, { free, firstMs, maxMs, forgetMs }); this.m = new Map(); }
  _get(key) { const e = this.m.get(key); if (e && Date.now() - e.at > this.forgetMs) { this.m.delete(key); return null; } return e || null; }
  // скільки мс ще чекати (0 — можна пробувати)
  wait(key) { const e = this._get(key); return e ? Math.max(0, e.until - Date.now()) : 0; }
  // записати невдачу; повертає, скільки їх уже підряд
  fail(key, by = 1) {
    const now = Date.now(), n = (this._get(key)?.n || 0) + by;
    const over = n - this.free;
    this.m.set(key, { n, at: now, until: over >= 0 ? now + Math.min(this.maxMs, this.firstMs * 2 ** Math.min(over, 20)) : 0 });
    if (this.m.size > 5000) for (const [k, v] of this.m) if (now - v.at > this.forgetMs || this.m.size > 5000) this.m.delete(k);
    return n;
  }
  ok(key) { this.m.delete(key); }
}

// Адреса з локальної (шкільної) мережі або з цього ж ПК
const LOCAL = new net.BlockList();
for (const [a, p] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['169.254.0.0', 16]]) LOCAL.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['fc00::', 7], ['fe80::', 10], ['::1', 128]]) LOCAL.addSubnet(a, p, 'ipv6');
const cleanIp = ip => String(ip || '').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
function isLocalIp(ip) {
  ip = cleanIp(ip); const v = net.isIP(ip);
  return v ? LOCAL.check(ip, v === 6 ? 'ipv6' : 'ipv4') : false;
}

// Лише ці типи файлів браузер відкриває на сайті; решта (html, svg, js…) — тільки завантажується,
// інакше сторінка, яку здав учень, виконалася б від імені вчителя
const INLINE = new Set(['.png', '.jpg', '.jpeg', '.jfif', '.gif', '.webp', '.bmp', '.ico', '.avif', '.pdf', '.txt',
  '.mp4', '.webm', '.ogv', '.ogg', '.mov', '.m4v', '.mp3', '.wav', '.m4a', '.aac']);
const canInline = name => INLINE.has(path.extname(String(name)).toLowerCase());
function uploadHeaders(res, file) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!canInline(file)) res.setHeader('Content-Disposition', 'attachment');
}

module.exports = { Limiter, isLocalIp, cleanIp, canInline, uploadHeaders };
