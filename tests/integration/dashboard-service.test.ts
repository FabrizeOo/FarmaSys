import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dashboardBranches, dashboardData } from '../../src/main/domains/dashboard/service'
import { alertCounts } from '../../src/main/domains/inventory/service'
import { openCashSession, registerSale, voidSale } from '../../src/main/domains/sales/service'
import { setMeta } from '../../src/main/services/settings'
import type { ProductInput } from '../../src/shared/catalog'
import type { DashboardQuery } from '../../src/shared/dashboard'
import { AppError } from '../../src/shared/errors'
import { saleInputSchema, saleVoidApprovalPayload, type SaleInput, type SaleLineInput } from '../../src/shared/sales'
import {
  addBranch, approve, AT, createProduct, expectStockMatchesLedger,
  lot, move, NOW, salesDb, salesSnapshot, session
} from './helpers/catalog-db'

// SQLite temporal con todas las migraciones; sin mocks del POS, caja, PIN ni kardex.
// Los totales de entrada y los oráculos son constantes calculadas a mano o SQL directo.
// SQL de escritura se limita a metadatos/estados que normalmente llegarían por sincronización.
describe('Dashboard: integración independiente', () => {
  let f: Awaited<ReturnType<typeof salesDb>>
  const db = () => f.db
  const sql = () => db().$client
  const OLD = '2026-01-01T17:00:00.000Z'
  const SALE_AT = '2026-11-13T17:01:00.000Z'
  const query = (patch: Partial<DashboardQuery> = {}): DashboardQuery => ({
    from: '2026-11-13', to: '2026-11-13', branchId: null, ...patch
  })
  const data = (patch: Partial<DashboardQuery> = {}, actor = session()) => dashboardData(db(), actor, query(patch), NOW)

  function product(price = 1000, cost: number | null = 2_000_000, qty = 100, patch: Partial<ProductInput> = {}, at = OLD) {
    const productId = createProduct(db(), {
      name: `Producto ${randomUUID()}`, taxAffectation: 'exonerado', baseUnitName: 'tableta',
      units: [{ name: 'tableta', factor: 1, priceCents: price, isDefault: true }], ...patch
    })
    const unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ? AND factor = 1').get(productId) as { id: string }).id
    const lotId = lot(db(), productId, 'VIGENTE', '2027-12-31')
    if (qty > 0) move(db(), productId, lotId, qty, cost, { at })
    return { productId, unitId, lotId }
  }
  const line = (p: { productId: string; unitId: string }, qtyUnits = 1): SaleLineInput => ({
    productId: p.productId, unitId: p.unitId, qtyUnits, lineDiscountCents: 0
  })
  function sell(lines: SaleLineInput[], total: number, at = SALE_AT, patch: Partial<SaleInput> = {}, actor = session()) {
    const input = saleInputSchema.parse({
      opId: randomUUID(), docType: 'nota_venta', customerId: null, customer: null,
      lines, globalDiscountCents: 0,
      payments: [{ method: 'efectivo', amountCents: total, receivedCents: null, reference: null }],
      prescription: null, discountApprovalId: null, controlledApprovalId: null, ...patch
    })
    return registerSale(db(), actor, input, Date.parse(at))
  }
  async function cancel(saleId: string, at = '2026-11-13T18:00:00.000Z') {
    const reason = 'Error de digitación'
    const now = Date.parse(at)
    const approvalId = await approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), session(), now)
    voidSale(db(), session(), { saleId, reason, approvalId }, now)
  }
  function otherBranch() {
    addBranch(db())
    sql().prepare(`INSERT INTO terminals (id, branch_id, name, enrolled_at, created_at, updated_at)
      VALUES ('other-terminal', 'other', 'PC otra sucursal', ?, ?, ?)`).run(AT, AT, AT)
    // Las series son únicas por tipo en toda la BD, incluso entre sucursales.
    for (const [docType, series] of [
      ['boleta', 'B002'], ['factura', 'F002'], ['nota_venta', 'NV02'],
      ['nota_credito_boleta', 'BC02'], ['nota_credito_factura', 'FC02']
    ]) {
      sql().prepare(`INSERT INTO document_series (id, branch_id, created_at, updated_at, terminal_id, doc_type, series)
        VALUES (?, 'other', ?, ?, 'other-terminal', ?, ?)`).run(`other:${docType}`, AT, AT, docType, series)
    }
    const actor = session('owner', { branchId: 'other', terminalId: 'other-terminal' })
    openCashSession(db(), actor, 0, Date.parse(OLD))
    return actor
  }

  beforeEach(async () => {
    f = await salesDb()
    openCashSession(db(), session(), 0, Date.parse(OLD))
  })
  afterEach(() => {
    if (f) {
      try { expectStockMatchesLedger(db()) } finally { f.close() }
    }
  })

  it('excluye anuladas y notas de crédito de tarjetas, todas las series y ambos tops', async () => {
    const p = product(118, 200_000, 100, { taxAffectation: 'gravado', categoryName: 'Válida' })
    const excluded = product(1000, 5_000_000, 100, { categoryName: 'Solo anuladas' })
    sell([line(p, 2)], 236)
    openCashSession(db(), session('cashier'), 0, Date.parse(OLD))
    sell([line(p)], 118, SALE_AT, {
      payments: [{ method: 'yape', amountCents: 118, receivedCents: null, reference: 'Y-1' }]
    }, session('cashier'))
    const voided = sell([line(excluded, 5)], 5000, '2026-11-13T15:30:00.000Z', { docType: 'boleta' })
    await cancel(voided)
    for (const date of ['2026-11-12', '2026-11-06']) {
      const id = sell([line(excluded)], 1000, `${date}T15:30:00.000Z`, { docType: 'boleta' })
      await cancel(id, `${date}T18:00:00.000Z`)
    }
    expect(sql().prepare('SELECT COUNT(*) n FROM sale_voids').get()).toEqual({ n: 3 })
    expect(sql().prepare("SELECT COUNT(*) n FROM sales WHERE doc_type = 'nota_credito'").get()).toEqual({ n: 3 })
    const d = data()
    expect(d.today).toEqual({ date: '2026-11-13', salesCents: 354, count: 2, avgTicketCents: 177, profitCents: 240 })
    expect(d.yesterday).toEqual({ date: '2026-11-12', salesCents: 0, count: 0, avgTicketCents: 0, profitCents: 0 })
    expect(d.lastWeek).toEqual({ date: '2026-11-06', salesCents: 0, count: 0, avgTicketCents: 0, profitCents: 0 })
    expect(d.range).toEqual({ salesCents: 354, count: 2, avgTicketCents: 177, profitCents: 240 })
    expect(d.linesWithoutCost).toBe(0) // la NC copiada no tiene costo y tampoco debe contarse aquí
    expect(d.daily).toEqual([{ date: '2026-11-13', salesCents: 354, count: 2, profitCents: 240 }])
    expect(d.hourly).toEqual(Array.from({ length: 24 }, (_, hour) => ({ hour,
      salesCents: hour === 12 ? 354 : 0, count: hour === 12 ? 2 : 0 })))
    expect(d.byMethod).toEqual([
      { method: 'efectivo', salesCents: 236, count: 1 }, { method: 'yape', salesCents: 118, count: 1 },
      { method: 'plin', salesCents: 0, count: 0 }, { method: 'tarjeta', salesCents: 0, count: 0 },
      { method: 'transferencia', salesCents: 0, count: 0 }
    ])
    expect(d.byCategory).toEqual([{ label: 'Válida', salesCents: 354, count: 2 }])
    expect(d.byUser).toEqual([
      { label: 'Nombre owner', salesCents: 236, count: 1 }, { label: 'Nombre cashier', salesCents: 118, count: 1 }
    ])
    const expectedTop = [{ productId: p.productId, name: expect.any(String), baseUnitName: 'tableta',
      qtyBase: 3, salesCents: 354, profitCents: 240 }]
    expect(d.topByQty).toEqual(expectedTop)
    expect(d.topByProfit).toEqual(expectedTop)
  })

  it('tarjetas ancladas a to, ayer y to−7; ticket redondeado y rango con días vacíos ordenados', () => {
    const a = product(101, 0)
    const b = product(100, 0)
    sell([line(a)], 101, '2026-11-06T17:00:00.000Z')
    sell([line(b, 2)], 200, '2026-11-12T17:00:00.000Z')
    sell([line(a)], 101)
    sell([line(b)], 100)
    const d = data({ from: '2026-11-06' })
    expect(d.today).toEqual({ date: '2026-11-13', salesCents: 201, count: 2, avgTicketCents: 101, profitCents: 201 })
    expect(d.yesterday).toEqual({ date: '2026-11-12', salesCents: 200, count: 1, avgTicketCents: 200, profitCents: 200 })
    expect(d.lastWeek).toEqual({ date: '2026-11-06', salesCents: 101, count: 1, avgTicketCents: 101, profitCents: 101 })
    expect(d.range).toEqual({ salesCents: 502, count: 4, avgTicketCents: 126, profitCents: 502 })
    expect(d.daily).toEqual([
      { date: '2026-11-06', salesCents: 101, count: 1, profitCents: 101 },
      ...['2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11'].map(date => ({ date, salesCents: 0, count: 0, profitCents: 0 })),
      { date: '2026-11-12', salesCents: 200, count: 1, profitCents: 200 },
      { date: '2026-11-13', salesCents: 201, count: 2, profitCents: 201 }
    ])
    // now sigue siendo el 13: consultar hasta el 12 debe mover las tarjetas.
    expect(data({ from: '2026-11-12', to: '2026-11-12' }).today).toMatchObject({ date: '2026-11-12', salesCents: 200 })
  })

  it('rango sin ventas devuelve ceros finitos, tops vacíos y un punto por día', () => {
    const outside = product(1000, 2_000_000, 1)
    sell([line(outside)], 1000, '2026-11-10T17:00:00.000Z') // venta fuera del rango y stock agotado
    const zero = { salesCents: 0, count: 0, avgTicketCents: 0, profitCents: 0 }
    const d = data({ from: '2026-11-11' })
    expect(d.range).toEqual(zero)
    for (const card of [d.today, d.yesterday, d.lastWeek]) expect(card).toMatchObject(zero)
    expect(d.daily).toEqual(['2026-11-11', '2026-11-12', '2026-11-13'].map(date => ({ date, salesCents: 0, count: 0, profitCents: 0 })))
    expect(d.hourly).toHaveLength(24)
    expect(d.hourly.every(h => h.count === 0 && h.salesCents === 0)).toBe(true)
    expect(d.byMethod.every(m => m.count === 0 && m.salesCents === 0)).toBe(true)
    expect(d.byCategory).toEqual([])
    expect(d.byUser).toEqual([])
    expect(d.topByQty).toEqual([])
    expect(d.topByProfit).toEqual([])
    expect(d.inventory).toEqual({ costCents: 0, priceCents: 0, expiredCostCents: 0, productsWithoutCost: 0 })
  })

  it('utilidad sin IGV usa costo TOTAL de línea, final sobre provisional, y excluye líneas sin costo', () => {
    const taxed = product(1180, 2_000_000, 100, { taxAffectation: 'gravado' })
    const exempt = product(700, 1_000_000)
    const missing = product(900, null)
    const free = product(150, 0)
    const id = sell([line(taxed, 3), line(exempt, 2), line(missing, 2), line(free)], 6890)
    expect(sql().prepare(`SELECT i.base_cents base, i.igv_cents igv, c.cost_micro_provisional cost
      FROM sale_items i JOIN sale_item_costs c ON c.sale_item_id = i.id WHERE i.sale_id = ? ORDER BY i.line_no`).all(id))
      .toEqual([{ base: 3000, igv: 540, cost: 6_000_000 }, { base: 1400, igv: 0, cost: 2_000_000 },
        { base: 1800, igv: 0, cost: null }, { base: 150, igv: 0, cost: 0 }])
    // Simula costos definitivos de sincronización: 450 céntimos por las TRES unidades, no por unidad.
    sql().prepare(`UPDATE sale_item_costs SET cost_micro_final = 4500000 WHERE sale_item_id IN
      (SELECT id FROM sale_items WHERE sale_id = ? AND product_id = ?)`).run(id, taxed.productId)
    // Cero definitivo debe prevalecer sobre los 200 céntimos provisionales.
    sql().prepare(`UPDATE sale_item_costs SET cost_micro_final = 0 WHERE sale_item_id IN
      (SELECT id FROM sale_items WHERE sale_id = ? AND product_id = ?)`).run(id, exempt.productId)
    const d = data()
    // (3000 − 450) + (1400 − 0) + (150 − 0) = 4100; los 1800 desconocidos se excluyen.
    expect(d.range).toEqual({ salesCents: 6890, count: 1, avgTicketCents: 6890, profitCents: 4100 })
    expect(d.today.profitCents).toBe(4100)
    expect(d.daily[0]!.profitCents).toBe(4100)
    expect(d.linesWithoutCost).toBe(1)
    expect(d.topByQty.find(p => p.productId === missing.productId)?.profitCents).toBe(0)
    expect(d.topByProfit?.map(p => [p.productId, p.profitCents])).toEqual([
      [taxed.productId, 2550], [exempt.productId, 1400], [free.productId, 150]
    ])
    // El costo ausente puede no tener siquiera fila (no solo ser NULL).
    sql().prepare('DELETE FROM sale_item_costs WHERE sale_item_id IN (SELECT id FROM sale_items WHERE product_id = ?)').run(missing.productId)
    expect(data()).toMatchObject({ linesWithoutCost: 1, range: { profitCents: 4100 } })
  })

  it('conserva micro-céntimos hasta sumar y redondea una sola vez; admite utilidad negativa', () => {
    const a = product(100, 15_000)
    const b = product(100, 15_000)
    sell([line(a), line(b)], 200)
    // 200 − (1.5 + 1.5) = 197, no 196 por redondear cada línea antes de sumar.
    expect(data().range.profitCents).toBe(197)
    expect(data().daily[0]!.profitCents).toBe(197)
    const loss = product(100, 2_000_000)
    sell([line(loss)], 100)
    expect(data().range.profitCents).toBe(97)
    expect(data().topByProfit?.find(p => p.productId === loss.productId)?.profitCents).toBe(-100)
  })

  it('empate de medio céntimo: la utilidad se redondea una vez (half away from zero), no restando el costo ya redondeado', () => {
    // Venta 200 céntimos, costo 100.5 céntimos → utilidad exacta 99.5 → 100 (Codex fase 8, revisión adversarial #2).
    const p = product(200, 1_005_000)
    sell([line(p)], 200)
    expect(data().range.profitCents).toBe(100)
    expect(data().daily[0]!.profitCents).toBe(100)
    expect(data().topByProfit![0]!.profitCents).toBe(100)
  })

  it('valor a costo se recalcula al llegar movimientos o costos nuevos (caché del costo promedio)', () => {
    const p = product(1000, 2_000_000, 10)
    expect(data().inventory.costCents).toBe(2000)
    move(db(), p.productId, p.lotId, 10, 4_000_000, { at: OLD })
    expect(data().inventory.costCents).toBe(6000)
    sql().prepare('UPDATE movement_costs SET unit_cost_micro_final = 1000000 WHERE movement_id IN (SELECT id FROM inventory_movements WHERE product_id = ?)').run(p.productId)
    expect(data().inventory.costCents).toBe(2000)
  })

  it('sin costos.ver oculta toda utilidad y costo, aunque existan datos; revisión usa permiso separado', async () => {
    const p = product()
    const saleId = sell([line(p)], 1000, '2026-07-01T17:00:00.000Z') // queda stock antiguo sin movimiento
    const reason = 'Revisar anulación offline'
    setMeta(db(), 'cloud_mode', '1', AT)
    const requester = session('cashier', { offline: true })
    await approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), requester, NOW)
    const noCosts = session('owner', { permissions: new Set([...session().permissions].filter(p => p !== 'costos.ver')) })
    for (const actor of [noCosts, session('cashier')]) {
      const d = data({ from: '2026-07-01' }, actor)
      expect(d.canSeeCosts).toBe(false)
      for (const figures of [d.range, d.today, d.yesterday, d.lastWeek, ...d.daily, ...d.topByQty]) {
        expect(figures.profitCents).toBeNull()
      }
      expect(d.topByQty).toHaveLength(1)
      expect(d.topByProfit).toBeNull()
      expect(d.inventory).toMatchObject({ costCents: null, expiredCostCents: null, priceCents: 99_000 })
      expect(d.idle).toHaveLength(1)
      expect(d.idle[0]!.costCents).toBeNull()
    }
    expect(data().alerts.reviewQueue).toBe(0) // no puede revisar su propia autorización
    expect(data({}, session('supervisor')).alerts.reviewQueue).toBe(1)
    const noReview = session('owner', { permissions: new Set([...session().permissions].filter(p => p !== 'revision.supervisar')) })
    expect(data({}, noReview).alerts.reviewQueue).toBeNull()
    expect(data({}, session('cashier')).alerts.reviewQueue).toBeNull()
  })

  it('no-admin no puede pedir otra sucursal, aun con todos los permisos; error es AppError SIN_PERMISO', () => {
    otherBranch()
    for (const actor of [session('cashier'), session('supervisor'), session('owner', { role: 'quimico' })]) {
      const before = salesSnapshot(db())
      expect(() => data({ branchId: 'other' }, actor)).toThrow(AppError)
      expect(() => data({ branchId: 'other' }, actor)).toThrowError(expect.objectContaining({ code: 'SIN_PERMISO' }))
      expect(salesSnapshot(db())).toEqual(before)
      expect(dashboardBranches(db(), actor)).toEqual([{ id: 'branch', name: 'Sucursal de prueba' }])
    }
    expect(() => data({ branchId: 'inexistente' })).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
  })

  it('admin consulta otra sucursal y no mezcla ventas, costos, stock, horarios ni tops', () => {
    const other = otherBranch()
    const p = product(1000, 1_000_000, 10)
    const onlyOther = product(500, null, 0)
    move(db(), p.productId, p.lotId, 10, 7_000_000, { branchId: 'other', at: OLD })
    move(db(), onlyOther.productId, onlyOther.lotId, 5, null, { branchId: 'other', at: OLD })
    sell([line(p)], 1000)
    sell([line(p, 3), line(onlyOther)], 3500, '2026-11-13T15:30:00.000Z', {}, other)
    const own = data()
    expect(own.range).toEqual({ salesCents: 1000, count: 1, avgTicketCents: 1000, profitCents: 900 })
    expect(own.inventory).toEqual({ costCents: 900, priceCents: 9000, expiredCostCents: 0, productsWithoutCost: 0 })
    expect(own.topByQty.map(p => p.productId)).toEqual([p.productId])
    expect(own.linesWithoutCost).toBe(0)
    const remote = data({ branchId: 'other' })
    expect(remote).toMatchObject({ branchId: 'other', branchName: 'Otra sucursal', linesWithoutCost: 1 })
    expect(remote.range).toEqual({ salesCents: 3500, count: 1, avgTicketCents: 3500, profitCents: 900 })
    expect(remote.inventory).toEqual({ costCents: 4900, priceCents: 9000, expiredCostCents: 0, productsWithoutCost: 1 })
    expect(remote.hourly[10]).toEqual({ hour: 10, salesCents: 3500, count: 1 })
    expect(remote.hourly[12]).toEqual({ hour: 12, salesCents: 0, count: 0 })
    expect(remote.byMethod.find(m => m.method === 'efectivo')).toEqual({ method: 'efectivo', salesCents: 3500, count: 1 })
    expect(remote.byCategory).toEqual([{ label: 'Sin categoría', salesCents: 3500, count: 1 }])
    expect(remote.byUser).toEqual([{ label: 'Nombre owner', salesCents: 3500, count: 1 }])
    expect(dashboardBranches(db(), session())).toEqual([
      { id: 'branch', name: 'Sucursal de prueba' }, { id: 'other', name: 'Otra sucursal' }
    ])
    expect(dashboardBranches(db(), session('cashier', { branchId: 'other' }))).toEqual([{ id: 'other', name: 'Otra sucursal' }])
    sql().prepare("UPDATE branches SET deleted_at = ? WHERE id = 'other'").run(AT)
    expect(dashboardBranches(db(), session())).toEqual([{ id: 'branch', name: 'Sucursal de prueba' }])
    expect(() => data({ branchId: 'other' })).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
  })

  it('03:00Z corresponde a las 22 h del día anterior de Lima; 15:30Z a las 10 h', () => {
    const p = product()
    const early = sell([line(p)], 1000, '2026-11-13T03:00:00.000Z')
    const day = sell([line(p, 2)], 2000, '2026-11-13T15:30:00.000Z')
    expect(sql().prepare('SELECT issue_date, issued_at FROM sales WHERE id = ?').get(early))
      .toEqual({ issue_date: '2026-11-12', issued_at: '2026-11-13T03:00:00.000Z' })
    expect(sql().prepare('SELECT issue_date FROM sales WHERE id = ?').get(day)).toEqual({ issue_date: '2026-11-13' })
    const d = data({ from: '2026-11-12' })
    expect(d.hourly).toEqual(Array.from({ length: 24 }, (_, hour) => ({ hour,
      salesCents: hour === 22 ? 1000 : hour === 10 ? 2000 : 0, count: hour === 22 || hour === 10 ? 1 : 0 })))
    expect(d.daily).toEqual([
      { date: '2026-11-12', salesCents: 1000, count: 1, profitCents: 800 },
      { date: '2026-11-13', salesCents: 2000, count: 1, profitCents: 1600 }
    ])
    expect(data().hourly[22]).toEqual({ hour: 22, salesCents: 0, count: 0 })
    expect(data({ from: '2026-11-12', to: '2026-11-12' }).hourly[22]).toEqual({ hour: 22, salesCents: 1000, count: 1 })
  })

  it('pagos mixtos suman amount_cents sin vuelto y cuentan ventas distintas, aun con Yape repetido', () => {
    const p = product()
    const id = sell([line(p)], 1000, SALE_AT, { payments: [
      { method: 'efectivo', amountCents: 600, receivedCents: 1000, reference: null },
      { method: 'yape', amountCents: 250, receivedCents: null, reference: 'Y-1' },
      { method: 'yape', amountCents: 150, receivedCents: null, reference: 'Y-2' }
    ] })
    sell([line(p)], 1000, SALE_AT, { payments: [
      { method: 'yape', amountCents: 1000, receivedCents: null, reference: 'Y-3' }
    ] })
    expect(sql().prepare('SELECT paid_cents, change_cents FROM sales WHERE id = ?').get(id)).toEqual({ paid_cents: 1400, change_cents: 400 })
    expect(data().byMethod).toEqual([
      { method: 'efectivo', salesCents: 600, count: 1 }, { method: 'yape', salesCents: 1400, count: 2 },
      { method: 'plin', salesCents: 0, count: 0 }, { method: 'tarjeta', salesCents: 0, count: 0 },
      { method: 'transferencia', salesCents: 0, count: 0 }
    ])
  })

  it('categorías cuentan ventas distintas con varias líneas y excluyen ventas fuera del rango de todas las series', () => {
    const a = product(100, 100_000, 10, { name: 'Analgésico A', categoryName: 'Analgésicos' })
    const b = product(200, 200_000, 10, { name: 'Analgésico B', categoryName: 'Analgésicos' })
    const uncategorized = product(300, 300_000, 10, { name: 'Sin categoría' })
    sell([line(a), line(a, 2), line(b), line(uncategorized)], 800)
    sell([line(b, 5)], 1000, '2026-11-14T17:01:00.000Z')
    const d = data()
    expect(d.range).toEqual({ salesCents: 800, count: 1, avgTicketCents: 800, profitCents: 720 })
    expect(d.byCategory).toEqual([
      { label: 'Analgésicos', salesCents: 500, count: 1 }, { label: 'Sin categoría', salesCents: 300, count: 1 }
    ])
    expect(d.byUser).toEqual([{ label: 'Nombre owner', salesCents: 800, count: 1 }])
    expect(d.byMethod.find(m => m.method === 'efectivo')).toEqual({ method: 'efectivo', salesCents: 800, count: 1 })
    expect(d.daily).toEqual([{ date: '2026-11-13', salesCents: 800, count: 1, profitCents: 720 }])
    expect(d.hourly[12]).toEqual({ hour: 12, salesCents: 800, count: 1 })
    expect(d.topByQty.map(p => [p.productId, p.qtyBase])).toEqual([[a.productId, 3], [uncategorized.productId, 1], [b.productId, 1]])
    expect(d.topByProfit?.map(p => [p.productId, p.profitCents])).toEqual([
      [a.productId, 270], [uncategorized.productId, 270], [b.productId, 180]
    ])
  })

  it('tops limitan a 10 de 12 productos; cantidad base y utilidad producen órdenes distintos', () => {
    const ids: string[] = []
    for (let n = 1; n <= 12; n++) {
      // Venta de n cajas de 10: utilidad n*(1300−100*n); máximo en n=6 y n=7.
      const p = product(150, n * 100_000, 200, { name: `Ranking ${String(n).padStart(2, '0')}`, units: [
        { name: 'tableta', factor: 1, priceCents: 150, isDefault: false },
        { name: 'caja', factor: 10, priceCents: 1300, isDefault: true }
      ] })
      const box = (sql().prepare('SELECT id FROM product_units WHERE product_id = ? AND factor = 10').get(p.productId) as { id: string }).id
      ids.push(p.productId)
      sell([line({ ...p, unitId: box }, n)], n * 1300)
    }
    const d = data()
    expect(d.topByQty.map(p => [p.productId, p.qtyBase])).toEqual([
      [ids[11], 120], [ids[10], 110], [ids[9], 100], [ids[8], 90], [ids[7], 80],
      [ids[6], 70], [ids[5], 60], [ids[4], 50], [ids[3], 40], [ids[2], 30]
    ])
    expect(d.topByProfit?.map(p => [p.productId, p.profitCents])).toEqual([
      [ids[5], 4200], [ids[6], 4200], [ids[4], 4000], [ids[7], 4000], [ids[3], 3600],
      [ids[8], 3600], [ids[2], 3000], [ids[9], 3000], [ids[1], 2200], [ids[10], 2200]
    ])
  })

  it('inventario vigente a promedio ponderado y precio base; menor factor activo si falta la base; vencidos separados', () => {
    const p = product(1180, null, 0, { units: [
      { name: 'tableta', factor: 1, priceCents: 1180, isDefault: false },
      { name: 'caja', factor: 10, priceCents: 10000, isDefault: true }
    ] })
    move(db(), p.productId, p.lotId, 10, 1_000_000, { at: OLD })
    move(db(), p.productId, lot(db(), p.productId, 'SEGUNDO', '2027-10-01'), 30, 3_000_000, { at: '2026-01-02T17:00:00.000Z' })
    // (10*100 + 30*300)/40 = 250; el ingreso vencido al mismo costo mantiene el promedio.
    move(db(), p.productId, lot(db(), p.productId, 'VENCIDO', '2026-11-12'), 5, 2_500_000, { at: '2026-01-03T17:00:00.000Z' })
    const fallback = product(100, 500_000, 7, { units: [
      { name: 'tableta', factor: 1, priceCents: 100, isDefault: false },
      { name: 'blíster', factor: 4, priceCents: 1001, isDefault: false },
      { name: 'caja', factor: 10, priceCents: 2000, isDefault: true }
    ] })
    // Catálogo legado/sincronizado sin unidad base disponible: ejercita el fallback documentado.
    sql().prepare('UPDATE product_units SET deleted_at = ? WHERE id = ?').run(AT, fallback.unitId)
    product(100, null, 3)
    // Cotización de 7 unidades: round(7*1001/4)=1752; ignora caja predeterminada y base borrada.
    expect(data({ from: '2026-11-01', to: '2026-11-01' }).inventory).toEqual({
      costCents: 10350, priceCents: 49252, expiredCostCents: 1250, productsWithoutCost: 1
    })
    // Costo final del kardex prevalece también en el valor del inventario.
    sql().prepare(`UPDATE movement_costs SET unit_cost_micro_final = 1000000 WHERE movement_id IN
      (SELECT id FROM inventory_movements WHERE product_id = ?)`).run(fallback.productId)
    expect(data().inventory.costCents).toBe(10700)
  })

  it('vencimiento del día aún es vigente; solo stock vencido sin costo cuenta como producto sin costo', () => {
    const p = product(300, null, 0)
    move(db(), p.productId, lot(db(), p.productId, 'HOY', '2026-11-13'), 2, 1_000_000, { at: OLD })
    const missing = product(900, null, 0)
    move(db(), missing.productId, lot(db(), missing.productId, 'AYER', '2026-11-12'), 3, null, { at: OLD })
    product(800, null, 0) // sin stock no incrementa productsWithoutCost
    expect(data().inventory).toEqual({ costCents: 200, priceCents: 600, expiredCostCents: 0, productsWithoutCost: 1 })
  })

  it('sin movimiento: incluye antiguo vendido hace >90 días y nunca vendido; excluye reciente y primer ingreso nuevo', async () => {
    const oldSale = product(1000, 1_000_000, 10)
    const recent = product(1000, 1_000_000, 10)
    const never = product(1000, 1_000_000, 10)
    const newlyReceived = product(1000, 1_000_000, 10, {}, '2026-10-01T17:00:00.000Z')
    sell([line(oldSale)], 1000, '2026-08-14T17:00:00.000Z')
    sell([line(recent)], 1000, '2026-08-16T05:00:00.000Z') // inicio inclusivo de los últimos 90 días
    // Una anulación y su NC recientes no deben ocultar el producto antiguo de la lista.
    await cancel(sell([line(oldSale)], 1000, SALE_AT, { docType: 'boleta' }))
    const d = data()
    expect(d.idleTotal).toBe(2)
    expect(d.idle).toEqual([
      { productId: never.productId, name: expect.any(String), baseUnitName: 'tableta', qtyBase: 10, lastSaleDate: null, costCents: 1000 },
      { productId: oldSale.productId, name: expect.any(String), baseUnitName: 'tableta', qtyBase: 9, lastSaleDate: '2026-08-14', costCents: 900 }
    ])
    expect(d.idle.map(p => p.productId)).not.toContain(recent.productId)
    expect(d.idle.map(p => p.productId)).not.toContain(newlyReceived.productId)
  })

  it('primer ingreso compara medianoche de Lima y no confunde 03:00Z con el nuevo día local', () => {
    const previousDay = product(1000, 1_000_000, 10, {}, '2026-08-16T03:00:00.000Z')
    product(1000, 1_000_000, 10, {}, '2026-08-16T05:00:00.000Z')
    expect(data().idle.map(p => p.productId)).toEqual([previousDay.productId])
  })

  it('alertas de stock coinciden con constantes y alertCounts; pendientes = pendiente + enviando + incierto', () => {
    const low = product(100, 100_000, 2, { minStockBase: 5 })
    const expiring = product(100, 100_000, 0)
    move(db(), expiring.productId, lot(db(), expiring.productId, 'PRONTO', '2026-11-14'), 1, 100_000, { at: OLD })
    const expired = product(100, 100_000, 0)
    move(db(), expired.productId, lot(db(), expired.productId, 'VENCIDO', '2026-11-12'), 3, 100_000, { at: OLD })
    for (const status of ['pendiente', 'pendiente', 'enviando', 'incierto', 'rechazado', 'aceptado', 'observado']) {
      const id = sell([line(low)], 100, SALE_AT, { docType: 'boleta' })
      // Reponer mediante el kardex permite crear estados sin agotar el producto de prueba.
      move(db(), low.productId, low.lotId, 1, 100_000, { at: '2026-11-13T17:02:00.000Z' })
      sql().prepare('UPDATE einvoice_documents SET status = ? WHERE sale_id = ?').run(status, id)
    }
    const deleted = sell([line(low)], 100, SALE_AT, { docType: 'boleta' })
    move(db(), low.productId, low.lotId, 1, 100_000, { at: '2026-11-13T17:02:00.000Z' })
    sql().prepare('UPDATE einvoice_documents SET deleted_at = ? WHERE sale_id = ?').run(AT, deleted)
    const other = otherBranch()
    move(db(), low.productId, low.lotId, 5, 100_000, { at: OLD, branchId: 'other' })
    sell([line(low)], 100, SALE_AT, { docType: 'boleta' }, other)
    const expected = { lowStock: 1, expiring: 1, expired: 1 }
    expect(alertCounts(db(), 'branch', '2026-11-13')).toEqual(expected)
    expect(sql().prepare(`SELECT COUNT(*) n FROM einvoice_documents WHERE branch_id = 'branch'
      AND deleted_at IS NULL AND status IN ('pendiente', 'enviando', 'incierto')`).get()).toEqual({ n: 4 })
    expect(data().alerts).toEqual({ ...expected, einvoicePending: 4, einvoiceRejected: 1, reviewQueue: 0 })
  })

  it('consultar dashboard y sucursales no escribe en ninguna tabla', () => {
    const p = product()
    sell([line(p)], 1000)
    const before = salesSnapshot(db())
    data()
    dashboardBranches(db(), session())
    expect(salesSnapshot(db())).toEqual(before)
  })
})
