import { describe, expect, it } from 'vitest'
import { PHARMACY_UNITS, canonicalUnitName, unitKey } from '../../src/shared/units'
import { productInputSchema } from '../../src/shared/catalog'

describe('catálogo de unidades', () => {
  it('no tiene nombres repetidos (ni por tildes o mayúsculas)', () => {
    const keys = PHARMACY_UNITS.map((u) => unitKey(u.name))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('incluye las unidades básicas de farmacia', () => {
    for (const n of ['unidad', 'tableta', 'cápsula', 'sobre', 'blíster', 'caja', 'frasco', 'ampolla', 'tubo', 'ml']) {
      expect(PHARMACY_UNITS.some((u) => u.name === n)).toBe(true)
    }
  })

  it('normaliza a la forma del catálogo y respeta las unidades propias', () => {
    expect(canonicalUnitName('BLISTER')).toBe('blíster')
    expect(canonicalUnitName('  Capsula  ')).toBe('cápsula')
    expect(canonicalUnitName('tableta   recubierta')).toBe('tableta recubierta')
    expect(canonicalUnitName('Caja dispensadora')).toBe('Caja dispensadora')
  })

  it('el esquema del producto detecta "Blister" y "blíster" como la misma unidad', () => {
    const base = {
      name: 'Prueba', taxAffectation: 'gravado', saleCondition: 'libre', minStock: 0, active: true, isGeneric: false,
      barcodes: [{ barcode: '7750000000001', unitName: 'BLISTER' }]
    }
    const dup = productInputSchema.safeParse({
      ...base,
      units: [
        { name: 'tableta', factor: 1, priceCents: 50 },
        { name: 'Blister', factor: 10, priceCents: 400 },
        { name: 'blíster', factor: 20, priceCents: 700 }
      ]
    })
    expect(dup.success).toBe(false)
    const ok = productInputSchema.safeParse({ ...base, units: [{ name: 'Tableta', factor: 1, priceCents: 50 }, { name: 'Blister', factor: 10, priceCents: 400 }] })
    if (!ok.success) throw new Error(JSON.stringify(ok.error.issues))
    expect(ok.data.units.map((u) => u.name)).toEqual(['tableta', 'blíster'])
    expect(ok.data.barcodes[0]?.unitName).toBe('blíster')
  })
})
