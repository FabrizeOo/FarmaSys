import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  annulPurchase, getPurchase, listPayables, listPurchases, listSuppliers, previewPurchase,
  purchaseProductInfo, registerPayment, registerPurchase, reorderSuggestions, saveSupplier
} from '../../src/main/domains/purchases/service'
import { averageCostMicro, lotBalance } from '../../src/main/domains/inventory/ledger'
import { setSetting } from '../../src/main/services/settings'
import { ipcContract } from '../../src/shared/ipc/contract'
import {
  payablePaymentInputSchema, purchaseAnnulApprovalPayload, purchaseInputSchema, supplierInputSchema,
  type PayablePaymentInput, type PurchaseInput, type PurchaseItemInput, type SupplierInput
} from '../../src/shared/purchases'
import {
  addBranch, approve, AT, authDb, createProduct, expectStockMatchesLedger, inventorySnapshot,
  lot, move, NOW, session, TODAY
} from './helpers/catalog-db'

// Sin mocks de servicios, dinero, ledger ni PIN. Cada caso usa su propia SQLite migrada.
describe('compras y proveedores: integración adversarial independiente', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  let productId: string
  let unitId: string
  let boxId: string
  let supplierId: string
  let sequence: number
  const db = () => f.db
  const sql = () => db().$client
  const supplierData = (patch: Partial<SupplierInput> = {}): SupplierInput => supplierInputSchema.parse({
    ruc: '20100070970', businessName: 'Droguería Integración SAC', tradeName: 'Salud', contactName: 'María Pérez',
    phone: '019876543', email: 'contacto@example.com', address: 'Av. Pruebas 123', paymentTermsDays: 30,
    notes: 'Entregar por la mañana', active: true, ...patch
  })
  const line = (patch: Partial<PurchaseItemInput> = {}): PurchaseItemInput => ({
    productId, unitId, qtyUnits: 10, bonusUnits: 0, lotCode: 'COMPRA-1', expiryDate: '2027-12-31',
    unitCostCents: 118, discountCents: 0, newSalePriceCents: null, ...patch
  })
  const input = (patch: Partial<PurchaseInput> = {}): PurchaseInput => purchaseInputSchema.parse({
    supplierId, docType: 'factura', docSeries: 'F001', docNumber: String(++sequence), issueDate: TODAY,
    paymentCondition: 'contado', dueDate: null, notes: 'Compra de prueba', items: [line()],
    acceptShortExpiry: false, ...patch
  })
  const register = (p: PurchaseInput, now = NOW) => registerPurchase(db(), session(), p, { canEditPrices: false }, now)
  const detail = (id: string, withCosts = true) => getPurchase(db(), 'branch', id, withCosts)
  const query = { supplierId: null, from: null, to: null, limit: 100 }
  const pay = (payableId: string, amountCents: number, patch: Partial<PayablePaymentInput> = {}) => registerPayment(db(), session(),
    payablePaymentInputSchema.parse({ opId: randomUUID(), payableId, amountCents, method: 'transferencia', reference: 'OP-123', paidAt: TODAY, ...patch }), NOW)
  const credit = (patch: Partial<PurchaseInput> = {}) => input({ paymentCondition: 'credito', dueDate: '2026-11-20', ...patch })
  const authorize = (purchaseId: string, reason = 'Error de digitación') => approve(db(), 'compra.anular', purchaseAnnulApprovalPayload({ purchaseId, reason }))
  const snapshot = () => ({
    ...inventorySnapshot(db()),
    ...Object.fromEntries(['suppliers', 'purchases', 'purchase_items', 'purchase_item_costs', 'payables', 'payable_payments', 'product_units', 'price_history', 'products_fts']
      .map((table) => [table, sql().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
  })
  const rejectsWithoutWriting = (operation: () => unknown, code: string) => {
    const before = snapshot()
    expect(operation).toThrowError(expect.objectContaining({ code }))
    expect(snapshot()).toEqual(before)
    expectStockMatchesLedger(db())
  }
  const purchaseLot = (purchaseId: string, lineNo = 1) => (sql().prepare('SELECT lot_id FROM purchase_items WHERE purchase_id = ? AND line_no = ?')
    .get(purchaseId, lineNo) as { lot_id: string }).lot_id


  it('opId de abono devuelve el mismo pago incluso sin saldo y rechaza cambios', () => {
    register(credit())
    const pa = listPayables(db(), 'branch', false, TODAY)[0]!
    const data: PayablePaymentInput = { opId: randomUUID(), payableId: pa.id, amountCents: pa.balanceCents, method: 'transferencia', reference: null, paidAt: TODAY }
    const id = registerPayment(db(), session(), data, NOW)
    expect(registerPayment(db(), session(), data, NOW + 1000)).toBe(id)
    expect(sql().prepare('SELECT COUNT(*) AS n FROM payable_payments').get()).toEqual({ n: 1 })
    for (const patch of [{ amountCents: 1 }, { reference: 'otra' }, { method: 'efectivo' as const }, { paidAt: '2026-11-12' }, { payableId: 'otro' }]) {
      expect(() => registerPayment(db(), session(), { ...data, ...patch }, NOW)).toThrow(/otros datos/)
    }
    expect(() => registerPayment(db(), session('owner', { branchId: 'other' }), data, NOW)).toThrow(/otros datos/)
  })

  beforeEach(async () => {
    f = await authDb()
    // Estos casos verifican el costo con IGV incluido (Nuevo RUS); el costo sin IGV por defecto se prueba aparte.
    setSetting(db(), 'costo_incluye_igv', true, null, AT)
    sequence = 0
    productId = createProduct(db(), { units: [
      { name: 'tableta', factor: 1, priceCents: 100, isDefault: true },
      { name: 'caja', factor: 10, priceCents: 1000 }
    ] })
    const units = sql().prepare('SELECT id, factor FROM product_units WHERE product_id = ?').all(productId) as { id: string; factor: number }[]
    unitId = units.find((u) => u.factor === 1)!.id
    boxId = units.find((u) => u.factor === 10)!.id
    supplierId = saveSupplier(db(), session(), null, supplierData(), NOW).id
  })
  afterEach(() => f.close())

  it('edita el proveedor conservando identidad, RUC, contacto, condiciones y fecha de creación', () => {
    const edited = supplierData({ businessName: 'Droguería Renombrada SAC', notes: 'Nueva indicación' })
    expect(saveSupplier(db(), session(), supplierId, edited, NOW + 1000)).toEqual({ ...edited, id: supplierId, pendingCents: 0 })
    expect(listSuppliers(db(), { branchId: 'branch', withBalances: true })).toEqual([{ ...edited, id: supplierId, pendingCents: 0 }])
    expect(sql().prepare('SELECT created_at, updated_at FROM suppliers WHERE id = ?').get(supplierId))
      .toEqual({ created_at: AT, updated_at: new Date(NOW + 1000).toISOString() })
  })

  it('rechaza RUC duplicado tanto al crear como al editar, sin alterar proveedores ni auditoría', () => {
    rejectsWithoutWriting(() => saveSupplier(db(), session(), null, supplierData(), NOW), 'CONFLICTO')
    const other = saveSupplier(db(), session(), null, supplierData({ ruc: '20600000005', businessName: 'Otro proveedor' }), NOW)
    rejectsWithoutWriting(() => saveSupplier(db(), session(), other.id, supplierData(), NOW), 'CONFLICTO')
  })

  it('pendingCents suma solo crédito pendiente y disminuye con pagos; una edición no pierde la deuda', () => {
    register(input()) // contado: no debe sumar deuda.
    const a = register(credit())
    register(credit())
    const payable = listPayables(db(), 'branch', false, TODAY).find((p) => p.purchaseId === a)!
    pay(payable.id, 400)
    expect(listSuppliers(db(), { branchId: 'branch', withBalances: true })[0]).toMatchObject({ id: supplierId, pendingCents: 1960 })
    expect(saveSupplier(db(), session(), supplierId, supplierData({ phone: '011112222' }), NOW + 1))
      .toMatchObject({ pendingCents: 1960, phone: '011112222' })
  })

  it('crea lote, ítem y movimiento compra; distribuye descuento y bonificación entre unidades base', () => {
    // (1250 × 3 − 250) × 10000 / ((3 + 2) × 10) = 700000 micro por tableta.
    const id = register(input({ items: [line({ unitId: boxId, qtyUnits: 3, bonusUnits: 2, unitCostCents: 1250, discountCents: 250 })] }))
    const lotId = purchaseLot(id)
    expect(sql().prepare('SELECT product_id, lot_code, expiry_date FROM lots WHERE id = ?').get(lotId))
      .toEqual({ product_id: productId, lot_code: 'COMPRA-1', expiry_date: '2027-12-31' })
    expect(sql().prepare('SELECT unit_factor, qty_units, bonus_units, qty_base FROM purchase_items WHERE purchase_id = ?').get(id))
      .toEqual({ unit_factor: 10, qty_units: 3, bonus_units: 2, qty_base: 50 })
    expect(sql().prepare(`SELECT m.type, m.qty_base, m.ref_type, m.ref_id, c.unit_cost_micro_provisional AS cost
      FROM inventory_movements m JOIN movement_costs c ON c.movement_id = m.id WHERE m.ref_id = ?`).all(id))
      .toEqual([{ type: 'compra', qty_base: 50, ref_type: 'purchase', ref_id: id, cost: 700_000 }])
    expect(sql().prepare('SELECT unit_cost_cents, discount_cents, line_total_cents, base_unit_cost_micro FROM purchase_item_costs').all())
      .toEqual([{ unit_cost_cents: 1250, discount_cents: 250, line_total_cents: 3500, base_unit_cost_micro: 700_000 }])
    expect(lotBalance(db(), 'branch', lotId)).toBe(50)
    expect(averageCostMicro(db(), 'branch', productId)).toBe(700_000)
    expect(detail(id)).toMatchObject({ totalCents: 3500, lines: [{ qtyBase: 50, bonusUnits: 2, lineTotalCents: 3500 }] })
    expectStockMatchesLedger(db())
  })

  it('reutiliza el mismo lote y calcula el promedio ponderado tras dos compras con costos distintos', () => {
    register(input({ items: [line({ qtyUnits: 10, unitCostCents: 100 })] }))
    expectStockMatchesLedger(db())
    const id = register(input({ items: [line({ qtyUnits: 5, bonusUnits: 5, unitCostCents: 400 })] }), NOW + 1000)
    // Primera: 10 tabletas a 100c; segunda: 10 tabletas por 2000c (5 bonificadas).
    expect(sql().prepare('SELECT COUNT(*) AS n FROM lots WHERE product_id = ?').get(productId)).toEqual({ n: 1 })
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(20)
    expect(averageCostMicro(db(), 'branch', productId)).toBe(1_500_000)
    expect(purchaseProductInfo(db(), 'branch', productId, true)).toMatchObject({ lastCostCents: 200, avgCostMicro: 1_500_000 })
    expectStockMatchesLedger(db())
  })

  it('una compra con descuento del 100% recibe también la bonificación con costo cero, distinto de desconocido', () => {
    const id = register(input({ items: [line({ qtyUnits: 2, bonusUnits: 1, unitCostCents: 100, discountCents: 200 })] }))
    expect(detail(id)).toMatchObject({ subtotalCents: 0, igvCents: 0, totalCents: 0 })
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(3)
    expect(averageCostMicro(db(), 'branch', productId)).toBe(0)
    expectStockMatchesLedger(db())
  })

  // Regresión (bug hallado por los tests de Codex, corregido).
  it('conserva el redondeo exacto del costo micro con importes grandes admitidos por el schema', () => {
    const p = createProduct(db(), { taxAffectation: 'exonerado' })
    const u = purchaseProductInfo(db(), 'branch', p, false).units[0]!.id
    const data = input({ items: [line({ productId: p, unitId: u, unitCostCents: 962_776_636,
      qtyUnits: 931_130, bonusUnits: 2, discountCents: 140_396_179 })] })
    const id = register(data)
    // Oráculo entero independiente, half-up, sin multiplicación Number intermedia.
    const numerator = (962_776_636n * 931_130n - 140_396_179n) * 10_000n
    const denominator = 931_132n
    const expected = Number((2n * numerator + denominator) / (2n * denominator))
    expect(expected).toBe(9_627_744_172_496)
    expectStockMatchesLedger(db())
    expect(sql().prepare(`SELECT c.base_unit_cost_micro AS cost FROM purchase_item_costs c
      JOIN purchase_items i ON i.id = c.purchase_item_id WHERE i.purchase_id = ?`).get(id)).toEqual({ cost: expected })
  })

  // Regresión (bug hallado por los tests de Codex, corregido).
  it('no guarda totales que pierdan céntimos al sumar líneas válidas', () => {
    const p = createProduct(db(), { taxAffectation: 'inafecto' })
    const u = purchaseProductInfo(db(), 'branch', p, false).units[0]!.id
    const data = input({ items: Array.from({ length: 10 }, (_, i) => line({ productId: p, unitId: u,
      lotCode: `GRANDE-${i}`, qtyUnits: 1_000_000, unitCostCents: 999_999_999, discountCents: i === 0 ? 2 : 1 })) })
    const before = snapshot()
    let id: string | undefined
    let error: unknown
    try { id = register(data) } catch (e) { error = e }
    // Puede rechazar por límite monetario con rollback, o conservar el importe exacto si lo admite.
    if (error) {
      expect(error).toMatchObject({ code: 'VALIDACION' })
      expect(snapshot()).toEqual(before)
    } else {
      const exact = 999_999_999n * 1_000_000n * 10n - 11n
      expectStockMatchesLedger(db())
      expect(BigInt(detail(id!).totalCents!)).toBe(exact)
    }
  })

  it.each([
    ['gravado', 1000, 180], ['exonerado', 1180, 0], ['inafecto', 1180, 0]
  ] as const)('IGV por afectación %s: subtotal %i, impuesto %i', (taxAffectation, subtotalCents, igvCents) => {
    const p = createProduct(db(), { taxAffectation })
    const u = purchaseProductInfo(db(), 'branch', p, false).units[0]!.id
    const data = input({ items: [line({ productId: p, unitId: u })] })
    expect(previewPurchase(db(), data, TODAY)).toMatchObject({ subtotalCents, igvCents, totalCents: 1180 })
    const result = detail(register(data))
    expect(result).toMatchObject({ subtotalCents, igvCents, totalCents: 1180 })
    expect(result.subtotalCents! + result.igvCents!).toBe(result.totalCents)
  })

  it('IGV mixto se calcula por línea neta, no sobre el total exonerado/inafecto', () => {
    const items = [line({ qtyUnits: 1, unitCostCents: 1280, discountCents: 100 })]
    for (const taxAffectation of ['exonerado', 'inafecto'] as const) {
      const p = createProduct(db(), { taxAffectation })
      const u = purchaseProductInfo(db(), 'branch', p, false).units[0]!.id
      items.push(line({ productId: p, unitId: u, qtyUnits: 1, unitCostCents: 1180 }))
    }
    const data = input({ items })
    const expected = { subtotalCents: 3360, igvCents: 180, totalCents: 3540 }
    expect(previewPurchase(db(), data, TODAY)).toMatchObject(expected)
    expect(detail(register(data))).toMatchObject(expected)
    expectStockMatchesLedger(db())
  })

  it('respeta IGV configurable y redondeo por línea al céntimo', () => {
    setSetting(db(), 'igv_rate_bp', 1000, null, AT)
    const data = input({ items: [line({ qtyUnits: 1, unitCostCents: 11 }), line({ qtyUnits: 1, unitCostCents: 11, lotCode: 'OTRO' })] })
    expect(detail(register(data))).toMatchObject({ subtotalCents: 20, igvCents: 2, totalCents: 22 })
  })

  it.each(['F001', null])('comprobante duplicado con serie %s → CONFLICTO sin escrituras; anular libera el número', async (docSeries) => {
    const data = input({ docSeries, docNumber: '00042' })
    const id = register(data)
    rejectsWithoutWriting(() => register({ ...data, docSeries: docSeries?.toLowerCase() ?? null, docNumber: '42' }), 'CONFLICTO')
    const approvalId = await authorize(id)
    annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId }, NOW + 1)
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(0)
    const replacement = register({ ...data, docNumber: '42' }, NOW + 2)
    expect(replacement).not.toBe(id)
    expect(detail(id)).toMatchObject({ status: 'anulada', docNumber: '42' })
    expect(detail(replacement)).toMatchObject({ status: 'confirmada', docNumber: '42' })
    expectStockMatchesLedger(db())
  })

  // Regresión (bug hallado por los tests de Codex, corregido).
  it('permite volver a anular un comprobante corregido cuando ambos UUID v7 comparten prefijo temporal', async () => {
    // Solo se fija la fuente temporal del UUID; SQLite, servicios y aprobaciones PIN son reales.
    // Elegir el siguiente intervalo evita depender de cruzar casualmente el borde de 65536 ms.
    const clock = vi.spyOn(Date, 'now').mockReturnValue((Math.floor(Date.now() / 65_536) + 2) * 65_536)
    try {
      const data = credit({ docNumber: '42' })
      const first = register(data)
      const firstApproval = await authorize(first)
      annulPurchase(db(), session(), { purchaseId: first, reason: 'Error de digitación', approvalId: firstApproval }, NOW + 1)
      const second = register(data, NOW + 2)
      expect(first).not.toBe(second)
      expect(first.slice(0, 8)).toBe(second.slice(0, 8))
      const secondApproval = await authorize(second)
      expect(() => annulPurchase(db(), session(), { purchaseId: second, reason: 'Error de digitación', approvalId: secondApproval }, NOW + 3)).not.toThrow()
      expect(detail(second).status).toBe('anulada')
      expect(lotBalance(db(), 'branch', purchaseLot(second))).toBe(0)
      expect(listPayables(db(), 'branch', true, TODAY)).toEqual([])
      expectStockMatchesLedger(db())
    } finally { clock.mockRestore() }
  })

  it.each(['2026-11-12', TODAY])('rechaza lote vencido o que vence hoy (%s) aun aceptando advertencias', (expiryDate) => {
    rejectsWithoutWriting(() => register(input({ acceptShortExpiry: true, items: [line({ expiryDate })] })), 'REGLA_NEGOCIO')
  })

  it('a las 00:30 UTC todavía es el día anterior en Lima: permite mañana local, rechaza hoy local y emisión futura', () => {
    const now = Date.parse('2026-11-14T00:30:00.000Z') // Lima: 13/11 19:30.
    rejectsWithoutWriting(() => register(input({ items: [line({ expiryDate: TODAY })], acceptShortExpiry: true }), now), 'REGLA_NEGOCIO')
    rejectsWithoutWriting(() => register(input({ issueDate: '2026-11-14' }), now), 'VALIDACION')
    const id = register(input({ items: [line({ expiryDate: '2026-11-14' })], acceptShortExpiry: true }), now)
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(10)
    expectStockMatchesLedger(db())
  })

  it('preview informa vencimiento corto y no escribe; solo la aceptación explícita permite confirmar', () => {
    setSetting(db(), 'min_expiry_months_purchase', 3, null, AT)
    const data = input({ items: [line({ expiryDate: '2027-02-12' })] })
    const before = snapshot()
    expect(previewPurchase(db(), data, TODAY)).toMatchObject({ minMonths: 3, shortExpiry: [
      { lineNo: 1, productName: 'Paracetamol prueba', expiryDate: '2027-02-12', months: 2 }
    ] })
    expect(snapshot()).toEqual(before)
    rejectsWithoutWriting(() => register(data), 'REGLA_NEGOCIO')
    const id = register({ ...data, acceptShortExpiry: true })
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(10)
  })

  it('el límite exacto de seis meses no exige aceptación ni genera advertencia', () => {
    const data = input({ items: [line({ expiryDate: '2027-05-13' })] })
    expect(previewPurchase(db(), data, TODAY)).toMatchObject({ minMonths: 6, shortExpiry: [] })
    expect(() => register(data)).not.toThrow()
  })

  it('newSalePriceCents sin permiso se rechaza antes de escribir lotes, compras, precios o deuda', () => {
    const data = credit({ items: [line(), line({ lotCode: 'CON-PRECIO', newSalePriceCents: 250 })] })
    rejectsWithoutWriting(() => register(data), 'SIN_PERMISO')
  })

  it('con permiso actualiza precio e historial con usuario, motivo y precio anterior', () => {
    const data = input({ items: [line({ newSalePriceCents: 250 })] })
    const before = (sql().prepare('SELECT COUNT(*) n FROM price_history').get() as { n: number }).n
    registerPurchase(db(), session(), data, { canEditPrices: true }, NOW)
    expect(sql().prepare('SELECT price_cents FROM product_units WHERE id = ?').get(unitId)).toEqual({ price_cents: 250 })
    expect(sql().prepare('SELECT old_price_cents, new_price_cents, changed_by, reason, changed_at FROM price_history WHERE unit_id = ? AND old_price_cents IS NOT NULL').all(unitId))
      .toEqual([{ old_price_cents: 100, new_price_cents: 250, changed_by: 'owner', reason: `Compra Factura F001-${data.docNumber}`, changed_at: AT }])
    // Repetir el mismo precio no debe fabricar un cambio de precio.
    registerPurchase(db(), session(), input({ items: [line({ newSalePriceCents: 250 })] }), { canEditPrices: true }, NOW + 1)
    expect(sql().prepare('SELECT COUNT(*) n FROM price_history').get()).toEqual({ n: before + 1 })
    expectStockMatchesLedger(db())
  })

  it('crédito crea payable, acepta pagos parciales y oculta la cuenta saldada salvo includePaid', () => {
    const id = register(credit())
    const [pa] = listPayables(db(), 'branch', false, TODAY)
    expect(pa).toMatchObject({ purchaseId: id, supplierId, totalCents: 1180, paidCents: 0, balanceCents: 1180, dueDate: '2026-11-20', overdue: false })
    pay(pa!.id, 400)
    pay(pa!.id, 300, { method: 'efectivo', reference: null })
    expect(listPayables(db(), 'branch', false, TODAY)[0]).toMatchObject({ paidCents: 700, balanceCents: 480 })
    rejectsWithoutWriting(() => pay(pa!.id, 481), 'REGLA_NEGOCIO')
    pay(pa!.id, 480)
    expect(listPayables(db(), 'branch', false, TODAY)).toEqual([])
    expect(listPayables(db(), 'branch', true, '2026-12-01')[0]).toMatchObject({ paidCents: 1180, balanceCents: 0, overdue: false })
    expect(listSuppliers(db(), { branchId: 'branch', withBalances: true })[0]!.pendingCents).toBe(0)
    expect(sql().prepare('SELECT amount_cents, method, reference, paid_at, user_id FROM payable_payments ORDER BY rowid').all()).toEqual([
      { amount_cents: 400, method: 'transferencia', reference: 'OP-123', paid_at: TODAY, user_id: 'owner' },
      { amount_cents: 300, method: 'efectivo', reference: null, paid_at: TODAY, user_id: 'owner' },
      { amount_cents: 480, method: 'transferencia', reference: 'OP-123', paid_at: TODAY, user_id: 'owner' }
    ])
  })

  it('pago con fecha futura en Lima se rechaza sin escribir, incluido el límite de medianoche UTC', () => {
    register(credit())
    const pa = listPayables(db(), 'branch', false, TODAY)[0]!
    rejectsWithoutWriting(() => pay(pa.id, 100, { paidAt: '2026-11-14' }), 'VALIDACION')
    rejectsWithoutWriting(() => registerPayment(db(), session(), {
      opId: randomUUID(), payableId: pa.id, amountCents: 100, method: 'efectivo', reference: null, paidAt: '2026-11-14'
    }, Date.parse('2026-11-14T00:30:00.000Z')), 'VALIDACION')
  })

  it('overdue exige saldo positivo y vencimiento anterior a hoy, no igual', () => {
    register(credit({ dueDate: TODAY }))
    expect(listPayables(db(), 'branch', false, TODAY)[0]!.overdue).toBe(false)
    expect(listPayables(db(), 'branch', false, '2026-11-14')[0]!.overdue).toBe(true)
  })

  it('contado no crea payable', () => {
    register(input())
    expect(listPayables(db(), 'branch', true, TODAY)).toEqual([])
    expect(sql().prepare('SELECT COUNT(*) n FROM payables').get()).toEqual({ n: 0 })
  })

  it('anulación sin aprobación válida rechaza toda escritura', () => {
    const id = register(credit())
    rejectsWithoutWriting(() => annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId: 'no-existe' }, NOW), 'REGLA_NEGOCIO')
  })

  it('aprobación con motivo distinto se rechaza y queda disponible para el contenido original', async () => {
    const id = register(input())
    const approvalId = await authorize(id)
    rejectsWithoutWriting(() => annulPurchase(db(), session(), { purchaseId: id, reason: 'Otro motivo de anulación', approvalId }, NOW + 1), 'REGLA_NEGOCIO')
    annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId }, NOW + 2)
    expect(detail(id).status).toBe('anulada')
  })

  it('anulación con PIN válido consume una sola vez, deja stock cero y borra lógicamente el payable', async () => {
    const id = register(credit())
    const approvalId = await authorize(id)
    annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId }, NOW + 1)
    expect(detail(id)).toMatchObject({ status: 'anulada', docNumber: '1', totalCents: 1180 })
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(0)
    expect(sql().prepare('SELECT type, qty_base, ref_type, ref_id, approval_id FROM inventory_movements WHERE qty_base < 0').all())
      .toEqual([{ type: 'devolucion_proveedor', qty_base: -10, ref_type: 'purchase_annul', ref_id: id, approval_id: approvalId }])
    expect(sql().prepare('SELECT consumed_at, consumed_ref FROM approvals WHERE id = ?').get(approvalId))
      .toEqual({ consumed_at: new Date(NOW + 1).toISOString(), consumed_ref: `purchase_annul:${id}` })
    expect(sql().prepare('SELECT deleted_at FROM payables WHERE purchase_id = ?').get(id))
      .toEqual({ deleted_at: new Date(NOW + 1).toISOString() })
    expect(listPayables(db(), 'branch', true, TODAY)).toEqual([])
    expect(listSuppliers(db(), { branchId: 'branch', withBalances: true })[0]!.pendingCents).toBe(0)
    expectStockMatchesLedger(db())
    rejectsWithoutWriting(() => annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId }, NOW + 2), 'REGLA_NEGOCIO')
    // Una segunda compra confirmada fuerza pasar la guarda de estado antes de intentar reutilizar el PIN.
    const second = register(input(), NOW + 2)
    rejectsWithoutWriting(() => annulPurchase(db(), session(), { purchaseId: second, reason: 'Error de digitación', approvalId }, NOW + 3), 'REGLA_NEGOCIO')
  })

  it('si se vendió parte del segundo lote revierte también la devolución del primero y el consumo del PIN', async () => {
    const id = register(credit({ items: [line(), line({ lotCode: 'SEGUNDO' })] }))
    const secondLot = purchaseLot(id, 2)
    move(db(), productId, secondLot, -1)
    const approvalId = await authorize(id)
    rejectsWithoutWriting(() => annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId }, NOW + 2000), 'REGLA_NEGOCIO')
    expect(lotBalance(db(), 'branch', purchaseLot(id))).toBe(10)
    expect(lotBalance(db(), 'branch', secondLot)).toBe(9)
    expect(detail(id).status).toBe('confirmada')
    expect(sql().prepare('SELECT consumed_at FROM approvals WHERE id = ?').get(approvalId)).toEqual({ consumed_at: null })
    expect(listPayables(db(), 'branch', false, TODAY)[0]!.balanceCents).toBe(2360)
  })

  it('con cualquier pago registrado no permite anular y conserva pago, deuda, stock y aprobación', async () => {
    const id = register(credit())
    const pa = listPayables(db(), 'branch', false, TODAY)[0]!
    pay(pa.id, 1)
    const approvalId = await authorize(id)
    rejectsWithoutWriting(() => annulPurchase(db(), session(), { purchaseId: id, reason: 'Error de digitación', approvalId }, NOW + 1), 'REGLA_NEGOCIO')
  })

  it('sin costos.ver las tres lecturas omiten claves de costo en todos los niveles', () => {
    const id = register(input())
    const publicDetail = detail(id, false)
    const rows = listPurchases(db(), 'branch', query, false)
    const info = purchaseProductInfo(db(), 'branch', productId, false)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.totalCents).toBeNull()
    expect(publicDetail).toMatchObject({ totalCents: null, subtotalCents: null, igvCents: null })
    expect(publicDetail.lines).toHaveLength(1)
    expect(info.units).toHaveLength(2)
    const inspect = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(inspect)
      if (!value || typeof value !== 'object') return
      for (const [key, child] of Object.entries(value)) {
        expect(key).not.toMatch(/cost|costo|discount|lineTotal/i)
        inspect(child)
      }
    }
    inspect([rows, publicDetail, info])
    expect(detail(id)).toMatchObject({ totalCents: 1180, lines: [{ unitCostCents: 118, discountCents: 0, lineTotalCents: 1180 }] })
    expect(purchaseProductInfo(db(), 'branch', productId, true)).toMatchObject({ lastCostCents: 118, avgCostMicro: 1_180_000 })
  })

  it('listPurchases filtra proveedor, rango inclusivo y límite; getPurchase y payables aíslan sucursales', () => {
    addBranch(db())
    const other = saveSupplier(db(), session(), null, supplierData({ ruc: '20600000005' }), NOW)
    const old = register(input({ issueDate: '2026-11-01' }))
    const recent = register(credit(), NOW + 1)
    register(input({ supplierId: other.id }), NOW + 2)
    expect(listPurchases(db(), 'branch', { ...query, supplierId, from: TODAY, to: TODAY }, true).map((p) => p.id)).toEqual([recent])
    expect(listPurchases(db(), 'branch', { ...query, supplierId, limit: 1 }, true).map((p) => p.id)).toEqual([recent])
    expect(listPurchases(db(), 'branch', { ...query, to: '2026-11-01' }, true).map((p) => p.id)).toEqual([old])
    expect(listPurchases(db(), 'other', query, true)).toEqual([])
    expect(() => getPurchase(db(), 'other', recent, true)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    expect(listPayables(db(), 'other', true, TODAY)).toEqual([])
    const pa = listPayables(db(), 'branch', false, TODAY)[0]!
    rejectsWithoutWriting(() => registerPayment(db(), session('owner', { branchId: 'other' }), {
      opId: randomUUID(), payableId: pa.id, amountCents: 100, method: 'efectivo', reference: null, paidAt: TODAY
    }, NOW), 'NO_ENCONTRADO')
  })

  it('producto bajo mínimo: los vencidos no cuentan, hoy sí, y tampoco el stock de otra sucursal', () => {
    addBranch(db())
    sql().prepare('UPDATE products SET min_stock_base = 10 WHERE id = ?').run(productId)
    const expired = lot(db(), productId, 'VENCIDO', '2026-11-12')
    const today = lot(db(), productId, 'HOY', TODAY)
    move(db(), productId, expired, 100)
    move(db(), productId, today, 3)
    move(db(), productId, today, 50, null, { branchId: 'other' })
    expect(reorderSuggestions(db(), 'branch', TODAY)).toEqual([{
      productId, productName: 'Paracetamol prueba', baseUnitName: 'tableta', stockBase: 3,
      minStockBase: 10, soldLast30Base: 0, suggestedBase: 7, lastSupplierName: null
    }])
    expectStockMatchesLedger(db())
  })

  it('sugiere cubrir ventas netas de 30 días: incluye borde Lima, descuenta devoluciones y excluye ventas antiguas', () => {
    const id = register(input({ issueDate: '2026-10-01', items: [line({ qtyUnits: 100 })] }), Date.parse('2026-10-01T17:00:00.000Z'))
    const l = purchaseLot(id)
    // Ventana comienza 14/10 a las 00:00 Lima = 05:00 UTC.
    move(db(), productId, l, -20, null, { at: '2026-10-14T04:59:59.999Z' })
    move(db(), productId, l, -30, null, { at: '2026-10-14T05:00:00.000Z' })
    move(db(), productId, l, -40, null, { at: '2026-11-12T17:00:00.000Z' })
    move(db(), productId, l, 5, null, { type: 'devolucion_cliente', at: '2026-11-12T18:00:00.000Z' })
    move(db(), productId, l, 2, null, { type: 'anulacion_venta', at: '2026-11-12T19:00:00.000Z' })
    expect(reorderSuggestions(db(), 'branch', TODAY)).toEqual([{
      productId, productName: 'Paracetamol prueba', baseUnitName: 'tableta', stockBase: 17,
      minStockBase: 0, soldLast30Base: 63, suggestedBase: 46, lastSupplierName: 'Droguería Integración SAC'
    }])
    expectStockMatchesLedger(db())
  })

  it('no sugiere productos con stock igual al mínimo, inactivos ni borrados', () => {
    sql().prepare('UPDATE products SET min_stock_base = 10 WHERE id = ?').run(productId)
    register(input())
    createProduct(db(), { name: 'Inactivo', active: false, minStockBase: 10 })
    const deleted = createProduct(db(), { name: 'Borrado', minStockBase: 10 })
    sql().prepare('UPDATE products SET deleted_at = ? WHERE id = ?').run(AT, deleted)
    expect(reorderSuggestions(db(), 'branch', TODAY)).toEqual([])
  })
  describe('regresiones revisión adversarial fase 5', () => {
    it('anular una compra revierte su efecto en el costo promedio', async () => {
      register(input({ items: [line({ lotCode: 'BARATO', unitCostCents: 1000, qtyUnits: 10 })] }))
      const expensive = register(input({ items: [line({ lotCode: 'CARO', unitCostCents: 3000, qtyUnits: 10 })] }), NOW + 1000)
      expect(averageCostMicro(db(), 'branch', productId)).toBe(20_000_000)
      annulPurchase(db(), session(), { purchaseId: expensive, reason: 'Error de digitación', approvalId: await authorize(expensive) }, NOW + 2000)
      expect(averageCostMicro(db(), 'branch', productId)).toBe(10_000_000)
      expectStockMatchesLedger(db())
    })

    it('no se puede anular una compra si su lote tuvo salidas, aunque una reposición posterior cubra el saldo', async () => {
      const first = register(input({ items: [line({ lotCode: 'REPUESTO', qtyUnits: 10 })] }))
      move(db(), productId, purchaseLot(first), -1, null, { at: new Date(NOW + 500).toISOString() })
      register(input({ items: [line({ lotCode: 'REPUESTO', qtyUnits: 10 })] }), NOW + 1000)
      const approval = await authorize(first)
      const before = inventorySnapshot(db())
      expect(() => annulPurchase(db(), session(), { purchaseId: first, reason: 'Error de digitación', approvalId: approval }, NOW + 2000)).toThrow(/ya salió mercadería/)
      expect(inventorySnapshot(db())).toEqual(before)
      expect(sql().prepare('SELECT consumed_at FROM approvals WHERE id = ?').get(approval)).toEqual({ consumed_at: null })
    })

    it('no se puede anular si salió mercadería de OTRO lote del mismo producto (el promedio es por producto)', async () => {
      const a = lot(db(), productId, 'LOTE-A')
      move(db(), productId, a, 100, 10_000, { type: 'inventario_inicial', at: new Date(NOW - 5000).toISOString() })
      const b = register(input({ items: [line({ lotCode: 'LOTE-B', unitCostCents: 100, qtyUnits: 10 })] }))
      move(db(), productId, a, -90, null, { at: new Date(NOW + 500).toISOString() })
      const approval = await authorize(b)
      expect(() => annulPurchase(db(), session(), { purchaseId: b, reason: 'Error de digitación', approvalId: approval }, NOW + 2000)).toThrow(/ya salió mercadería/)
      expect(averageCostMicro(db(), 'branch', productId)).toBeGreaterThan(0)
    })

    it('por defecto el costo de inventario de un producto gravado es sin IGV; exonerado queda igual', () => {
      setSetting(db(), 'costo_incluye_igv', false, null, AT)
      register(input({ items: [line({ lotCode: 'GRAV', unitCostCents: 118, qtyUnits: 10 })] }))
      expect(averageCostMicro(db(), 'branch', productId)).toBe(1_000_000)
      const exo = createProduct(db(), { taxAffectation: 'exonerado' })
      const u = purchaseProductInfo(db(), 'branch', exo, false).units[0]!.id
      register(input({ items: [line({ productId: exo, unitId: u, lotCode: 'EXO', unitCostCents: 118, qtyUnits: 10 })] }), NOW + 1000)
      expect(averageCostMicro(db(), 'branch', exo)).toBe(1_180_000)
    })

    it('la deuda del proveedor es solo de la sucursal de la sesión y se oculta sin cuentas_pagar.gestionar', () => {
      register(credit())
      expect(listSuppliers(db(), { branchId: 'branch', withBalances: true })[0]!.pendingCents).toBeGreaterThan(0)
      expect(listSuppliers(db(), { branchId: 'otra-sucursal', withBalances: true })[0]!.pendingCents).toBe(0)
      expect(listSuppliers(db(), { branchId: 'branch', withBalances: false })[0]!.pendingCents).toBeNull()
    })

    it('las cuentas por pagar exigen cuentas_pagar.gestionar (no basta registrar compras)', () => {
      expect(ipcContract['payables.list'].access).toBe('cuentas_pagar.gestionar')
      expect(ipcContract['payables.pay'].access).toBe('cuentas_pagar.gestionar')
    })
  })
})
