'use strict';
// Мінімальний ZIP-архіватор (без стиснення, імена в UTF-8) — щоб вчитель завантажив усі роботи одним файлом.
const fs = require('fs'), zlib = require('zlib');
const { pipeline, Readable } = require('stream');

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * Віддати ZIP, читаючи файли частинами: у пам'яті ніколи немає всього архіву.
 * entries: [{ name: 'Учень/файл.docx', path: '/…', date?: Date }]
 */
function sendZip(res, entries) {
  const list = entries.map(e => ({ ...e, file: Buffer.from(e.name.replace(/\\/g, '/'), 'utf8'), size: fs.statSync(e.path).size }));
  const total = list.reduce((n, e) => n + 76 + 2 * e.file.length + e.size, 22);
  if (total >= 0xFFFFFFFF || list.length >= 0xFFFF) {
    res.removeHeader('Content-Disposition'); return res.status(413).json({ error: 'Архів більший за 4 ГБ. Завантажте роботи частинами: за один урок або для одного учня.' });
  }
  res.setHeader('Content-Length', total);
  // помилка посеред архіву (зник файл, учитель закрив вкладку): обриваємо відповідь, щоб не лишився «ніби цілий» файл
  pipeline(Readable.from(chunks(list), { objectMode: false }), res, e => { if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('Архів робіт:', e.message); });
}
async function* read(e) {
  let n = 0;
  if (e.size) for await (const c of fs.createReadStream(e.path, { end: e.size - 1 })) { n += c.length; yield c; }
  if (n !== e.size) throw new Error('файл змінився під час читання: ' + e.name);
}
async function* chunks(list) {
  const central = []; let offset = 0;
  for (const e of list) {
    let crc = 0; for await (const c of read(e)) crc = zlib.crc32(c, crc);
    crc >>>= 0;
    const { time, date } = dosTime(e.date || new Date()), name = e.file;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.size, 18); local.writeUInt32LE(e.size, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    yield local; yield name; yield* read(e);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name); offset += 30 + name.length + e.size;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length, 8); end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  yield cd; yield end;
}

// Безпечна назва файлу/папки для Windows і Linux
function safeName(s, max = 80) {
  return String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, max) || 'файл';
}

module.exports = { sendZip, safeName };
