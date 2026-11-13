import { describe, expect, it } from 'vitest'
import {
  BOLETA_ID_THRESHOLD_CENTS,
  boletaRequiresCustomerId,
  isValidCe,
  isValidDni,
  isValidRuc,
  rucCheckDigit
} from '@shared/validators'

// Vectores calculados independientemente con pesos 5,4,3,2,7,6,5,4,3,2.
// Columnas: primeros diez digitos, suma ponderada, digito esperado.
const RUC_VECTORS = [
  ['1012345678', 143, 1], // resto 0: 11 se convierte en 1
  ['1512345678', 163, 2],
  ['1612345678', 167, 9],
  ['1712345678', 171, 5],
  ['2012345678', 148, 6],
  ['2010007097', 89, 0], // resto 1: 10 se convierte en 0
  ['2012345605', 121, 1],
  ['2012345600', 111, 0]
] as const

describe('rucCheckDigit', () => {
  it.each(RUC_VECTORS)('calcula el DV de %s (suma %i) como %i', (base, _sum, expected) => {
    expect(rucCheckDigit(base)).toBe(expected)
  })

  it.each([
    ['1000000000', 6], ['0100000000', 7], ['0010000000', 8],
    ['0001000000', 9], ['0000100000', 4], ['0000010000', 5],
    ['0000001000', 6], ['0000000100', 7], ['0000000010', 8],
    ['0000000001', 9], ['0000000000', 1], ['0000000006', 0],
    ['9999999999', 5]
  ])('aplica el peso posicional y modulo 11 a %s', (base, expected) => {
    expect(rucCheckDigit(base)).toBe(expected)
  })

  it.each([
    '', '123456789', '12345678901', 'abcdefghij', '201234567A',
    ' 2012345678', '2012345678 ', '20123 5678', '20123-5678',
    '2012345678\n', '2012345678\r\n', '２０１２３４５６７８'
  ])('lanza ante una entrada que no tiene exactamente diez digitos ASCII: %j', (input) => {
    expect(() => rucCheckDigit(input)).toThrow()
  })
})

describe('isValidRuc', () => {
  it.each(RUC_VECTORS)('acepta prefijo permitido y DV correcto: %s + %i -> %i', (base, _sum, digit) => {
    expect(isValidRuc(`${base}${digit}`)).toBe(true)
  })

  it.each(RUC_VECTORS)('rechaza los otros nueve digitos verificadores para %s', (base, _sum, correct) => {
    for (let digit = 0; digit <= 9; digit++) {
      if (digit !== correct) expect(isValidRuc(`${base}${digit}`)).toBe(false)
    }
  })

  // Estos numeros tienen DV correcto; solo el prefijo debe causar el rechazo.
  it.each([
    '00123456785', '11123456787', '18123456781',
    '19123456788', '21123456782', '99123456781'
  ])('rechaza el prefijo no permitido aunque el DV sea correcto: %s', (ruc) => {
    expect(isValidRuc(ruc)).toBe(false)
  })

  it.each([
    '', '2012345678', '201234567860', '00000000000',
    '2012345678A', 'A0123456786', 'abcdefghijk',
    ' 20123456786', '20123456786 ', '20123 56786', '2012345678 6',
    '20-123456786', '20123456786\n', '20123456786\r\n',
    '２０１２３４５６７８６'
  ])('rechaza longitud, caracteres o espacios invalidos: %j', (ruc) => {
    expect(isValidRuc(ruc)).toBe(false)
  })
})

describe('isValidDni', () => {
  it.each(['12345678', '00000001', '01234567', '99999999'])('acepta ocho digitos conservando ceros iniciales: %s', (dni) => {
    expect(isValidDni(dni)).toBe(true)
  })

  it.each([
    '', '1234567', '123456789', '1234567A', 'abcdefgh',
    ' 12345678', '12345678 ', '1234 678', '1234-678',
    '12345678\n', '12345678\r\n', '１２３４５６７８', '١٢٣٤٥٦٧٨'
  ])('rechaza una entrada distinta de ocho digitos ASCII: %j', (dni) => {
    expect(isValidDni(dni)).toBe(false)
  })
})

describe('isValidCe', () => {
  it.each([
    '123456789', '0123456789', '12345678901', '123456789012',
    'A12345678', 'aB12345678', 'AbC123456789', '000000001'
  ])('acepta de nueve a doce caracteres alfanumericos: %s', (ce) => {
    expect(isValidCe(ce)).toBe(true)
  })

  it.each([
    '', '12345678', '1234567890123', 'A1234567', 'A123456789012',
    ' 123456789', '123456789 ', '1234 6789', 'A123-5678',
    'A123_5678', 'A123.5678', 'A123/5678', 'Á12345678',
    '１２３４５６７８９', '123456789\n', '123456789\r\n'
  ])('rechaza longitud o caracteres no admitidos: %j', (ce) => {
    expect(isValidCe(ce)).toBe(false)
  })
})

describe('identificacion del cliente en boletas', () => {
  it('expresa el umbral S/700.00 como 70000 centimos enteros', () => {
    expect(BOLETA_ID_THRESHOLD_CENTS).toBe(70_000)
    expect(Number.isSafeInteger(BOLETA_ID_THRESHOLD_CENTS)).toBe(true)
  })

  // Importes literales: el resultado no se deriva de la constante bajo prueba.
  it.each([
    [0, false], [1, false], [700, false], [69_999, false],
    [70_000, false], [70_001, true], [70_100, true],
    [100_000, true], [Number.MAX_SAFE_INTEGER, true]
  ])('para un total de %i centimos exige documento: %s', (total, expected) => {
    expect(boletaRequiresCustomerId(total)).toBe(expected)
  })
})
