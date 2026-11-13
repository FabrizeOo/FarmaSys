import { describe, expect, it } from 'vitest'
import {
  allocate, assertCents, divRound, formatSoles, MoneyError, mulInt,
  parseSoles, percentOf, sumCents, toDecimalString
} from '@shared/money'

function seededRandom(seed: number): (max: number) => number {
  let state = seed >>> 0
  return (max) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % max
  }
}

// Oraculo independiente: cocientes y residuos exactos, sin aritmetica float.
function referenceAllocation(total: number, weights: readonly number[]): number[] {
  const effective = weights.every((w) => w === 0) ? weights.map(() => 1n) : weights.map(BigInt)
  const denominator = effective.reduce((a, b) => a + b, 0n)
  const magnitude = BigInt(Math.abs(total))
  const parts = effective.map((weight, index) => ({
    index, value: magnitude * weight / denominator, remainder: magnitude * weight % denominator
  }))
  let remaining = magnitude - parts.reduce((a, p) => a + p.value, 0n)
  const ranked = [...parts].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)
  for (const part of ranked) {
    if (remaining === 0n) break
    part.value += 1n
    remaining -= 1n
  }
  return parts.map((p) => (total < 0 ? -1 : 1) * Number(p.value))
}

describe('divRound', () => {
  it.each([
    [1, 2, 1], [-1, 2, -1], [5, 2, 3], [-5, 2, -3],
    [4, 3, 1], [-4, 3, -1], [5, 3, 2], [-5, 3, -2],
    [6, 3, 2], [0, 7, 0], [Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER]
  ])('redondea %i / %i a %i', (a, b, expected) => {
    expect(divRound(a, b)).toBe(expected)
  })

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rechaza divisor %s', (b) => {
    expect(() => divRound(1, b)).toThrow(MoneyError)
  })

  it('coincide con un oraculo BigInt en 500 casos, incluidos enteros cercanos al limite', () => {
    const random = seededRandom(0xd1a1de)
    for (let i = 0; i < 500; i++) {
      const a = (i % 2 ? -1 : 1) * (Number.MAX_SAFE_INTEGER - random(1_000_000))
      const b = random(100_000) + 1
      const magnitude = BigInt(Math.abs(a))
      const divisor = BigInt(b)
      const expected = (a < 0 ? -1 : 1) * Number((magnitude + divisor / 2n) / divisor)
      expect(divRound(a, b), `caso ${i}: ${a}/${b}`).toBe(expected)
    }
  })
})

describe('conversion de soles', () => {
  it.each([
    ['0', 0], ['0.01', 1], ['0,29', 29], ['12.5', 1250], ['-0.01', -1],
    [' S/ 0012,05 ', 1205], ['s/ -12.50', -1250], ['9999999999999.99', 999999999999999]
  ])('convierte %s a %i centimos exactos', (text, expected) => {
    expect(parseSoles(text)).toBe(expected)
  })

  it.each(['', 'S/', '.50', '1.', '1.001', '1,000.00', '1e3', '+1', '--1', 'NaN', 'Infinity', '10000000000000'])('rechaza %s', (text) => {
    expect(() => parseSoles(text)).toThrow(MoneyError)
  })

  it.each([
    [0, '0.00', 'S/ 0.00'], [1, '0.01', 'S/ 0.01'], [-1, '-0.01', '-S/ 0.01'],
    [123450, '1234.50', 'S/ 1,234.50'], [-123456789, '-1234567.89', '-S/ 1,234,567.89'],
    [Number.MAX_SAFE_INTEGER, '90071992547409.91', 'S/ 90,071,992,547,409.91']
  ])('formatea %i conservando los centimos', (cents, decimal, display) => {
    expect(toDecimalString(cents)).toBe(decimal)
    expect(formatSoles(cents)).toBe(display)
  })

  it('hace ida y vuelta en 500 importes con semilla fija', () => {
    const random = seededRandom(0x501e5)
    for (let i = 0; i < 500; i++) {
      const cents = (i % 2 ? -1 : 1) * random(1_000_000_000)
      expect(parseSoles(toDecimalString(cents))).toBe(cents)
    }
  })

  it.each([NaN, Infinity, -Infinity, 0.1, Number.MAX_SAFE_INTEGER + 1])('rechaza centimos no seguros %s en las APIs monetarias', (bad) => {
    for (const operation of [
      () => assertCents(bad), () => divRound(bad, 2), () => formatSoles(bad),
      () => toDecimalString(bad), () => sumCents([bad]), () => allocate(bad, [1])
    ]) expect(operation).toThrow(MoneyError)
  })
})

describe('allocate por mayor residuo', () => {
  it.each([
    { total: 10, weights: [1, 1, 1], expected: [4, 3, 3] },
    { total: -10, weights: [1, 1, 1], expected: [-4, -3, -3] },
    { total: 7, weights: [0, 0, 0], expected: [3, 2, 2] },
    { total: -7, weights: [0, 0, 0], expected: [-3, -2, -2] },
    { total: 5, weights: [0, 2, 3], expected: [0, 2, 3] },
    { total: 2, weights: [1, 3, 3], expected: [0, 1, 1] },
    { total: 0, weights: [2, 0, 3], expected: [0, 0, 0] },
    { total: Number.MAX_SAFE_INTEGER, weights: [1], expected: [Number.MAX_SAFE_INTEGER] }
  ])('reparte $total con pesos $weights', ({ total, weights, expected }) => {
    const original = [...weights]
    expect(allocate(total, weights)).toEqual(expected)
    expect(weights).toEqual(original)
  })

  it('conserva sum(allocate) == total y coincide con BigInt para 500 casos con semilla fija', () => {
    const random = seededRandom(0xfa4a5)
    for (let i = 0; i < 500; i++) {
      const total = (i % 2 ? -1 : 1) * random(1_000_000_000)
      const weights = Array.from({ length: 1 + random(20) }, () => i % 11 === 0 ? 0 : random(1_000_000))
      const result = allocate(total, weights)
      expect(result.reduce((a, b) => a + b, 0), `suma, caso ${i}`).toBe(total)
      expect(result, `mayor residuo, caso ${i}`).toEqual(referenceAllocation(total, weights))
      expect(result.every(Number.isSafeInteger)).toBe(true)
    }
  })

  it('solo permite destinatarios vacios para total cero', () => {
    expect(allocate(0, [])).toEqual([])
    expect(() => allocate(1, [])).toThrow(MoneyError)
    expect(() => allocate(-1, [])).toThrow(MoneyError)
  })

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rechaza peso %s', (weight) => {
    expect(() => allocate(100, [1, weight])).toThrow(MoneyError)
  })

  it('lanza antes de multiplicar fuera del rango seguro', () => {
    expect(() => allocate(Number.MAX_SAFE_INTEGER, [2, 1])).toThrow(MoneyError)
    expect(() => mulInt(Number.MAX_SAFE_INTEGER, 2)).toThrow(MoneyError)
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow(MoneyError)
  })
})

describe('sumas y porcentajes', () => {
  it('suma ceros y negativos y redondea porcentajes simetricamente', () => {
    expect(sumCents([])).toBe(0)
    expect(sumCents([100, -20, -80])).toBe(0)
    expect(percentOf(25, 1800)).toBe(5)
    expect(percentOf(-25, 1800)).toBe(-5)
    expect(percentOf(999, 0)).toBe(0)
  })

  // BUG: un acumulador inseguro pierde un centimo y luego vuelve al rango seguro sin lanzar.
  it('no pierde precision al cancelar una suma intermedia que desborda', () => {
    const operation = () => sumCents([Number.MAX_SAFE_INTEGER, 2, -2])
    // Son admisibles un resultado exacto o un rechazo explicito del desbordamiento.
    let actual: number
    try { actual = operation() } catch (error) {
      expect(error).toBeInstanceOf(MoneyError)
      return
    }
    expect(actual).toBe(Number.MAX_SAFE_INTEGER)
  })
})
