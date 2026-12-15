import { describe, expect, it } from 'vitest'
import { fitImage, imageSize, parseImageDataUrl } from '../../src/shared/image'

function png(width = 640, height = 480): Uint8Array {
  const b = Buffer.alloc(24)
  b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

function jpeg(sof = 0xc0, fill = false): Uint8Array {
  // APP0, DQT y DHT contienen incluso FF C0: hay que saltar por longitud.
  const segment = (marker: number) => [0xff, marker, 0, 6, 0xff, 0xc0, 0, 0]
  return Uint8Array.from([
    0xff, 0xd8, ...segment(0xe0), ...segment(0xdb), ...segment(0xc4),
    ...(fill ? [0xff, 0xff] : []),
    0xff, sof, 0, 11, 8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0,
    0xff, 0xd9
  ])
}

describe('imageSize', () => {
  it('lee ancho y alto big endian de IHDR, incluidos valores mayores de 65535', () => {
    expect(imageSize(png(70000, 35000))).toEqual({ mime: 'image/png', width: 70000, height: 35000 })
  })

  it.each([0xc0, 0xc2])('lee SOF %i tras APP0, DQT y DHT', sof => {
    expect(imageSize(jpeg(sof))).toEqual({ mime: 'image/jpeg', width: 640, height: 480 })
  })

  it('salta bytes FF de relleno antes de SOF', () => {
    expect(imageSize(jpeg(0xc2, true))).toEqual({ mime: 'image/jpeg', width: 640, height: 480 })
  })

  it.each([
    new Uint8Array(), Uint8Array.from([1, 2, 3, 4]), png().slice(0, 23),
    jpeg().slice(0, 33), png(0, 3), png(3, 0),
    Uint8Array.from([0xff, 0xd8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
    Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0, 0, 0, 0])
  ])('devuelve null para basura, dimensiones cero o datos truncados (%#)', bytes => {
    expect(imageSize(bytes)).toBeNull()
  })

  it('termina ante muchos segmentos JPEG de longitud cero', () => {
    const bytes = Uint8Array.from([0xff, 0xd8, ...Array.from({ length: 1000 }, () => [0xff, 0xe0, 0, 0]).flat()])
    expect(imageSize(bytes)).toBeNull()
  }, 1000)

  // Corregido: se valida la firma PNG completa y el bloque IHDR.
  it('rechaza una falsa cabecera PNG sin firma completa ni IHDR', () => {
    const b = png()
    b[4] = 0
    b.set([0, 0, 0, 0], 12)
    expect(imageSize(b)).toBeNull()
  })

  // Corregido: el segmento SOF declarado debe caber en los datos.
  it('rechaza un segmento SOF truncado con longitud declarada excesiva', () => {
    const b = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 100, 8, 0, 10, 0, 20, 1])
    expect(imageSize(b)).toBeNull()
  })
})

describe('parseImageDataUrl', () => {
  it.each(['image/png', 'image/jpeg'])('decodifica bytes y conserva base64 para %s', mime => {
    const bytes = Uint8Array.from([0, 127, 128, 254, 255])
    const base64 = Buffer.from(bytes).toString('base64')
    expect(parseImageDataUrl(`data:${mime};base64,${base64}`)).toEqual({ mime, bytes, base64 })
  })

  it.each([
    'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/gif;base64,R0lGODlh',
    'javascript:alert(1)', 'data:image/png;base64,', 'data:image/png;base64,@@@',
    'data:image/png;base64,YQ===', 'data:image/png;base64,Y=Q=',
    'data:image/png;base64,Y Q==', 'data:image/png;base64,YQ==\n',
    ' data:image/png;base64,YQ==', 'data:image/png;base64,YQ=="',
    "data:image/png;base64,YQ=='"
  ])('rechaza URL inseguro o base64 invalido: %s', url => {
    expect(parseImageDataUrl(url)).toBeNull()
  })

  // Corregido: base64 de longitud inválida devuelve null sin lanzar.
  it('devuelve null sin lanzar para base64 de longitud imposible', () => {
    expect(parseImageDataUrl('data:image/png;base64,A')).toBeNull()
  })
})

describe('fitImage', () => {
  it('conserva proporcion al escalar a la altura objetivo', () => {
    expect(fitImage({ width: 640, height: 480 }, 60, 200)).toEqual({ width: 80, height: 60 })
    expect(fitImage({ width: 100, height: 200 }, 60, 200)).toEqual({ width: 30, height: 60 })
  })
  it('reduce tambien la altura al limitar el ancho', () => {
    expect(fitImage({ width: 800, height: 200 }, 60, 120)).toEqual({ width: 120, height: 30 })
  })
  it('redondea las dimensiones y acepta el ancho limite exacto', () => {
    expect(fitImage({ width: 10, height: 3 }, 10, 100)).toEqual({ width: 33, height: 10 })
    expect(fitImage({ width: 2, height: 1 }, 50, 100)).toEqual({ width: 100, height: 50 })
  })
})
