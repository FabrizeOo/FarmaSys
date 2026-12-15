/** Utilidades de imagen sin dependencias (sirven en main, worker y tests). */

export interface ImageInfo {
  mime: 'image/png' | 'image/jpeg'
  width: number
  height: number
}

/** Decodifica un data URL PNG/JPEG en bytes y tipo. Devuelve null si no es uno de esos formatos. */
export function parseImageDataUrl(url: string): { mime: ImageInfo['mime']; bytes: Uint8Array; base64: string } | null {
  const m = /^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
  if (!m || m[2]!.length % 4 !== 0) return null
  let bin: string
  try {
    bin = atob(m[2]!)
  } catch {
    return null
  }
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return { mime: m[1] as ImageInfo['mime'], bytes, base64: m[2]! }
}

/** Ancho y alto en píxeles leyendo la cabecera (PNG: IHDR; JPEG: primer marcador SOF). */
export function imageSize(b: Uint8Array): ImageInfo | null {
  const u16 = (i: number) => (b[i]! << 8) | b[i + 1]!
  const u32 = (i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (b.length >= 24 && PNG_SIG.every((v, i) => b[i] === v)) {
    // El primer bloque debe ser IHDR (bytes 12-15).
    if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null
    const width = u32(16)
    const height = u32(20)
    return width > 0 && height > 0 ? { mime: 'image/png', width, height } : null
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null
      const marker = b[i + 1]!
      if (marker === 0xff) {
        i++
        continue
      }
      // SOF0..SOF15 salvo DHT (C4), JPG (C8) y DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        // El segmento SOF declarado debe caber entero en los datos.
        const len = u16(i + 2)
        if (len < 8 || i + 2 + len > b.length) return null
        const height = u16(i + 5)
        const width = u16(i + 7)
        return width > 0 && height > 0 ? { mime: 'image/jpeg', width, height } : null
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2
        continue
      }
      i += 2 + u16(i + 2)
    }
  }
  return null
}

/** Escala a una altura objetivo conservando la proporción y sin pasar del ancho máximo. */
export function fitImage(info: Pick<ImageInfo, 'width' | 'height'>, targetHeight: number, maxWidth: number): { width: number; height: number } {
  let height = targetHeight
  let width = (info.width / info.height) * height
  if (width > maxWidth) {
    width = maxWidth
    height = (info.height / info.width) * width
  }
  return { width: Math.round(width), height: Math.round(height) }
}
