// Generates the ApplyForge toolbar icons (an anvil with a spark) as PNGs with no third-party assets or packages.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
const BG = [255, 247, 237, 255], ANVIL = [31, 41, 55, 255], SPARK = [234, 88, 12, 255];
const anvil = [[0.08, 0.42], [0.86, 0.42], [0.86, 0.54], [0.68, 0.58], [0.6, 0.68], [0.76, 0.84], [0.26, 0.84], [0.42, 0.68], [0.36, 0.58], [0.2, 0.55], [0.08, 0.47]];
const spark = []; // 4-point star
for (let i = 0; i < 8; i += 1) { const a = (Math.PI / 4) * i - Math.PI / 2; const r = i % 2 ? 0.055 : 0.17; spark.push([0.66 + r * Math.cos(a), 0.22 + r * Math.sin(a)]); }

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
function inRounded(x, y, r = 0.2) {
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function colorAt(x, y) {
  if (inside(spark, x, y)) return SPARK;
  if (inside(anvil, x, y)) return ANVIL;
  if (inRounded(x, y)) return BG;
  return [0, 0, 0, 0];
}
function render(size) {
  const ss = 4, px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < ss; sy += 1) for (let sx = 0; sx < ss; sx += 1) {
      const c = colorAt((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
      acc[0] += c[0] * c[3]; acc[1] += c[1] * c[3]; acc[2] += c[2] * c[3]; acc[3] += c[3];
    }
    const o = (y * size + x) * 4, a = acc[3];
    px[o] = a ? Math.round(acc[0] / a) : 0; px[o + 1] = a ? Math.round(acc[1] / a) : 0; px[o + 2] = a ? Math.round(acc[2] / a) : 0; px[o + 3] = Math.round(a / (ss * ss));
  }
  return px;
}
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const raw = render(size), rows = [];
  for (let y = 0; y < size; y += 1) rows.push(Buffer.from([0]), raw.subarray(y * size * 4, (y + 1) * size * 4));
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
mkdirSync(OUT, { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(join(OUT, `icon${s}.png`), png(s));
console.log(`icons written to ${OUT}`);
