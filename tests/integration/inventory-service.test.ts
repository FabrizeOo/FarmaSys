import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { adjustmentApprovalAction, adjustmentApprovalPayload, adjustmentInputSchema, countScopeSchema, type AdjustmentInput } from '../../src/shared/inventory'
import { addCountLot, cancelCount, confirmCount, countApprovalData, getCount, inventoryAlerts, kardex, registerAdjustment, registerInitialStock, setCounted, startCount } from '../../src/main/domains/inventory/service'
import { lotBalance } from '../../src/main/domains/inventory/ledger'
import { setSetting } from '../../src/main/services/settings'
import { addBranch, approve, authDb, AT, createProduct, expectStockMatchesLedger, inventorySnapshot, lot, move, NOW, session, TODAY } from './helpers/catalog-db'
import { setProductActive } from '../../src/main/domains/products/service'

describe('servicio de inventario con SQLite y PIN reales', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  let p: string
  let l: string
  beforeEach(async () => { f = await authDb(); p = createProduct(f.db, { minStockBase: 5 }); l = lot(f.db, p); move(f.db, p, l, 10, 10000) })
  afterEach(() => f.close())
  const scope = countScopeSchema.parse({})
  const adjustment = (patch: Partial<AdjustmentInput> = {}): AdjustmentInput => ({
    type: 'ajuste_negativo', productId: p, lotId: l, newLot: null, qtyBase: 2, reason: 'Conteo de prueba', approvalId: 'pending', ...patch
  })
  const grant = async (input: AdjustmentInput, requester = session()) => ({
    ...input, approvalId: await approve(f.db, adjustmentApprovalAction(input.type), adjustmentApprovalPayload(input), requester)
  })
  const query = (patch = {}) => ({ productId: p, lotId: null, from: null, to: null, ...patch })

  it.each(['ajuste_positivo', 'ajuste_negativo', 'merma', 'baja_vencimiento'] as const)('consume la acción correcta, audita y registra %s', async (type) => {
    if (type === 'baja_vencimiento') { l = lot(f.db, p, 'OLD', '2026-11-12'); move(f.db, p, l, 10) }
    const input = await grant(adjustment({ type }))
    const result = registerAdjustment(f.db, session(), input, NOW + 10000)
    expect(result.lotBalance).toBe(type === 'ajuste_positivo' ? 12 : 8)
    expect(f.db.$client.prepare('SELECT consumed_at, consumed_ref FROM approvals WHERE id = ?').get(input.approvalId)).toEqual({ consumed_at: new Date(NOW + 10000).toISOString(), consumed_ref: expect.stringMatching(/^inventory_adjustment:/) })
    expect(f.db.$client.prepare('SELECT action, entity_id, "after" FROM audit_log WHERE entity_id = ?').get(result.movementId)).toMatchObject({
      action: `inventario.${type}`, entity_id: result.movementId, after: expect.stringContaining('owner')
    })
    expectStockMatchesLedger(f.db)
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), input, NOW + 11000)).toThrow(/ya fue usada/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it.each(['cantidad', 'lote', 'motivo'] as const)('alterar %s después de aprobar rechaza y no escribe', async (field) => {
    const second = lot(f.db, p, 'SECOND')
    move(f.db, p, second, 10)
    const input = await grant(adjustment())
    const patch = field === 'cantidad' ? { qtyBase: 3 } : field === 'lote' ? { lotId: second } : { reason: 'Otro motivo distinto' }
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), { ...input, ...patch }, NOW + 10000)).toThrow(/datos cambiaron/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it.each(['ajuste_negativo', 'baja_vencimiento'] as const)('%s no acepta la aprobación de la otra acción', async (type) => {
    l = lot(f.db, p, 'OLD', '2026-11-12'); move(f.db, p, l, 10)
    const input = adjustment({ type })
    input.approvalId = await approve(f.db, type === 'baja_vencimiento' ? 'inventario.ajustar' : 'inventario.baja', adjustmentApprovalPayload(input))
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), input, NOW + 10000)).toThrow(/otra operaci/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it('rechaza PIN inexistente y aprobación de otro solicitante sin cambios', async () => {
    expect(() => registerAdjustment(f.db, session(), adjustment(), NOW)).toThrow(/autorización no existe/)
    const input = await grant(adjustment(), session('cashier'))
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), input, NOW + 10000)).toThrow(/otro usuario/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it.each([TODAY, '2027-01-01'])('baja por vencimiento bloquea lote que vence %s y deja libre el PIN', async (expiry) => {
    l = lot(f.db, p, 'CURRENT', expiry); move(f.db, p, l, 10)
    const input = await grant(adjustment({ type: 'baja_vencimiento' }))
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), input, NOW + 10000)).toThrow(/solo para lotes vencidos/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it('salida fallida revierte consumo y permite usar la misma aprobación tras reponer stock', async () => {
    const input = await grant(adjustment({ qtyBase: 11 }))
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), input, NOW + 10000)).toThrowError(expect.objectContaining({ code: 'REGLA_NEGOCIO' }))
    expect(inventorySnapshot(f.db)).toEqual(before)
    move(f.db, p, l, 1)
    expect(registerAdjustment(f.db, session(), input, NOW + 11000).lotBalance).toBe(0)
  })

  it('ajuste positivo crea lote y un fallo posterior revierte también el lote nuevo', async () => {
    const input = await grant(adjustment({ type: 'ajuste_positivo', lotId: null, newLot: { lotCode: 'NEW', expiryDate: '2027-03-01' } }))
    const before = inventorySnapshot(f.db)
    expect(() => registerAdjustment(f.db, session(), { ...input, reason: 'Motivo alterado' }, NOW + 10000)).toThrow()
    expect(inventorySnapshot(f.db)).toEqual(before)
    const result = registerAdjustment(f.db, session(), adjustmentInputSchema.parse(input), NOW + 11000)
    expect(lotBalance(f.db, 'branch', result.lotId)).toBe(2)
  })

  it.each(['ajuste_negativo', 'merma', 'baja_vencimiento'] as const)('el contrato rechaza lote nuevo en %s antes de ejecutar el servicio', (type) => {
    const before = inventorySnapshot(f.db)
    expect(adjustmentInputSchema.safeParse(adjustment({ type, lotId: null, newLot: { lotCode: 'NEW', expiryDate: TODAY } })).success).toBe(false)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it('stock inicial permite varios lotes una sola vez por sucursal y audita', () => {
    const fresh = createProduct(f.db)
    const input = { productId: fresh, lines: [
      { lotCode: 'A', expiryDate: '2027-01-01', qtyBase: 3, unitCostCents: 1.2345 },
      { lotCode: 'B', expiryDate: '2027-02-01', qtyBase: 4, unitCostCents: null }
    ] }
    expect(registerInitialStock(f.db, session(), input, true, NOW)).toBe(7)
    expect(f.db.$client.prepare('SELECT unit_cost_micro_provisional c FROM movement_costs WHERE movement_id IN (SELECT id FROM inventory_movements WHERE product_id = ?) ORDER BY rowid').all(fresh)).toEqual([{ c: 12345 }, { c: 12345 }])
    const before = inventorySnapshot(f.db)
    expect(() => registerInitialStock(f.db, session(), input, true, NOW)).toThrow(/ya tiene movimientos/)
    expect(inventorySnapshot(f.db)).toEqual(before)
    expect(f.db.$client.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'inventario.inicial' AND entity_id = ?").get(fresh)).toEqual({ n: 1 })
    addBranch(f.db)
    expect(registerInitialStock(f.db, session('owner', { branchId: 'other' }), input, true, NOW)).toBe(7)
    expectStockMatchesLedger(f.db)
  })

  it('costo sin permiso en la segunda línea revierte incluso la primera y sus lotes', () => {
    const fresh = createProduct(f.db)
    const before = inventorySnapshot(f.db)
    expect(() => registerInitialStock(f.db, session(), { productId: fresh, lines: [
      { lotCode: 'A', expiryDate: TODAY, qtyBase: 1, unitCostCents: null },
      { lotCode: 'B', expiryDate: TODAY, qtyBase: 1, unitCostCents: 10 }
    ] }, false, NOW)).toThrowError(expect.objectContaining({ code: 'SIN_PERMISO' }))
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it('alertas solo suman stock vigente para mínimo, respetan setting y omiten inactivos en bajo stock', () => {
    const low = createProduct(f.db, { minStockBase: 5 })
    const old = lot(f.db, low, 'EXPIRED', '2026-11-12')
    const today = lot(f.db, low, 'TODAY', TODAY)
    const near = lot(f.db, low, 'NEAR', '2026-11-20')
    const far = lot(f.db, p, 'FAR', '2026-12-01')
    const zero = lot(f.db, low, 'ZERO', '2026-11-11')
    move(f.db, low, old, 100); move(f.db, low, today, 2); move(f.db, low, near, 1); move(f.db, p, far, 1)
    const inactive = createProduct(f.db, { minStockBase: 5 })
    setProductActive(f.db, session(), inactive, false, AT)
    setSetting(f.db, 'expiry_alert_days', [7], null, AT)
    const alerts = inventoryAlerts(f.db, 'branch', TODAY)
    expect(alerts.days).toEqual([7])
    expect(alerts.lowStock.map((x) => [x.productId, x.qtyBase])).toEqual([[low, 3]])
    expect(alerts.expiring.map((x) => x.lotId)).toEqual([today, near])
    expect(alerts.expired.map((x) => x.lotId)).toEqual([old])
    expect(alerts.expired.map((x) => x.lotId)).not.toContain(zero)
  })

  it('kardex usa día Lima: incluye 23:30 UTC+1, excluye ambos bordes externos y calcula apertura/corrido', () => {
    const fresh = createProduct(f.db)
    const a = lot(f.db, fresh, 'A')
    move(f.db, fresh, a, 5, 20000, { at: '2026-11-13T04:59:59.999Z' })
    move(f.db, fresh, a, 2, 20000, { at: '2026-11-13T05:00:00.000Z' })
    move(f.db, fresh, a, -3, null, { at: '2026-11-14T04:30:00.000Z' })
    move(f.db, fresh, a, 1, 20000, { at: '2026-11-14T05:00:00.000Z' })
    const page = kardex(f.db, 'branch', { ...query(), productId: fresh, from: TODAY, to: TODAY }, true)
    expect(page).toMatchObject({ openingBalance: 5, openingValueCents: 10 })
    expect(page.rows.map((r) => [r.occurredAt, r.balance, r.qtyIn, r.qtyOut, r.valueCents])).toEqual([
      ['2026-11-13T05:00:00.000Z', 7, 2, 0, 14], ['2026-11-14T04:30:00.000Z', 4, 0, 3, 8]
    ])
  })

  it('kardex por lote conserva saldo propio y sin costos no expone ninguna clave sensible', () => {
    const second = lot(f.db, p, 'SECOND')
    move(f.db, p, second, 8, 20000)
    move(f.db, p, l, -2)
    const page = kardex(f.db, 'branch', query({ lotId: l }), false)
    expect(page.rows.map((r) => r.balance)).toEqual([10, 8])
    expect(page).not.toHaveProperty('openingValueCents')
    for (const row of page.rows) for (const key of ['unitCostMicro', 'valueCents', 'avgCostMicro']) expect(row).not.toHaveProperty(key)
    const valued = kardex(f.db, 'branch', query({ lotId: l, from: '2026-11-14' }), true)
    expect(valued.openingBalance).toBe(8)
    expect(valued.rows).toEqual([])
    expect(kardex(f.db, 'branch', query(), true).rows[2]).toMatchObject({ avgCostMicro: 14445 })
    expect(() => kardex(f.db, 'branch', query({ lotId: lot(f.db, createProduct(f.db)) }), false)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
  })

  // BUG I1: kardex ignora unit_cost_micro_final de salidas y vuelve a calcular el promedio local.
  it('BUG corregido I1: el kardex de salida muestra el costo definitivo en vez del provisional local', () => {
    const sale = move(f.db, p, l, -2)
    f.db.$client.prepare('UPDATE movement_costs SET unit_cost_micro_final = 25000 WHERE movement_id = ?').run(sale.id)
    const row = kardex(f.db, 'branch', query(), true).rows.find((r) => r.id === sale.id)
    expect(row?.unitCostMicro).toBe(25000)
  })

  it('solo una toma abierta por sucursal; otra sucursal puede abrir la suya', () => {
    startCount(f.db, session(), scope, NOW)
    expect(() => startCount(f.db, session(), scope, NOW)).toThrow(/Ya hay una toma/)
    addBranch(f.db)
    move(f.db, p, l, 1, null, { branchId: 'other' })
    expect(startCount(f.db, session('owner', { branchId: 'other' }), scope, NOW)).toEqual(expect.any(String))
  })

  it('confirmar exige PIN correcto y payload actual; un cambio contado invalida la aprobación', async () => {
    const id = startCount(f.db, session(), scope, NOW + 10000)
    const item = getCount(f.db, 'branch', id).lines[0]!
    setCounted(f.db, session(), id, item.id, 7, AT)
    expect(() => confirmCount(f.db, session(), id, 'missing', NOW)).toThrow()
    const wrong = await approve(f.db, 'inventario.ajustar', countApprovalData(f.db, id))
    expect(() => confirmCount(f.db, session(), id, wrong, NOW)).toThrow(/otra operaci/)
    const pin = await approve(f.db, 'inventario.toma_fisica', countApprovalData(f.db, id))
    setCounted(f.db, session(), id, item.id, 6, AT)
    const before = inventorySnapshot(f.db)
    expect(() => confirmCount(f.db, session(), id, pin, NOW + 10000)).toThrow(/datos cambiaron/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it('confirmar genera contado-esperado, omite sin contar/cero diferencia y cierra toda edición', async () => {
    const b = lot(f.db, p, 'B'); const c = lot(f.db, p, 'C'); const d = lot(f.db, p, 'D')
    move(f.db, p, b, 3); move(f.db, p, c, 5); move(f.db, p, d, 4)
    const id = startCount(f.db, session(), scope, NOW + 10000)
    for (const item of getCount(f.db, 'branch', id).lines) {
      const value = item.lotId === l ? 7 : item.lotId === b ? 5 : item.lotId === c ? 5 : null
      setCounted(f.db, session(), id, item.id, value, AT)
    }
    const pin = await approve(f.db, 'inventario.toma_fisica', countApprovalData(f.db, id))
    expect(confirmCount(f.db, session(), id, pin, NOW + 11000)).toEqual({ adjustments: 2 })
    expect(f.db.$client.prepare("SELECT lot_id, qty_base FROM inventory_movements WHERE type = 'toma_fisica' ORDER BY qty_base").all()).toEqual([{ lot_id: l, qty_base: -3 }, { lot_id: b, qty_base: 2 }])
    expect(getCount(f.db, 'branch', id).status).toBe('confirmada')
    const before = inventorySnapshot(f.db)
    expect(() => setCounted(f.db, session(), id, getCount(f.db, 'branch', id).lines[0]!.id, 1)).toThrow(/cerrada/)
    expect(() => addCountLot(f.db, session(), id, p, 'CLOSED', TODAY)).toThrow(/cerrada/)
    expect(() => confirmCount(f.db, session(), id, pin, NOW)).toThrow(/cerrada/)
    expect(() => cancelCount(f.db, session(), id)).toThrow(/cerrada/)
    expect(inventorySnapshot(f.db)).toEqual(before)
    expectStockMatchesLedger(f.db)
  })

  it('venta durante toma que dejaría negativo revierte todos los ajustes, estado y consumo del PIN', async () => {
    const b = lot(f.db, p, 'B'); move(f.db, p, b, 5)
    const id = startCount(f.db, session(), scope, NOW + 10000)
    for (const item of getCount(f.db, 'branch', id).lines) setCounted(f.db, session(), id, item.id, item.lotId === l ? 11 : 0, AT)
    move(f.db, p, b, -4, null, { at: new Date(NOW + 11000).toISOString() })
    const pin = await approve(f.db, 'inventario.toma_fisica', countApprovalData(f.db, id))
    const before = inventorySnapshot(f.db)
    expect(() => confirmCount(f.db, session(), id, pin, NOW + 12000)).toThrow(/se vendió durante la toma.*vuelva a contarlo/)
    expect(inventorySnapshot(f.db)).toEqual(before)
    expect(getCount(f.db, 'branch', id).lines.find((x) => x.lotId === b)?.movedSince).toBe(true)
  })

  it('addCountLot crea lote inexistente con esperado cero y agrega un lote existente con su saldo actual', () => {
    const id = startCount(f.db, session(), scope, NOW + 10000)
    const newItem = addCountLot(f.db, session(), id, p, 'FOUND', '2027-03-01', AT)
    expect(addCountLot(f.db, session(), id, p, 'FO-UND', '2027-03-01', AT)).toBe(newItem)
    const another = createProduct(f.db)
    const existing = lot(f.db, another, 'EXISTING'); move(f.db, another, existing, 9)
    const existingItem = addCountLot(f.db, session(), id, another, 'EXISTING', '2027-01-01', AT)
    expect(getCount(f.db, 'branch', id).lines.find((x) => x.id === newItem)).toMatchObject({ expectedBase: 0, countedBase: null })
    expect(getCount(f.db, 'branch', id).lines.find((x) => x.id === existingItem)).toMatchObject({ expectedBase: 9 })
    cancelCount(f.db, session(), id, AT)
    const before = inventorySnapshot(f.db)
    expect(() => setCounted(f.db, session(), id, newItem, 2, AT)).toThrow(/cerrada/)
    expect(() => addCountLot(f.db, session(), id, p, 'NO', TODAY, AT)).toThrow(/cerrada/)
    expect(inventorySnapshot(f.db)).toEqual(before)
    expect(startCount(f.db, session(), scope, NOW)).toEqual(expect.any(String))
  })
})
