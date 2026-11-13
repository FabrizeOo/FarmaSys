import { afterEach, describe, expect, it, vi } from 'vitest'
import { addDays, isExpired, isValidIsoDate, limaDate, nowIso } from '@shared/dates'

afterEach(() => vi.useRealTimers())

describe('limaDate UTC-5', () => {
  it.each([
    ['2026-11-14T04:59:59.999Z', '2026-11-13'],
    ['2026-11-14T05:00:00.000Z', '2026-11-14'],
    ['2027-01-01T00:00:00.000Z', '2026-12-31'],
    ['2027-01-01T05:00:00.000Z', '2027-01-01'],
    ['2024-03-01T04:59:59.999Z', '2024-02-29'],
    ['2024-03-01T05:00:00.000Z', '2024-03-01'],
    ['2026-07-01T04:59:59.999Z', '2026-06-30']
  ])('convierte %s en %s', (instant, expected) => {
    expect(limaDate(new Date(instant))).toBe(expected)
  })

  it('usa el reloj actual de Lima sin depender de la zona horaria de la maquina', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T04:59:59.999Z'))
    expect(limaDate()).toBe('2026-12-31')
    expect(nowIso()).toBe('2027-01-01T04:59:59.999Z')
    vi.setSystemTime(new Date('2027-01-01T05:00:00.000Z'))
    expect(limaDate()).toBe('2027-01-01')
  })
})

describe('isValidIsoDate', () => {
  it.each(['2024-02-29', '2000-02-29', '2026-12-31', '2026-04-30', '0100-01-01', '9999-12-31'])('acepta fecha real %s', (value) => {
    expect(isValidIsoDate(value)).toBe(true)
  })

  it.each([
    '2026-02-29', '1900-02-29', '2100-02-29', '2026-02-30', '2026-04-31',
    '2026-00-01', '2026-13-01', '2026-01-00', '2026-01-32',
    '', '2026-1-01', '26-01-01', '2026-01-01T00:00:00Z', ' 2026-01-01', '2026-01-01\n'
  ])('rechaza fecha imposible o no canonica %s', (value) => {
    expect(isValidIsoDate(value)).toBe(false)
  })

  // BUG: Date.UTC interpreta los anios 00..99 como 1900..1999.
  it('acepta el anio ISO 0099 sin convertirlo implicitamente en 1999', () => {
    expect(isValidIsoDate('0099-01-01')).toBe(true)
  })
})

describe('addDays', () => {
  it.each([
    ['2024-02-28', 1, '2024-02-29'], ['2024-02-28', 2, '2024-03-01'],
    ['2023-02-28', 1, '2023-03-01'], ['2000-02-28', 1, '2000-02-29'],
    ['1900-02-28', 1, '1900-03-01'], ['2024-03-01', -1, '2024-02-29'],
    ['2026-12-31', 1, '2027-01-01'], ['2027-01-01', -1, '2026-12-31'],
    ['2026-04-30', 1, '2026-05-01'], ['2024-01-01', 366, '2025-01-01'],
    ['2025-01-01', -366, '2024-01-01'], ['2026-11-13', 0, '2026-11-13']
  ])('%s mas %i dias es %s', (date, days, expected) => {
    expect(addDays(date, days)).toBe(expected)
  })

  it.each(['2026-02-30', '2026-13-01', '', '2026-1-1'])('rechaza fecha de entrada %s', (value) => {
    expect(() => addDays(value, 1)).toThrow()
  })

  // BUG: dias fraccionarios se truncan silenciosamente en el constructor Date.
  it('rechaza una cantidad de dias no entera', () => {
    expect(() => addDays('2026-01-01', 0.5)).toThrow()
  })
})

describe('isExpired', () => {
  it('considera vencido solo lo anterior a hoy, incluido el cambio de anio', () => {
    expect(isExpired('2026-12-31', '2027-01-01')).toBe(true)
    expect(isExpired('2027-01-01', '2027-01-01')).toBe(false)
    expect(isExpired('2027-01-02', '2027-01-01')).toBe(false)
    expect(isExpired('2024-02-29', '2024-03-01')).toBe(true)
  })

  it('cambia el vencimiento exactamente a medianoche en Lima', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-14T04:59:59.999Z'))
    expect(isExpired('2026-11-13')).toBe(false)
    vi.setSystemTime(new Date('2026-11-14T05:00:00.000Z'))
    expect(isExpired('2026-11-13')).toBe(true)
  })
})
