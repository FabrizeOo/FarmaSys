import { afterEach, describe, expect, it, vi } from 'vitest'
import { equivalenceKeyFor, lotIdFor, newId, normalizeLotCode } from '@shared/ids'

const PRODUCT_ID = '018f03f6-9d80-7000-8000-000000000001'
const OTHER_PRODUCT_ID = '018f03f6-9d80-7000-8000-000000000002'
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UUID_V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => vi.useRealTimers())

describe('newId', () => {
  it('genera UUID v7 con variante RFC y sin duplicados', () => {
    const ids = Array.from({ length: 100 }, () => newId())
    for (const id of ids) expect(id).toMatch(UUID_V7)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('mantiene el orden lexicografico dentro de un mismo milisegundo', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2099-01-01T00:00:00.000Z'))
    const ids = Array.from({ length: 100 }, () => newId())
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual([...ids].sort())
  })

  it('codifica el tiempo en los primeros 48 bits y ordena instantes sucesivos', () => {
    vi.useFakeTimers()
    const instants = [
      Date.parse('2100-01-01T00:00:00.000Z'),
      Date.parse('2100-01-01T00:00:00.001Z'),
      Date.parse('2100-01-02T00:00:00.000Z')
    ]
    const ids = instants.map((instant) => {
      vi.setSystemTime(instant)
      const id = newId()
      expect(id).toMatch(UUID_V7)
      expect(Number.parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(instant)
      return id
    })
    expect(new Set(ids).size).toBe(instants.length)
    expect(ids).toEqual([...ids].sort())
  })
})

describe('normalizeLotCode', () => {
  it.each([
    ['ab123', 'AB123'],
    ['  ab 12 3  ', 'AB123'],
    ['a-b_1.2/3\\', 'AB123'],
    ['\tab\n12\r3\u00a0', 'AB123'],
    ['ａｂ－１２３', 'AB123'],
    ['ＡＢ＿１２３', 'AB123'],
    ['0', '0'],
    ['000-01', '00001'],
    ['LÓT-01', 'LÓT01']
  ])('normaliza %j como %s sin perder ceros ni acentos', (input, expected) => {
    expect(normalizeLotCode(input)).toBe(expected)
    expect(normalizeLotCode(expected)).toBe(expected)
  })

  it.each(['', ' \t\n\r', '-_./\\', '  - _ . / \\  ', '－＿．／＼'])('rechaza lote vacio tras normalizar %j', (input) => {
    expect(() => normalizeLotCode(input)).toThrow()
  })
})

describe('lotIdFor', () => {
  // Vectores calculados aparte con SHA-1(namespace bytes + nombre UTF-8),
  // ajustando version 5 y variante RFC; no se usa uuid como oraculo.
  it.each([
    ['AB123', '2027-12-31', 'd34a64e7-18e0-597b-8355-0f97de298d19'],
    ['0', '2028-02-29', '561926af-1dd0-5530-a3c6-d1e6e235df5e']
  ])('coincide con el vector UUID v5 para lote %s y vencimiento %s', (code, expiry, expected) => {
    const id = lotIdFor(PRODUCT_ID, code, expiry)
    expect(id).toMatch(UUID_V5)
    expect(id).toBe(expected)
    expect(lotIdFor(PRODUCT_ID, code, expiry)).toBe(expected)
  })

  it.each(['ab123', ' AB-123 ', 'a_b.1/2\\3', 'ａｂ－１２３', 'A\tB 1\n23'])('identifica como el mismo lote la variante %j', (code) => {
    expect(lotIdFor(PRODUCT_ID, code, '2027-12-31')).toBe('d34a64e7-18e0-597b-8355-0f97de298d19')
  })

  it.each([
    [OTHER_PRODUCT_ID, 'AB123', '2027-12-31'],
    [PRODUCT_ID, 'AB124', '2027-12-31'],
    [PRODUCT_ID, 'AB123', '2028-01-01'],
    [PRODUCT_ID, 'AB0123', '2027-12-31']
  ])('distingue producto, codigo o vencimiento: %s / %s / %s', (product, code, expiry) => {
    expect(lotIdFor(product, code, expiry)).not.toBe(lotIdFor(PRODUCT_ID, 'AB123', '2027-12-31'))
  })

  it.each(['', ' -_./\\ '])('rechaza un codigo sin contenido %j', (code) => {
    expect(() => lotIdFor(PRODUCT_ID, code, '2027-12-31')).toThrow()
  })
})

describe('equivalenceKeyFor', () => {
  it('normaliza acentos, mayusculas y espacios de los tres componentes', () => {
    expect(equivalenceKeyFor('  ácido\t acetilsalicílico ', ' 100 \t mg ', ' comprimído\n recubierto '))
      .toBe('ACIDO ACETILSALICILICO|100MG|COMPRIMIDO RECUBIERTO')
  })

  it('trata igual los acentos compuestos y descompuestos', () => {
    expect(equivalenceKeyFor('A\u0301CIDO FO\u0301LICO', '5 mg', 'ca\u0301psula'))
      .toBe(equivalenceKeyFor('ácido fólico', '5mg', 'cápsula'))
  })

  it.each([null, undefined, '', ' \t\n '])('devuelve null si falta el DCI: %j', (dci) => {
    expect(equivalenceKeyFor(dci, '500 mg', 'tableta')).toBeNull()
  })

  it.each([
    [null, null, 'PARACETAMOL||'],
    [undefined, undefined, 'PARACETAMOL||'],
    ['', '  ', 'PARACETAMOL||'],
    [null, 'tableta', 'PARACETAMOL||TABLETA'],
    ['500 mg', undefined, 'PARACETAMOL|500MG|']
  ])('admite campos opcionales: concentracion %j y forma %j', (concentration, form, expected) => {
    expect(equivalenceKeyFor('paracetamol', concentration, form)).toBe(expected)
  })

  it.each([
    ['ibuprofeno', '500 mg', 'tableta'],
    ['paracetamol', '100 mg', 'tableta'],
    ['paracetamol', '500 mg', 'capsula'],
    ['paracetamol', '500 mcg', 'tableta'],
    ['paracetamol', null, 'tableta'],
    ['paracetamol', '500 mg', null]
  ])('distingue cambios en DCI, dosis, unidad o forma: %s / %s / %s', (dci, concentration, form) => {
    expect(equivalenceKeyFor(dci, concentration, form))
      .not.toBe(equivalenceKeyFor('paracetamol', '500 mg', 'tableta'))
  })
})
