// Genera resources/icon.png (512×512) sin dependencias: cuadrado redondeado verde con una cruz de farmacia blanca.
// electron-builder lo convierte al .ico del instalador. Uso: node scripts/make-icon.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const S = 512
const GREEN = [5, 150, 105]
const DARK = [4, 120, 87]
const px = Buffer.alloc(S * S * 4)

/** Cobertura (0..1) de un rectángulo redondeado, con suavizado de borde de 1 px. */
function roundRect(x, y, x0, y0, x1, y1, r) {
  const cx = Math.min(Math.max(x, x0 + r), x1 - r)
  const cy = Math.min(Math.max(y, y0 + r), y1 - r)
  const d = Math.hypot(x - cx, y - cy) - r
  return Math.min(1, Math.max(0, 0.5 - d))
}

function blend(i, rgb, a) {
  for (let k = 0; k < 3; k++) px[i + k] = Math.round(px[i + k] * (1 - a) + rgb[k] * a)
  px[i + 3] = Math.max(px[i + 3], Math.round(a * 255))
}

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4
    const fx = x + 0.5
    const fy = y + 0.5
    const bg = roundRect(fx, fy, 16, 16, S - 16, S - 16, 110)
    if (bg <= 0) continue
    // Degradado vertical suave.
    const t = fy / S
    const rgb = GREEN.map((c, k) => Math.round(c * (1 - t) + DARK[k] * t))
    for (let k = 0; k < 3; k++) px[i + k] = rgb[k]
    px[i + 3] = Math.round(bg * 255)
    // Cruz de farmacia.
    const v = roundRect(fx, fy, 206, 106, 306, 406, 26)
    const h = roundRect(fx, fy, 106, 206, 406, 306, 26)
    const cross = Math.max(v, h) * bg
    if (cross > 0) blend(i, [255, 255, 255], cross)
  }
}

function crc32(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(S, 0)
ihdr.writeUInt32BE(S, 4)
ihdr[8] = 8
ihdr[9] = 6
const raw = Buffer.alloc(S * (S * 4 + 1))
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4)
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])
mkdirSync('resources', { recursive: true })
writeFileSync('resources/icon.png', png)
console.log(`resources/icon.png (${png.length} bytes)`)
