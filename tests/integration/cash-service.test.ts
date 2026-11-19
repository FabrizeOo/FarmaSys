import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addCashMovement, cashHistory, cashSummary, closeCashSession, reopenCashSession
} from '../../src/main/domains/cash/service'
import { currentCashSession, getSale, openCashSession, registerSale, voidSale } from '../../src/main/domains/sales/service'
import type { Session } from '../../src/main/session'
import {
  cashCloseInputSchema, cashMovementInputSchema, cashReopenApprovalPayload,
  type CashCloseInput, type CashHistoryQuery, type CashSessionSummary
} from '../../src/shared/cash'
import { saleInputSchema, saleVoidApprovalPayload, type SaleInput } from '../../src/shared/sales'
import {
  approve, AT, createProduct, expectStockMatchesLedger, lot, move, NOW,
  salesDb, salesSnapshot, session
} from './helpers/catalog-db'

// SQLite migrada y servicios/PIN reales. Los oráculos son importes constantes y consultas SQL;
// nunca se usa el resumen bajo prueba para calcular el arqueo esperado de entrada.
describe('Caja: integración independiente', () => {
  let f: Awaited<ReturnType<typeof salesDb>>
  let productId: string
  let unitId: string
  let clock: number
  const db = () => f.db
  const sql = () => db().$client
  const tick = () => (clock += 1000)
  const open = (opening = 10_000, actor = session(), now = tick()) => openCashSession(db(), actor, opening, now)
  const input = (patch: Partial<SaleInput> = {}): SaleInput => saleInputSchema.parse({
    opId: randomUUID(), docType: 'nota_venta', customerId: null, customer: null,
    lines: [{ productId, unitId, qtyUnits: 1, lineDiscountCents: 0 }], globalDiscountCents: 0,
    payments: [{ method: 'efectivo', amountCents: 1000, receivedCents: null, reference: null }],
    prescription: null, discountApprovalId: null, controlledApprovalId: null, ...patch
  })
  const mixed = (patch: Partial<SaleInput> = {}) => input({ payments: [
    { method: 'efectivo', amountCents: 600, receivedCents: 1000, reference: null },
    { method: 'yape', amountCents: 400, receivedCents: null, reference: 'YAPE-42' }
  ], ...patch })
  const sell = (i = input(), actor = session()) => registerSale(db(), actor, i, tick())
  const close = (id: string, counts: CashCloseInput['counts'] = [{ method: 'efectivo', countedCents: 10_000 }], notes: string | null = null, actor = session()) =>
    closeCashSession(db(), actor, cashCloseInputSchema.parse({ sessionId: id, counts, notes }), tick())
  const method = (summary: CashSessionSummary, name: 'efectivo' | 'yape') => {
    const found = summary.methods.find((m) => m.method === name)
    expect(found).toBeDefined()
    return found!
  }
  function rejectsWithoutWriting(fn: () => unknown, code = 'REGLA_NEGOCIO', message?: RegExp) {
    const before = salesSnapshot(db())
    expect(fn).toThrowError(expect.objectContaining({ code, ...(message ? { message: expect.stringMatching(message) } : {}) }))
    expect(salesSnapshot(db())).toEqual(before)
  }
  async function cancel(saleId: string, actor = session()) {
    const reason = 'Error de digitación'
    const approvalId = await approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), actor, tick())
    voidSale(db(), actor, { saleId, reason, approvalId }, tick())
  }
  const reopenReason = 'Corrección del arqueo'
  async function authorization(sessionId: string, reason = reopenReason, actor = session()) {
    return approve(db(), 'caja.reabrir', cashReopenApprovalPayload({ sessionId, reason }), actor, tick())
  }
  async function reopen(sessionId: string, actor = session()) {
    const approvalId = await authorization(sessionId, reopenReason, actor)
    return reopenCashSession(db(), actor, { sessionId, reason: reopenReason, approvalId }, tick())
  }
  const history = (patch: Partial<CashHistoryQuery> = {}, actor = session()) => cashHistory(db(), actor, {
    from: '2026-11-13', to: '2026-11-13', userId: null, terminalId: null, ...patch
  })
  function secondPc() {
    sql().prepare(`INSERT INTO terminals (id, branch_id, name, enrolled_at, created_at, updated_at)
      VALUES ('pc-2', 'branch', 'PC secundaria', ?, ?, ?)`).run(AT, AT, AT)
    // Solo los escenarios de historial/aislamiento usan esta PC; no necesitan series de venta.
    return session('owner', { terminalId: 'pc-2' })
  }

  beforeEach(async () => {
    f = await salesDb()
    clock = NOW + 60_000 // posterior al ingreso de inventario del helper
    productId = createProduct(db(), { taxAffectation: 'exonerado',
      units: [{ name: 'tableta', factor: 1, priceCents: 1000, isDefault: true }] })
    unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(productId) as { id: string }).id
    move(db(), productId, lot(db(), productId, 'CAJA', '2027-12-31'), 100, 500_000)
  })
  afterEach(() => {
    if (f) {
      try { expectStockMatchesLedger(db()) } finally { f.close() }
    }
  })

  it('apertura/current por usuario y PC; una segunda apertura se rechaza sin escribir', () => {
    expect(currentCashSession(db(), session())).toBeNull()
    const cash = open()
    expect(currentCashSession(db(), session())).toEqual(cash)
    expect(currentCashSession(db(), session('cashier'))).toBeNull()
    const otherPc = secondPc()
    expect(currentCashSession(db(), otherPc)).toBeNull()
    rejectsWithoutWriting(() => open(), 'REGLA_NEGOCIO', /Ya tiene una caja abierta/)
    expect(cashSummary(db(), session(), cash.id)).toMatchObject({ status: 'abierta', openingCents: 10_000, differenceCents: null })
  })

  it('esperado = apertura + pagos aplicados − anulaciones en esta caja + ingresos − egresos, por medio', async () => {
    const cash = open()
    sell(mixed())
    const annulled = sell(mixed({ docType: 'boleta' }))
    const active = sell(mixed())
    expect(getSale(db(), 'branch', active)).toMatchObject({ totalCents: 1000, paidCents: 1400, changeCents: 400 })
    await cancel(annulled)
    const ingress = addCashMovement(db(), session(), cashMovementInputSchema.parse({ opId: randomUUID(), type: 'ingreso', amountCents: 2000, reason: 'Reposición de fondo' }), tick())
    expect(method(ingress, 'efectivo').expectedCents).toBe(13_200)
    const result = addCashMovement(db(), session(), { opId: randomUUID(), type: 'egreso', amountCents: 500, reason: 'Movilidad del turno' }, tick())
    expect(method(result, 'efectivo')).toEqual({ method: 'efectivo', openingCents: 10_000, salesCents: 1800,
      refundsCents: 600, ingresosCents: 2000, egresosCents: 500, expectedCents: 12_700, countedCents: null, differenceCents: null })
    expect(method(result, 'yape')).toEqual({ method: 'yape', openingCents: 0, salesCents: 1200,
      refundsCents: 400, ingresosCents: 0, egresosCents: 0, expectedCents: 800, countedCents: null, differenceCents: null })
    expect(result).toMatchObject({ salesCount: 2, voidsCount: 1, salesTotalCents: 2000, differenceCents: null })
    expect(result.movements).toMatchObject([
      { type: 'ingreso', amountCents: 2000, userName: 'Nombre owner', reason: 'Reposición de fondo' },
      { type: 'egreso', amountCents: 500, userName: 'Nombre owner', reason: 'Movilidad del turno' }
    ])
    expect(result.movements[0]!.occurredAt < result.movements[1]!.occurredAt).toBe(true)
    expect(cashSummary(db(), session(), cash.id)).toEqual(result)
    expect(sql().prepare("SELECT COUNT(*) AS n FROM sales WHERE doc_type = 'nota_credito'").get()).toEqual({ n: 1 })
  })

  it('anular en una caja posterior devuelve con los medios originales y no resta del cobro de la original', async () => {
    const first = open(1000)
    const saleId = sell(mixed({ docType: 'boleta' }))
    close(first.id, [{ method: 'efectivo', countedCents: 1600 }, { method: 'yape', countedCents: 400 }])
    const second = open(2000)
    await cancel(saleId)
    const original = cashSummary(db(), session(), first.id)
    const refund = cashSummary(db(), session(), second.id)
    expect(method(original, 'efectivo')).toMatchObject({ salesCents: 600, refundsCents: 0, expectedCents: 1600, differenceCents: 0 })
    expect(method(original, 'yape')).toMatchObject({ salesCents: 400, refundsCents: 0, expectedCents: 400 })
    expect(method(refund, 'efectivo')).toMatchObject({ salesCents: 0, refundsCents: 600, expectedCents: 1400 })
    expect(method(refund, 'yape')).toMatchObject({ salesCents: 0, refundsCents: 400, expectedCents: -400 })
    expect(refund).toMatchObject({ salesCount: 0, voidsCount: 1, salesTotalCents: 0 })
    expect(original).toMatchObject({ salesCount: 0, voidsCount: 0, salesTotalCents: 0 })
    expect(sql().prepare('SELECT cash_session_id, refund_method FROM sale_voids WHERE sale_id = ?').get(saleId))
      .toEqual({ cash_session_id: second.id, refund_method: 'mismos_medios' })
  })

  it('egreso mayor al disponible se rechaza sin escribir y el límite exacto deja cero', () => {
    const cash = open(1000)
    sell(mixed()) // hay 1600 de efectivo, el vuelto y Yape no financian egresos
    rejectsWithoutWriting(() => addCashMovement(db(), session(), { opId: randomUUID(), type: 'egreso', amountCents: 1601, reason: 'Retiro de efectivo' }, tick()), 'REGLA_NEGOCIO', /suficiente efectivo/)
    const result = addCashMovement(db(), session(), { opId: randomUUID(), type: 'egreso', amountCents: 1600, reason: 'Retiro de efectivo' }, tick())
    expect(method(result, 'efectivo').expectedCents).toBe(0)
    expect(result.id).toBe(cash.id)
  })

  it.each(['ingreso', 'egreso'] as const)('%s sin caja abierta se rechaza sin escribir, también tras cerrar', (type) => {
    rejectsWithoutWriting(() => addCashMovement(db(), session(), { opId: randomUUID(), type, amountCents: 1, reason: 'Movimiento de prueba' }, tick()), 'REGLA_NEGOCIO', /caja abierta/)
    const cash = open()
    close(cash.id)
    rejectsWithoutWriting(() => addCashMovement(db(), session(), { opId: randomUUID(), type, amountCents: 1, reason: 'Movimiento de prueba' }, tick()), 'REGLA_NEGOCIO', /caja abierta/)
  })

  it.each([undefined, '', '    ', 'abcd'])('schema exige motivo válido (%j) antes de escribir el movimiento', (reason) => {
    open()
    const before = salesSnapshot(db())
    for (const type of ['ingreso', 'egreso']) {
      expect(() => addCashMovement(db(), session(), cashMovementInputSchema.parse({ opId: randomUUID(), type, amountCents: 100, reason }), tick())).toThrow()
    }
    expect(salesSnapshot(db())).toEqual(before)
    expect(cashMovementInputSchema.parse({ opId: randomUUID(), type: 'ingreso', amountCents: 100, reason: '  Fondo inicial  ' }).reason).toBe('Fondo inicial')
  })

  it('cerrar exige efectivo contado aun con esperado cero', () => {
    const cash = open(0)
    rejectsWithoutWriting(() => close(cash.id, [{ method: 'yape', countedCents: 0 }]), 'VALIDACION', /efectivo contado/)
  })

  it('cerrar exige contar cada medio con esperado distinto de cero', () => {
    const cash = open()
    sell(mixed())
    rejectsWithoutWriting(() => close(cash.id, [{ method: 'efectivo', countedCents: 10_600 }]), 'VALIDACION', /contado de yape/)
  })

  it('cerrar exige contar incluso medios con esperado negativo por una devolución posterior', async () => {
    const first = open(0)
    const saleId = sell(mixed())
    close(first.id, [{ method: 'efectivo', countedCents: 600 }, { method: 'yape', countedCents: 400 }])
    const second = open(1000)
    await cancel(saleId)
    rejectsWithoutWriting(() => close(second.id, [{ method: 'efectivo', countedCents: 400 }], 'Devolución del turno anterior'), 'VALIDACION', /contado de yape/)
  })

  it.each([null, '', '   '])('diferencias sin observaciones (%j) rechazan todo el cierre', (notes) => {
    const cash = open()
    rejectsWithoutWriting(() => close(cash.id, [{ method: 'efectivo', countedCents: 9999 }], notes), 'VALIDACION', /observaciones/)
    expect(currentCashSession(db(), session())?.id).toBe(cash.id)
  })

  it('diferencias opuestas que se compensan también requieren observaciones', () => {
    const cash = open()
    sell(mixed())
    rejectsWithoutWriting(() => close(cash.id, [{ method: 'efectivo', countedCents: 10_700 }, { method: 'yape', countedCents: 300 }]), 'VALIDACION', /observaciones/)
  })

  it.each([[10_100, 100], [9900, -100]] as const)('cierre con contado %s guarda diferencia %s, responsable y notas', (countedCents, differenceCents) => {
    const cash = open()
    const result = close(cash.id, [{ method: 'efectivo', countedCents }], 'Diferencia revisada')
    expect(result).toMatchObject({ status: 'cerrada', closedByName: 'Nombre owner', closingNotes: 'Diferencia revisada', differenceCents })
    expect(result.closedAt).toBe(new Date(clock).toISOString())
    expect(method(result, 'efectivo')).toMatchObject({ expectedCents: 10_000, countedCents, differenceCents })
    expect(sql().prepare('SELECT method, expected_cents, counted_cents, difference_cents, notes FROM cash_counts WHERE session_id = ?').all(cash.id))
      .toEqual([{ method: 'efectivo', expected_cents: 10_000, counted_cents: countedCents, difference_cents: differenceCents, notes: 'Diferencia revisada' }])
    expect(currentCashSession(db(), session())).toBeNull()
    rejectsWithoutWriting(() => close(cash.id), 'REGLA_NEGOCIO', /ya está cerrada/)
    rejectsWithoutWriting(() => sell(), 'REGLA_NEGOCIO', /Abra la caja antes de vender/)
  })

  it('arqueo guarda varios medios, el total neto y rechaza métodos duplicados sin escribir', () => {
    const cash = open()
    sell(mixed())
    rejectsWithoutWriting(() => close(cash.id, [{ method: 'efectivo', countedCents: 10_600 }, { method: 'efectivo', countedCents: 10_600 }]), 'VALIDACION', /repetido/)
    const result = close(cash.id, [{ method: 'efectivo', countedCents: 10_700 }, { method: 'yape', countedCents: 350 }], 'Sobrante y faltante revisados')
    expect(result.differenceCents).toBe(50)
    expect(sql().prepare('SELECT method, expected_cents, counted_cents, difference_cents FROM cash_counts WHERE session_id = ? ORDER BY method').all(cash.id))
      .toEqual([{ method: 'efectivo', expected_cents: 10_600, counted_cents: 10_700, difference_cents: 100 },
        { method: 'yape', expected_cents: 400, counted_cents: 350, difference_cents: -50 }])
  })

  it('otro usuario sin caja.ver_todas no puede consultar, cerrar ni reabrir una caja ajena', async () => {
    const cash = open()
    const stranger = session('cashier')
    rejectsWithoutWriting(() => cashSummary(db(), stranger, cash.id), 'SIN_PERMISO')
    rejectsWithoutWriting(() => close(cash.id, undefined, null, stranger), 'SIN_PERMISO')
    close(cash.id)
    // Aprobación válida para el solicitante: el rechazo debe venir de propiedad, no del PIN.
    const approvalId = await authorization(cash.id, reopenReason, stranger)
    rejectsWithoutWriting(() => reopenCashSession(db(), stranger, { sessionId: cash.id, reason: reopenReason, approvalId }, tick()), 'SIN_PERMISO')
  })

  it('caja.ver_todas permite consultar, cerrar y reabrir caja ajena con aprobación propia', async () => {
    const ownerCash = open(1000, session('cashier'))
    const manager = session('supervisor', { permissions: new Set(['caja.ver_todas']) })
    expect(cashSummary(db(), manager, ownerCash.id).userId).toBe('cashier')
    const closed = close(ownerCash.id, [{ method: 'efectivo', countedCents: 1000 }], null, manager)
    expect(closed.closedByName).toBe('Nombre supervisor')
    const result = await reopen(ownerCash.id, manager)
    expect(result).toMatchObject({ status: 'abierta', userId: 'cashier', closedAt: null, closedByName: null })
    expect(currentCashSession(db(), session('cashier'))?.id).toBe(ownerCash.id)
    expect(currentCashSession(db(), manager)).toBeNull()
  })

  it('reapertura exige aprobación existente de la acción caja.reabrir', async () => {
    const cash = open()
    close(cash.id)
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: cash.id, reason: reopenReason, approvalId: 'inexistente' }, tick()), 'REGLA_NEGOCIO', /no existe/)
    const approvalId = await approve(db(), 'venta.anular', cashReopenApprovalPayload({ sessionId: cash.id, reason: reopenReason }), session(), tick())
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: cash.id, reason: reopenReason, approvalId }, tick()), 'REGLA_NEGOCIO', /otra operación/)
  })

  it('aprobación sellada rechaza motivo cambiado y puede usarse con el motivo original una sola vez', async () => {
    const cash = open()
    close(cash.id)
    const approvalId = await authorization(cash.id)
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: cash.id, reason: 'Otro motivo diferente', approvalId }, tick()), 'REGLA_NEGOCIO', /datos cambiaron/)
    expect(sql().prepare('SELECT consumed_at FROM approvals WHERE id = ?').get(approvalId)).toEqual({ consumed_at: null })
    const reopened = reopenCashSession(db(), session(), { sessionId: cash.id, reason: reopenReason, approvalId }, tick())
    expect(reopened).toMatchObject({ status: 'abierta', closedAt: null, closedByName: null, differenceCents: null })
    expect(sql().prepare('SELECT consumed_ref FROM approvals WHERE id = ?').get(approvalId))
      .toEqual({ consumed_ref: `cash_reopen:${cash.id}:${new Date(clock).toISOString()}` })
    close(cash.id)
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: cash.id, reason: reopenReason, approvalId }, tick()), 'REGLA_NEGOCIO', /ya fue usada/)
  })

  it('el sello incluye sessionId: una aprobación de otra caja no habilita reabrir', async () => {
    const first = open()
    close(first.id)
    const second = open()
    close(second.id)
    const approvalId = await authorization(first.id)
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: second.id, reason: reopenReason, approvalId }, tick()), 'REGLA_NEGOCIO', /datos cambiaron/)
  })

  it('solo reabre la última caja del mismo usuario y PC aunque las posteriores estén cerradas', async () => {
    const first = open()
    close(first.id)
    const second = open()
    close(second.id)
    const approvalId = await authorization(first.id)
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: first.id, reason: reopenReason, approvalId }, tick()), 'REGLA_NEGOCIO', /última caja/)
    expect((await reopen(second.id)).status).toBe('abierta')
  })

  it('si el usuario ya tiene otra caja abierta en esa PC no reabre la anterior', async () => {
    const first = open()
    close(first.id)
    const second = open()
    const approvalId = await authorization(first.id)
    rejectsWithoutWriting(() => reopenCashSession(db(), session(), { sessionId: first.id, reason: reopenReason, approvalId }, tick()), 'REGLA_NEGOCIO', /última caja|caja abierta/)
    expect(currentCashSession(db(), session())?.id).toBe(second.id)
  })

  it('la última caja se determina por usuario y PC, sin bloquear por otras cajas ajenas', async () => {
    const first = open()
    close(first.id)
    open(0, session('cashier'))
    open(0, secondPc())
    expect((await reopen(first.id)).status).toBe('abierta')
  })

  it('tras reabrir vende y el nuevo cierre actualiza filas sin duplicarlas; auditoría conserva el arqueo anterior', async () => {
    const cash = open()
    sell(mixed())
    const firstClosed = close(cash.id, [{ method: 'efectivo', countedCents: 10_500 }, { method: 'yape', countedCents: 450 }], 'Primer arqueo con diferencias')
    const beforeRows = sql().prepare('SELECT id, method, created_at FROM cash_counts WHERE session_id = ? ORDER BY method').all(cash.id)
    const reopened = await reopen(cash.id)
    expect(reopened.reopenedAt).toBe(new Date(clock).toISOString())
    expect(reopened.methods.every((m) => m.countedCents === null && m.differenceCents === null)).toBe(true)
    sell(mixed())
    const secondClosed = close(cash.id, [{ method: 'efectivo', countedCents: 11_200 }, { method: 'yape', countedCents: 800 }])
    expect(secondClosed).toMatchObject({ status: 'cerrada', salesCount: 2, salesTotalCents: 2000, differenceCents: 0, closingNotes: null })
    expect(sql().prepare('SELECT id, method, created_at FROM cash_counts WHERE session_id = ? ORDER BY method').all(cash.id)).toEqual(beforeRows)
    expect(sql().prepare('SELECT method, expected_cents, counted_cents, difference_cents FROM cash_counts WHERE session_id = ? ORDER BY method').all(cash.id))
      .toEqual([{ method: 'efectivo', expected_cents: 11_200, counted_cents: 11_200, difference_cents: 0 },
        { method: 'yape', expected_cents: 800, counted_cents: 800, difference_cents: 0 }])
    const logs = sql().prepare(`SELECT action, "before", "after" FROM audit_log
      WHERE entity_id = ? AND action IN ('caja.cerrar', 'caja.reabrir') ORDER BY occurred_at`).all(cash.id) as { action: string; before: string | null; after: string }[]
    expect(logs.map((r) => r.action)).toEqual(['caja.cerrar', 'caja.reabrir', 'caja.cerrar'])
    expect(JSON.parse(logs[0]!.after)).toMatchObject({ notes: 'Primer arqueo con diferencias', lines: expect.arrayContaining([
      { method: 'efectivo', expected: 10_600, counted: 10_500 }, { method: 'yape', expected: 400, counted: 450 }
    ]) })
    expect(JSON.parse(logs[1]!.before!)).toEqual({ methods: firstClosed.methods, closedAt: firstClosed.closedAt, notes: firstClosed.closingNotes })
    expect(JSON.parse(logs[1]!.after)).toMatchObject({ reason: reopenReason, approverId: 'owner', approvalStatus: 'verificada' })
  })

  it('historial respeta ambos bordes del día en Lima, incluso en cambio de mes', () => {
    const dates = ['2026-11-01T04:59:59.999Z', '2026-11-01T05:00:00.000Z', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00.000Z']
    const ids = dates.map((at) => {
      const now = Date.parse(at)
      const cash = open(0, session(), now)
      closeCashSession(db(), session(), { sessionId: cash.id, counts: [{ method: 'efectivo', countedCents: 0 }], notes: null }, now)
      return cash.id
    })
    expect(history({ from: '2026-11-01', to: '2026-11-01' }).map((r) => r.id)).toEqual([ids[2], ids[1]])
    expect(history({ from: '2026-10-31', to: '2026-10-31' }).map((r) => r.id)).toEqual([ids[0]])
    expect(history({ from: '2026-11-02', to: '2026-11-02' }).map((r) => r.id)).toEqual([ids[3]])
    expect(history({ from: '2026-10-31', to: '2026-11-02' })).toHaveLength(4)
  })

  it('historial filtra por usuario, PC y ambos; sin caja.ver_todas solo muestra las propias', () => {
    const owner = open()
    const cashier = open(100, session('cashier'))
    const pc2 = secondPc()
    const remote = open(200, pc2)
    const remoteCashier = open(300, session('cashier', { terminalId: pc2.terminalId }))
    expect(history().map((r) => r.id)).toEqual([remoteCashier.id, remote.id, cashier.id, owner.id])
    expect(history({ userId: 'cashier' }).map((r) => r.id)).toEqual([remoteCashier.id, cashier.id])
    expect(history({ terminalId: 'pc-2' }).map((r) => r.id)).toEqual([remoteCashier.id, remote.id])
    expect(history({ userId: 'cashier', terminalId: 'terminal' }).map((r) => r.id)).toEqual([cashier.id])
    expect(history({}, session('cashier')).map((r) => r.id)).toEqual([remoteCashier.id, cashier.id])
    expect(history({ userId: 'owner' }, session('cashier')).map((r) => r.id)).toEqual([remoteCashier.id, cashier.id])
    expect(history({ terminalId: 'terminal' }, session('cashier')).map((r) => r.id)).toEqual([cashier.id])
    expect(history({ userId: 'cashier', terminalId: 'pc-2' })[0]).toMatchObject({ userName: 'Nombre cashier', terminalName: 'PC secundaria' })
  })

  it('historial excluye ventas anuladas y notas de crédito, muestra diferencia solo cerrada y marca reapertura', async () => {
    const cash = open()
    sell()
    const cancelled = sell(input({ docType: 'boleta' }))
    await cancel(cancelled)
    expect(sql().prepare('SELECT COUNT(*) AS n FROM sales').get()).toEqual({ n: 3 })
    expect(history()[0]).toMatchObject({ id: cash.id, status: 'abierta', salesTotalCents: 1000, differenceCents: null, reopened: false })
    close(cash.id, [{ method: 'efectivo', countedCents: 10_900 }], 'Faltante de cien céntimos')
    expect(history()[0]).toMatchObject({ status: 'cerrada', salesTotalCents: 1000, differenceCents: -100, reopened: false })
    await reopen(cash.id)
    expect(sql().prepare('SELECT difference_cents FROM cash_counts WHERE session_id = ?').get(cash.id)).toEqual({ difference_cents: -100 })
    expect(history()[0]).toMatchObject({ status: 'abierta', closedAt: null, differenceCents: null, reopened: true })
    close(cash.id, [{ method: 'efectivo', countedCents: 11_050 }], 'Sobrante revisado')
    expect(history()[0]).toMatchObject({ status: 'cerrada', differenceCents: 50, reopened: true })
  })

  it('historial cerrado sin movimientos ni diferencias devuelve cero', () => {
    const cash = open(0)
    close(cash.id, [{ method: 'efectivo', countedCents: 0 }])
    expect(history()[0]).toMatchObject({ id: cash.id, status: 'cerrada', salesTotalCents: 0, differenceCents: 0 })
  })

  // Regresión (bug hallado por los tests de Codex, corregido).
  it('al volver a cerrar con esperado y contado cero reemplaza también el arqueo anterior', async () => {
    const cash = open(0)
    const saleId = sell()
    close(cash.id, [{ method: 'efectivo', countedCents: 1100 }], 'Sobrante inicial')
    await reopen(cash.id)
    await cancel(saleId)
    const closed = close(cash.id, [{ method: 'efectivo', countedCents: 0 }])
    const cashLine = method(closed, 'efectivo')
    expect({ expected: cashLine.expectedCents, counted: cashLine.countedCents, difference: cashLine.differenceCents,
      totalDifference: closed.differenceCents, historyDifference: history()[0]?.differenceCents }).toEqual({
      expected: 0, counted: 0, difference: 0, totalDifference: 0, historyDifference: 0
    })
  })
  describe('regresiones revisión adversarial fase 7', () => {
    it('reintentar un movimiento con el mismo opId no lo duplica; con otro contenido es conflicto', () => {
      open(10_000)
      const mv = { opId: randomUUID(), type: 'ingreso' as const, amountCents: 1000, reason: 'Reposición de fondo' }
      addCashMovement(db(), session(), mv, tick())
      const again = addCashMovement(db(), session(), mv, tick())
      expect(again.movements).toHaveLength(1)
      expect(() => addCashMovement(db(), session(), { ...mv, amountCents: 2000 }, tick())).toThrowError(expect.objectContaining({ code: 'CONFLICTO' }))
    })

    it('un medio electrónico acepta contado negativo; el efectivo no', () => {
      const cash = open(0)
      const ok = cashCloseInputSchema.safeParse({ sessionId: cash.id, counts: [{ method: 'efectivo', countedCents: 0 }, { method: 'yape', countedCents: -1000 }], notes: 'Devolución de otro turno' })
      expect(ok.success).toBe(true)
      expect(() => closeCashSession(db(), session(), { sessionId: cash.id, counts: [{ method: 'efectivo', countedCents: -1 }], notes: 'x' }, tick())).toThrow(/negativo/)
    })
  })
})
