// Draws the extension icon (shield with two comment slashes) as PNGs without any image library.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// shape in a 24x24 design space (same as the SVG logo)
function inShield(x, y) {
  if (y < 2 || y > 22) return false;
  // top edge: from (4,5) up to (12,2) and down to (20,5)
  const top = x < 12 ? 5 - (x - 4) * (3 / 8) : 2 + (x - 12) * (3 / 8);
  if (y < top) return false;
  if (y <= 11) return x >= 4 && x <= 20;
  // lower curve narrowing to the tip at (12,22)
  const t = (y - 11) / 11;
  const half = 8 * Math.sqrt(Math.max(0, 1 - t * t * 0.98)) * (1 - 0.25 * t);
  return Math.abs(x - 12) <= half;
}
function onSlash(x, y) {
  const seg = (x0, y0, x1, y1) => {
    const dx = x1 - x0, dy = y1 - y0;
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)) <= 1.05;
  };
  return seg(10.2, 8, 8.2, 16) || seg(15.8, 8, 13.8, 16);
}

export function makeIcons(dir) {
  for (const size of [16, 32, 48, 128]) {
    const buf = Buffer.alloc(size * size * 4);
    const ss = 4;
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        let cover = 0, white = 0;
        for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
          const x = ((px + (sx + 0.5) / ss) / size) * 24;
          const y = ((py + (sy + 0.5) / ss) / size) * 24;
          if (inShield(x, y)) { cover++; if (onSlash(x, y)) white++; }
        }
        const a = cover / (ss * ss);
        const w = cover ? white / cover : 0;
        const t = (px + py) / (2 * size);
        const r = 99 + (67 - 99) * t, g = 102 + (56 - 102) * t, b = 241 + (202 - 241) * t; // #6366f1 -> #4338ca
        const i = (py * size + px) * 4;
        buf[i] = Math.round(r + (255 - r) * w);
        buf[i + 1] = Math.round(g + (255 - g) * w);
        buf[i + 2] = Math.round(b + (255 - b) * w);
        buf[i + 3] = Math.round(a * 255);
      }
    }
    writeFileSync(join(dir, `icon${size}.png`), png(size, buf));
  }
}
