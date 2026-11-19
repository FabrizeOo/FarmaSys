import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { adjustmentApprovalAction, adjustmentApprovalPayload, adjustmentInputSchema, countScopeSchema } from '../../src/shared/inventory'
import { confirmCount, countApprovalData, getCount, kardex, registerAdjustment, setCounted, startCount } from '../../src/main/domains/inventory/service'
import { lotBalance } from '../../src/main/domains/inventory/ledger'
import { rebuildSearchIndex, saveProduct, searchProducts } from '../../src/main/domains/products/service'
import { approve, authDb, AT, context, createProduct, expectStockMatchesLedger, lot, move, NOW, productData, session } from './helpers/catalog-db'

/** Regresiones de la revisión Codex de la fase 4. */
describe('regresiones fase 4', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => {
    f = await authDb()
  })
  afterEach(() => f.close())

  it('recontar un lote vendido durante la toma no descuenta la venta dos veces', async () => {
    const p = createProduct(f.db)
    const l = lot(f.db, p)
    move(f.db, p, l, 10, 10000)
    const id = startCount(f.db, session(), countScopeSchema.parse({}), NOW)
    // Se venden 4 después de generar la lista y antes de contar; en el estante quedan 6.
    move(f.db, p, l, -4, null, { at: new Date(NOW + 1000).toISOString() })
    const item = getCount(f.db, 'branch', id).lines[0]!
    expect(item.expectedBase).toBe(6)
    setCounted(f.db, session(), id, item.id, 6, AT)
    const pin = await approve(f.db, 'inventario.toma_fisica', countApprovalData(f.db, id))
    expect(confirmCount(f.db, session(), id, pin, NOW + 2000)).toEqual({ adjustments: 0 })
    expect(lotBalance(f.db, 'branch', l)).toBe(6)
    expectStockMatchesLedger(f.db)
  })

  it('una diferencia real tras una venta se calcula contra el saldo al momento de contar', async () => {
    const p = createProduct(f.db)
    const l = lot(f.db, p)
    move(f.db, p, l, 10, 10000)
    const id = startCount(f.db, session(), countScopeSchema.parse({}), NOW)
    move(f.db, p, l, -4, null, { at: new Date(NOW + 1000).toISOString() })
    const item = getCount(f.db, 'branch', id).lines[0]!
    setCounted(f.db, session(), id, item.id, 5, AT)
    // Venta posterior al conteo: ya está reflejada en el estante y en el sistema.
    move(f.db, p, l, -1, null, { at: new Date(NOW + 1500).toISOString() })
    const pin = await approve(f.db, 'inventario.toma_fisica', countApprovalData(f.db, id))
    confirmCount(f.db, session(), id, pin, NOW + 2000)
    expect(lotBalance(f.db, 'branch', l)).toBe(4)
  })

  it('el kardex lista también los lotes agotados para filtrarlos', () => {
    const p = createProduct(f.db)
    const a = lot(f.db, p, 'AGOTADO')
    move(f.db, p, a, 5, 10000)
    move(f.db, p, a, -5)
    const page = kardex(f.db, 'branch', { productId: p, lotId: null, from: null, to: null }, false)
    expect(page.lots.map((x) => x.lotId)).toEqual([a])
  })

  it('el código interno exacto aparece antes que coincidencias por nombre', () => {
    createProduct(f.db, { name: 'Paracetamol', internalCode: 'X1' })
    const exact = createProduct(f.db, { name: 'Otro producto', internalCode: 'PAR' })
    expect(searchProducts(f.db, context(), { q: 'PAR', filter: 'todos', categoryId: null, limit: 10 })[0]?.id).toBe(exact)
  })

  it('el correlativo automático ignora códigos manuales con sufijo no numérico', () => {
    createProduct(f.db, { internalCode: 'P123-TEST' })
    const s = session()
    const first = saveProduct(f.db, s, null, productData({ internalCode: '' }), { canEditPrices: true })
    const second = saveProduct(f.db, s, null, productData({ internalCode: '' }), { canEditPrices: true })
    const codes = f.db.$client.prepare('SELECT internal_code AS c FROM products WHERE id IN (?, ?) ORDER BY c').all(first, second)
    expect(codes).toEqual([{ c: 'P000001' }, { c: 'P000002' }])
  })
})

describe('regresiones revisión adversarial fase 4', () => {
  it('el promedio sigue a valor ÷ cantidad tras salidas con redondeo', async () => {
    const { AverageCost } = await import('../../src/main/domains/inventory/ledger')
    const a = new AverageCost()
    a.apply(10_000_000, 1_000_000)
    a.apply(5_000_000, 1_000_100)
    a.apply(-10_000_000, null)
    a.apply(-4_999_999, null)
    expect(a.qty).toBe(1)
    expect(a.avg).toBe(Number(a.value))
    const prev = a.avg
    // Una entrada sin costo se valoriza al promedio vigente: el promedio no cambia.
    a.apply(1, null)
    expect(a.avg).toBe(prev)
  })

  it('una entrada sin costo y sin promedio previo deja el costo desconocido (no cero)', async () => {
    const { AverageCost } = await import('../../src/main/domains/inventory/ledger')
    const unknown = new AverageCost()
    expect(unknown.apply(10, null)).toBeNull()
    expect(unknown.avg).toBeNull()
    expect(unknown.valueCents()).toBeNull()
    expect(unknown.apply(-3, null)).toBeNull()
    // Una entrada posterior con costo fija el promedio; las unidades sin costo no lo rebajan.
    expect(unknown.apply(3, 50_000)).toBe(50_000)
    expect(unknown.avg).toBe(50_000)
    expect(unknown.valueCents()).toBe(50)
    // Agotar el saldo asigna todo el valor restante: no queda residuo sin explicar.
    const full = new AverageCost()
    full.apply(6_000_000, 1_000_000)
    full.apply(3_000_000, 1_000_100)
    const outCost = full.apply(-9_000_000, null)!
    expect(full.value).toBe(0n)
    expect(Math.abs(6_000_000 * 1_000_000 + 3_000_000 * 1_000_100 - 9_000_000 * outCost)).toBeLessThanOrEqual(4_500_000)
    const free = new AverageCost()
    expect(free.apply(10, 0)).toBe(0)
    expect(free.avg).toBe(0)
    expect(free.valueCents()).toBe(0)
  })

  it('la apertura del kardex con costo desconocido queda en null, no en 0', async () => {
    const f = await authDb()
    try {
      const p = createProduct(f.db)
      move(f.db, p, lot(f.db, p), 10, null, { at: '2026-11-12T15:00:00.000Z' })
      const page = kardex(f.db, 'branch', { productId: p, lotId: null, from: '2026-11-13', to: null }, true)
      expect(page.openingBalance).toBe(10)
      expect(page.openingValueCents).toBeNull()
    } finally {
      f.close()
    }
  })

  it('el ajuste liga la aprobación al id real del movimiento', async () => {
    const f = await authDb()
    try {
      const p = createProduct(f.db)
      const l = lot(f.db, p)
      move(f.db, p, l, 10, 10000)
      const input = adjustmentInputSchema.parse({ type: 'ajuste_negativo', productId: p, lotId: l, newLot: null, qtyBase: 2, reason: 'Conteo de prueba', approvalId: 'pending' })
      input.approvalId = await approve(f.db, adjustmentApprovalAction(input.type), adjustmentApprovalPayload(input))
      const result = registerAdjustment(f.db, session(), input, NOW + 10000)
      const ref = f.db.$client.prepare('SELECT consumed_ref AS r FROM approvals WHERE id = ?').get(input.approvalId) as { r: string }
      expect(ref.r).toBe(`inventory_adjustment:${result.movementId}`)
      expect(f.db.$client.prepare('SELECT id FROM inventory_movements WHERE id = ?').get(result.movementId)).toBeTruthy()
    } finally {
      f.close()
    }
  })

  it('reconstruir el índice con 5000 productos es rápido y completo', async () => {
    const f = await authDb()
    try {
      const sql = f.db.$client
      const base = sql.prepare('SELECT * FROM products WHERE id = ?')
      const p = createProduct(f.db, { name: 'Base', barcodes: [{ barcode: '7759999999999', unitName: null }] })
      const row = base.get(p) as Record<string, unknown>
      const cols = Object.keys(row)
      const ins = sql.prepare(`INSERT INTO products (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      const bc = sql.prepare('SELECT * FROM product_barcodes WHERE product_id = ?').get(p) as Record<string, unknown> | undefined
      const bcCols = bc ? Object.keys(bc) : []
      const insBc = bc ? sql.prepare(`INSERT INTO product_barcodes (${bcCols.join(',')}) VALUES (${bcCols.map(() => '?').join(',')})`) : null
      sql.transaction(() => {
        for (let i = 0; i < 5000; i++) {
          ins.run(...cols.map((c) => (c === 'id' ? `bulk-${i}` : c === 'internal_code' ? `B${i}` : c === 'name' ? `Producto ${i}` : row[c])))
          insBc?.run(...bcCols.map((c) => (c === 'id' ? `bc-${i}` : c === 'product_id' ? `bulk-${i}` : c === 'barcode' ? `775000${i}` : bc![c])))
        }
      })()
      expect(insBc).not.toBeNull()
      const t0 = performance.now()
      rebuildSearchIndex(f.db)
      expect(performance.now() - t0).toBeLessThan(300)
      expect((sql.prepare('SELECT count(*) AS n FROM products_fts').get() as { n: number }).n).toBe(5001)
      expect(searchProducts(f.db, context(), { q: '7750004321', filter: 'todos', categoryId: null, limit: 5 })[0]?.id).toBe('bulk-4321')
    } finally {
      f.close()
    }
  })

  it('dos unidades con el mismo id se rechazan sin escribir nada', async () => {
    const f = await authDb()
    try {
      const p = createProduct(f.db, {
        units: [
          { name: 'tableta', factor: 1, priceCents: 10, isDefault: true, active: true },
          { name: 'blíster', factor: 10, priceCents: 90, isDefault: false, active: true }
        ]
      })
      const blister = f.db.$client.prepare("SELECT id FROM product_units WHERE product_id = ? AND factor = 10").get(p) as { id: string }
      const before = f.db.$client.prepare('SELECT * FROM product_units WHERE product_id = ? ORDER BY factor').all(p)
      const data = productData({
        units: [
          { name: 'tableta', factor: 1, priceCents: 10, isDefault: true, active: true },
          { id: blister.id, name: 'blíster', factor: 10, priceCents: 90, isDefault: false, active: true },
          { id: blister.id, name: 'caja grande', factor: 100, priceCents: 800, isDefault: false, active: true }
        ]
      })
      expect(() => saveProduct(f.db, session(), p, data, { canEditPrices: true })).toThrow(/dos unidades/)
      expect(f.db.$client.prepare('SELECT * FROM product_units WHERE product_id = ? ORDER BY factor').all(p)).toEqual(before)
    } finally {
      f.close()
    }
  })
})
