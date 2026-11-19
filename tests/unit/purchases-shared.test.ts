import { describe, expect, it } from 'vitest'
import {
  monthsBetween, payablePaymentInputSchema, purchaseAnnulApprovalPayload, purchaseInputSchema,
  purchaseItemInputSchema, suggestedPriceCents, supplierInputSchema
} from '../../src/shared/purchases'

const supplier = {
  ruc: '20100070970', businessName: 'Droguería Prueba SAC', tradeName: null, contactName: null,
  phone: null, email: null, address: null, paymentTermsDays: 30, notes: null, active: true
}
const item = {
  productId: 'product', unitId: 'unit', qtyUnits: 2, bonusUnits: 1, lotCode: 'LOTE-1',
  expiryDate: '2027-12-31', unitCostCents: 1180, discountCents: 360, newSalePriceCents: null
}
const purchase = {
  supplierId: 'supplier', docType: 'factura', docSeries: 'F001', docNumber: '1', issueDate: '2026-11-13',
  paymentCondition: 'contado', dueDate: null, notes: null, items: [item], acceptShortExpiry: false
}

describe('compras: precio sugerido con margen y redondeo hacia arriba a S/ 0.10', () => {
  it.each([
    [0, 3000, 0], [1, 0, 10], [9, 0, 10], [10, 0, 10], [11, 0, 20],
    [100, 3000, 130], [101, 3000, 140], [1, 1, 10], [100, 1, 110],
    [333, 3333, 450], [999, 5000, 1500], [1_000_000_000, 3000, 1_300_000_000]
  ])('costo %i, margen %i bp → %i céntimos', (cost, margin, expected) => {
    expect(suggestedPriceCents(cost, margin)).toBe(expected)
  })
})

describe('compras: meses completos, sin aproximar por días / 30', () => {
  it.each([
    ['2026-01-31', '2026-02-28', 0], ['2024-01-31', '2024-02-29', 0],
    ['2026-01-31', '2026-03-30', 1], ['2026-01-31', '2026-03-31', 2],
    ['2026-02-28', '2026-03-27', 0], ['2026-02-28', '2026-03-28', 1],
    ['2024-02-29', '2025-02-28', 11], ['2024-02-29', '2025-03-01', 12],
    ['2026-11-13', '2027-05-12', 5], ['2026-11-13', '2027-05-13', 6],
    ['2026-12-31', '2027-01-31', 1], ['2026-11-13', '2026-11-13', 0],
    ['2026-11-13', '2026-11-12', -1]
  ])('%s a %s → %i', (from, to, expected) => {
    expect(monthsBetween(from, to)).toBe(expected)
  })
})

describe('schemas independientes de compras y proveedores', () => {
  it.each(['', '2010007097', '201000709700', '20100070971', '99100070970', '20X00070970'])('rechaza RUC inválido %s', (ruc) => {
    const result = supplierInputSchema.safeParse({ ...supplier, ruc })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['ruc'] })]))
  })

  it('acepta RUC válido y normaliza textos opcionales sin perder contacto ni condiciones', () => {
    expect(supplierInputSchema.parse({ ...supplier, ruc: ' 20100070970 ', businessName: ' Droguería SAC ', tradeName: '  ', email: ' contacto@example.com ' }))
      .toEqual({ ...supplier, businessName: 'Droguería SAC', tradeName: null, email: 'contacto@example.com' })
  })

  it('rechaza descuento mayor que el importe pagado, aunque haya bonificaciones', () => {
    const result = purchaseInputSchema.safeParse({ ...purchase, items: [{ ...item, bonusUnits: 100, discountCents: 2361 }] })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['items', 0, 'discountCents'] })]))
  })

  it.each([0, 2360])('acepta descuento %i, incluido el importe completo', (discountCents) => {
    expect(purchaseItemInputSchema.safeParse({ ...item, discountCents }).success).toBe(true)
  })

  it.each([
    { paymentCondition: 'credito', dueDate: null },
    { paymentCondition: 'credito', dueDate: '2026-11-12' },
    { paymentCondition: 'contado', dueDate: '2026-11-12' }
  ])('rechaza condiciones de vencimiento inconsistentes: %j', (patch) => {
    const result = purchaseInputSchema.safeParse({ ...purchase, ...patch })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['dueDate'] })]))
  })

  it.each(['2026-11-13', '2026-12-13'])('acepta crédito con vencimiento %s', (dueDate) => {
    expect(purchaseInputSchema.safeParse({ ...purchase, paymentCondition: 'credito', dueDate }).success).toBe(true)
  })

  it.each([
    { qtyUnits: 0 }, { qtyUnits: 1.5 }, { bonusUnits: -1 }, { bonusUnits: 0.5 },
    { unitCostCents: -1 }, { unitCostCents: 1.5 }, { discountCents: -1 },
    { expiryDate: '2027-02-29' }, { expiryDate: '2026-13-01' }
  ])('rechaza línea inválida %j', (patch) => {
    expect(purchaseItemInputSchema.safeParse({ ...item, ...patch }).success).toBe(false)
  })

  it('normaliza serie vacía a null y conserva bonificaciones en una compra válida', () => {
    expect(purchaseInputSchema.parse({ ...purchase, docSeries: '  ' })).toEqual({ ...purchase, docSeries: null })
  })

  it.each([0, -1, 1.5])('rechaza pago de %s céntimos en el schema', (amountCents) => {
    expect(payablePaymentInputSchema.safeParse({ payableId: 'payable', amountCents, method: 'efectivo', reference: null, paidAt: '2026-11-13' }).success).toBe(false)
  })

  it('el payload aprobado contiene solo compra y motivo normalizado', () => {
    expect(purchaseAnnulApprovalPayload({ purchaseId: 'purchase', reason: '  Error de digitación  ' }))
      .toEqual({ purchaseId: 'purchase', reason: 'Error de digitación' })
  })
})
