import { describe, expect, it } from 'vitest'
import { MoneyError } from '@shared/money'
import { computeChange, computeSale, splitIgv, type LineInput } from '@shared/tax'

const line = (patch: Partial<LineInput> = {}): LineInput => ({
  unitPriceCents: 11800, quantity: 1, lineDiscountCents: 0, affectation: 'gravado', ...patch
})

describe('splitIgv', () => {
  it.each([
    [11800, 1800, 10000, 1800], [-11800, 1800, -10000, -1800],
    [1, 1800, 1, 0], [3, 1800, 3, 0], [4, 1800, 3, 1],
    [1, 10000, 1, 0], [-1, 10000, -1, 0], [999, 0, 999, 0], [0, 1800, 0, 0]
  ])('separa %i a tasa %i', (total, rate, base, igv) => {
    expect(splitIgv(total, rate)).toEqual({ baseCents: base, igvCents: igv })
  })

  it.each([-1, 10001, 1.5, NaN, Infinity])('rechaza tasa %s', (rate) => {
    expect(() => splitIgv(118, rate)).toThrow(MoneyError)
  })

  it('rechaza centimos fraccionarios y productos que desbordan', () => {
    expect(() => splitIgv(1.5, 1800)).toThrow(MoneyError)
    expect(() => splitIgv(Number.MAX_SAFE_INTEGER, 1800)).toThrow(MoneyError)
  })

  it('cumple base + igv == total y un oraculo BigInt en 500 casos con semilla fija', () => {
    let seed = 0x18a0
    for (let i = 0; i < 500; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const total = (i % 2 ? -1 : 1) * (seed % 100_000_000)
      const rate = seed % 10001
      const parts = splitIgv(total, rate)
      const divisor = BigInt(10000 + rate)
      const expectedBase = (total < 0 ? -1 : 1) * Number(
        (BigInt(Math.abs(total)) * 10000n + divisor / 2n) / divisor)
      expect(parts.baseCents + parts.igvCents, `caso ${i}`).toBe(total)
      expect(parts.baseCents, `base, caso ${i}`).toBe(expectedBase)
    }
  })
})

describe('computeSale', () => {
  it('descuenta sobre precios con IGV incluido y conserva las tres afectaciones', () => {
    const result = computeSale([
      line({ quantity: 2, lineDiscountCents: 1180 }),
      line({ unitPriceCents: 11800, affectation: 'exonerado' }),
      line({ unitPriceCents: 11800, affectation: 'inafecto' })
    ], 4602)
    expect(result.lines.map((l) => l.globalDiscountCents)).toEqual([2242, 1180, 1180])
    expect(result.lines.map((l) => l.totalCents)).toEqual([20178, 10620, 10620])
    expect(result.lines.map((l) => l.baseCents)).toEqual([17100, 10620, 10620])
    expect(result.lines.map((l) => l.igvCents)).toEqual([3078, 0, 0])
    expect(result.lines.map((l) => l.sunatAffectationCode)).toEqual(['10', '20', '30'])
    expect(result.lines.map((l) => l.igvRateBp)).toEqual([1800, 0, 0])
    expect(result).toMatchObject({
      grossCents: 47200, discountCents: 5782, totalCents: 41418,
      opGravadasCents: 17100, opExoneradasCents: 10620, opInafectasCents: 10620, igvCents: 3078
    })
  })

  it('asigna centimos empatados por orden y no descuenta lineas de neto cero', () => {
    const result = computeSale([
      line({ unitPriceCents: 1, lineDiscountCents: 1 }),
      line({ unitPriceCents: 1 }), line({ unitPriceCents: 1 }), line({ unitPriceCents: 1 })
    ], 2)
    expect(result.lines.map((l) => l.globalDiscountCents)).toEqual([0, 1, 1, 0])
    expect(result.totalCents).toBe(1)
  })

  it('acepta descuento completo, precios cero y venta vacia', () => {
    const result = computeSale([line(), line({ unitPriceCents: 0 })], 11800)
    expect(result.totalCents).toBe(0)
    expect(result.igvCents).toBe(0)
    expect(result.discountCents).toBe(11800)
    expect(computeSale([line({ lineDiscountCents: 11800 })], 0).totalCents).toBe(0)
    expect(computeSale([], 0)).toEqual({
      lines: [], grossCents: 0, discountCents: 0, totalCents: 0,
      opGravadasCents: 0, opExoneradasCents: 0, opInafectasCents: 0, igvCents: 0, igvRateBp: 1800
    })
  })

  it('usa una tasa configurable y no modifica la entrada', () => {
    const inputs = Object.freeze([Object.freeze(line({ unitPriceCents: 1100 }))])
    expect(computeSale(inputs, 0, 1000).lines[0]).toMatchObject({ baseCents: 1000, igvCents: 100, igvRateBp: 1000 })
    expect(computeSale(inputs, 0, 0).lines[0]).toMatchObject({ baseCents: 1100, igvCents: 0 })
    expect(inputs[0]?.unitPriceCents).toBe(1100)
  })

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rechaza cantidad %s', (quantity) => {
    expect(() => computeSale([line({ quantity })], 0)).toThrow(MoneyError)
  })

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rechaza precio y descuento de linea %s', (bad) => {
    expect(() => computeSale([line({ unitPriceCents: bad })], 0)).toThrow(MoneyError)
    expect(() => computeSale([line({ lineDiscountCents: bad })], 0)).toThrow(MoneyError)
    expect(() => computeSale([line()], bad)).toThrow(MoneyError)
  })

  it('rechaza descuentos superiores al bruto de linea o al neto de venta', () => {
    expect(() => computeSale([line({ lineDiscountCents: 11801 })], 0)).toThrow(MoneyError)
    expect(() => computeSale([line({ lineDiscountCents: 100 })], 11701)).toThrow(MoneyError)
    expect(() => computeSale([], 1)).toThrow(MoneyError)
    expect(() => computeSale([line({ unitPriceCents: 0 })], 1)).toThrow(MoneyError)
    expect(() => computeSale([line({ unitPriceCents: Number.MAX_SAFE_INTEGER, quantity: 2 })], 0)).toThrow(MoneyError)
  })

  it('conserva lineas, descuentos y totales en 500 ventas mixtas con semilla fija', () => {
    let seed = 0x5a1e
    const random = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % max
    }
    const affectations = ['gravado', 'exonerado', 'inafecto'] as const
    for (let i = 0; i < 500; i++) {
      const inputs = Array.from({ length: 1 + random(12) }, () => {
        const unitPriceCents = random(100_000)
        const quantity = 1 + random(20)
        return line({ unitPriceCents, quantity,
          lineDiscountCents: random(unitPriceCents * quantity + 1),
          affectation: affectations[random(3)]!
        })
      })
      const gross = inputs.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0)
      const ownDiscount = inputs.reduce((sum, l) => sum + l.lineDiscountCents, 0)
      const globalDiscount = random(gross - ownDiscount + 1)
      const sale = computeSale(inputs, globalDiscount, random(10001))
      expect(sale.grossCents).toBe(gross)
      expect(sale.discountCents).toBe(ownDiscount + globalDiscount)
      expect(sale.totalCents).toBe(gross - ownDiscount - globalDiscount)
      expect(sale.lines.reduce((sum, l) => sum + l.globalDiscountCents, 0)).toBe(globalDiscount)
      expect(sale.lines.reduce((sum, l) => sum + l.totalCents, 0)).toBe(sale.totalCents)
      expect(sale.lines.reduce((sum, l) => sum + l.igvCents, 0)).toBe(sale.igvCents)
      for (const [index, affectation] of affectations.entries()) {
        const base = sale.lines.filter((l) => l.affectation === affectation).reduce((sum, l) => sum + l.baseCents, 0)
        expect([sale.opGravadasCents, sale.opExoneradasCents, sale.opInafectasCents][index]).toBe(base)
      }
      expect(sale.opGravadasCents + sale.opExoneradasCents + sale.opInafectasCents + sale.igvCents).toBe(sale.totalCents)
      for (const result of sale.lines) {
        expect(result.baseCents + result.igvCents, `venta ${i}`).toBe(result.totalCents)
        expect(result.totalCents).toBe(result.grossCents - result.lineDiscountCents - result.globalDiscountCents)
        expect(result.totalCents).toBeGreaterThanOrEqual(0)
        if (result.affectation !== 'gravado') expect(result.igvCents).toBe(0)
      }
    }
  })

  // BUG: las sumas de la venta no se validan aunque cada linea sea segura.
  it('rechaza el desbordamiento de totales entre dos lineas exoneradas', () => {
    expect(() => computeSale([
      line({ unitPriceCents: Number.MAX_SAFE_INTEGER, affectation: 'exonerado' }),
      line({ unitPriceCents: Number.MAX_SAFE_INTEGER, affectation: 'exonerado' })
    ], 0)).toThrow(MoneyError)
  })
})

describe('computeChange', () => {
  it.each([[1180, 2000, 820], [100, 100, 0], [0, 1, 1], [0, 0, 0]])('calcula vuelto de %i pagado con %i', (total, paid, expected) => {
    expect(computeChange(total, paid)).toBe(expected)
  })

  it('rechaza pago insuficiente y entradas no seguras', () => {
    expect(() => computeChange(100, 99)).toThrow(MoneyError)
    for (const bad of [NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => computeChange(bad, 100)).toThrow(MoneyError)
      expect(() => computeChange(100, bad)).toThrow(MoneyError)
    }
  })

  // BUG: dos entradas seguras de signos opuestos producen un vuelto inseguro sin rechazo.
  it('rechaza un vuelto que desborda el rango seguro', () => {
    expect(() => computeChange(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toThrow(MoneyError)
  })
})
