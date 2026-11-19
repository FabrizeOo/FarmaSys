import { describe, expect, it } from 'vitest'
import { amountInWords, sunatQrText } from '@shared/sales'

describe('amountInWords (céntimos enteros)', () => {
  it.each([
    [0, 'CERO CON 00/100'],
    [100, 'UNO CON 00/100'],
    [2100, 'VEINTIUNO CON 00/100'],
    [10_000, 'CIEN CON 00/100'],
    [10_100, 'CIENTO UNO CON 00/100'],
    [100_000, 'MIL CON 00/100'],
    [100_100, 'MIL UNO CON 00/100'],
    [2_100_000, 'VEINTIUN MIL CON 00/100'],
    [100_000_000, 'UN MILLÓN CON 00/100'],
    [250_000_050, 'DOS MILLONES QUINIENTOS MIL CON 50/100'],
    [1, 'CERO CON 01/100'],
    [105, 'UNO CON 05/100'],
    [199, 'UNO CON 99/100'],
    [16_023, 'CIENTO SESENTA CON 23/100']
  ])('convierte %i a SON: %s SOLES', (cents, expected) => {
    expect(amountInWords(cents)).toBe(`SON: ${expected} SOLES`)
  })
})

const qrInput: Parameters<typeof sunatQrText>[0] = {
  ruc: '20123456789', docType: 'factura', series: 'F001', number: 42,
  igvCents: 360, totalCents: 2360, issueDate: '2026-11-17',
  customerDocType: 'RUC', customerDocNumber: '20987654321', hash: 'HASH123='
}

describe('sunatQrText', () => {
  it('conserva el orden de campos, separadores y barra final', () => {
    const text = sunatQrText(qrInput)
    expect(text).toBe('20123456789|01|F001|42|3.60|23.60|2026-11-17|6|20987654321|HASH123=|')
    expect(text.split('|')).toHaveLength(11)
    expect(text.endsWith('|')).toBe(true)
  })

  it.each([
    ['factura', '01'], ['boleta', '03'], ['nota_credito', '07']
  ] as const)('asigna a %s el código SUNAT %s', (docType, code) => {
    expect(sunatQrText({ ...qrInput, docType }).split('|')[1]).toBe(code)
  })

  it.each([
    [0, 0, '0.00', '0.00'],
    [1, 105, '0.01', '1.05'],
    [1800, 11_800, '18.00', '118.00'],
    [99_999, 1_234_567, '999.99', '12345.67']
  ])('expresa IGV %i y total %i con dos decimales y sin separador de miles', (igvCents, totalCents, igv, total) => {
    expect(sunatQrText({ ...qrInput, igvCents, totalCents }).split('|').slice(4, 6)).toEqual([igv, total])
  })

  it('usa guiones cuando no hay documento del cliente y conserva el hash vacío', () => {
    expect(sunatQrText({ ...qrInput, customerDocType: null, customerDocNumber: null, hash: null }))
      .toBe('20123456789|01|F001|42|3.60|23.60|2026-11-17|-|-||')
  })

  it('usa el código 0 del catálogo para SIN_DOC y guion para el número ausente', () => {
    expect(sunatQrText({ ...qrInput, customerDocType: 'SIN_DOC', customerDocNumber: null }).split('|').slice(7, 9))
      .toEqual(['0', '-'])
  })

  it.each([['DNI', '1'], ['CE', '4'], ['PASAPORTE', '7']] as const)('codifica documento %s como %s', (customerDocType, code) => {
    expect(sunatQrText({ ...qrInput, customerDocType }).split('|')[7]).toBe(code)
  })

  // Regresión (bug hallado por Codex, corregido).
  it('usa guion también cuando el número de documento es una cadena vacía', () => {
    expect(sunatQrText({ ...qrInput, customerDocType: 'SIN_DOC', customerDocNumber: '' }).split('|')[8]).toBe('-')
  })
})
