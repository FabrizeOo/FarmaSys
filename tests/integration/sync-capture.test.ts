import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/db/client'
import {
  activeOps, finalizeOp, isCaptureEnabled, loadCaptureState, recoverOrphans,
  runOp, setCaptureEnabled, withoutCapture
} from '../../src/main/sync/capture'
import { SYNC_TABLES, SYNC_TABLES_IN_ORDER } from '../../src/main/sync/manifest'
import { openCashSession, registerSale, saveCustomer, voidSale } from '../../src/main/domains/sales/service'
import { saveProduct } from '../../src/main/domains/products/service'
import { addCashMovement, closeCashSession } from '../../src/main/domains/cash/service'
import { registerAdjustment } from '../../src/main/domains/inventory/service'
import { annulPurchase, registerPayment, registerPurchase, saveSupplier } from '../../src/main/domains/purchases/service'
import { requestApproval } from '../../src/main/domains/auth/approvals'
import { setSetting } from '../../src/main/services/settings'
import { controlledApprovalPayload, saleInputSchema, saleVoidApprovalPayload } from '../../src/shared/sales'
import { adjustmentApprovalAction, adjustmentApprovalPayload, type AdjustmentInput } from '../../src/shared/inventory'
import { purchaseAnnulApprovalPayload, purchaseInputSchema, supplierInputSchema } from '../../src/shared/purchases'
import { approve, AT, createProduct, lot, move, NOW, productData, session } from './helpers/catalog-db'
import { PIN } from './helpers/auth-db'
import { prescription } from './helpers/reports-db'
import { count, deferred, expectAllowed, insertCategory, outbox, syncDb } from './helpers/sync-db'

// Sin mocks de ALS, triggers, migraciones, servicios, transacciones ni hash.
describe('captura local: contratos e invariantes adversariales', () => {
  let f: Awaited<ReturnType<typeof syncDb>>
  const db = () => f.db
  const sql = () => db().$client
  const meta = (opType = 'catalog.createCategory') => ({ opType, authorId: 'owner', terminalId: 'terminal' })
  const op = <T>(channel: string, fn: () => T | Promise<T>) => runOp(db(), meta(channel), fn)
  const last = () => outbox(db()).at(-1)!.payload
  const tables = () => last().rows.map(r => r.t)
  const seed = <T>(fn: () => T) => withoutCapture(fn)
  const when = NOW + 60_000

  function stock(condition: 'libre' | 'receta' | 'controlado' = 'libre') {
    return seed(() => {
      const productId = createProduct(db(), { saleCondition: condition, units: [{ name: 'tableta', factor: 1, priceCents: 118, isDefault: true }] })
      const unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(productId) as { id: string }).id
      const lotId = lot(db(), productId, 'VIGENTE', '2027-12-31')
      move(db(), productId, lotId, 100, 500_000)
      openCashSession(db(), session(), 1000, NOW)
      return { productId, unitId, lotId }
    })
  }
  function saleInput(p: { productId: string; unitId: string }, docType: 'boleta' | 'nota_venta', withRx = false) {
    return saleInputSchema.parse({
      opId: '00000000-0000-4000-8000-000000000001', docType, customerId: null, customer: null,
      lines: [{ productId: p.productId, unitId: p.unitId, qtyUnits: 1, lineDiscountCents: 0 }],
      globalDiscountCents: 0, payments: [{ method: 'efectivo', amountCents: 118, receivedCents: null, reference: null }],
      prescription: withRx ? prescription : null, discountApprovalId: null, controlledApprovalId: null
    })
  }
  function purchaseFixture() {
    return seed(() => {
      const productId = createProduct(db())
      const unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(productId) as { id: string }).id
      const supplierId = saveSupplier(db(), session(), null, supplierInputSchema.parse({
        ruc: '20100070970', businessName: 'Droguería de prueba', tradeName: null, contactName: null,
        phone: null, email: null, address: null, paymentTermsDays: 30, notes: null, active: true
      }), NOW).id
      const input = purchaseInputSchema.parse({
        supplierId, docType: 'factura', docSeries: 'F001', docNumber: '1', issueDate: '2026-11-13',
        paymentCondition: 'credito', dueDate: '2026-11-30', notes: null, acceptShortExpiry: false,
        items: [{ productId, unitId, qtyUnits: 10, bonusUnits: 0, lotCode: 'COMPRA', expiryDate: '2027-12-31',
          unitCostCents: 118, discountCents: 0, newSalePriceCents: 150 }]
      })
      return { productId, unitId, input }
    })
  }

  beforeEach(async () => { f = await syncDb() })
  afterEach(() => { f?.close() })

  it.each([
    ['boleta', false], ['nota_venta', false], ['boleta', true], ['nota_venta', true]
  ] as const)('venta real %s, receta=%s: solo tablas y movimientos declarados', async (docType, withRx) => {
    const p = stock(withRx ? 'receta' : 'libre')
    const saleId = await op('sales.register', () => registerSale(db(), session(), saleInput(p, docType, withRx), when))
    expect(outbox(db())).toHaveLength(1)
    expectAllowed(last(), 'sales.register')
    expect(tables()).toEqual(expect.arrayContaining(['sales', 'sale_items', 'sale_item_lots', 'sale_item_costs', 'sale_payments',
      'document_series', 'inventory_movements', 'movement_costs', 'audit_log']))
    expect(last().rows.find(r => r.t === 'sales')!.r).toMatchObject({ id: saleId, total_cents: 118, number: 1 })
    expect(tables().includes('prescriptions')).toBe(withRx)
    expect(tables().includes('einvoice_documents')).toBe(docType === 'boleta')
    expect(last().rows.find(r => r.t === 'inventory_movements')!.r).toMatchObject({ type: 'venta', qty_base: -1 })
  })

  it('venta controlada: conserva receta, registro sanitario y aprobación consumida', async () => {
    const p = stock('controlado')
    const input = saleInput(p, 'boleta', true)
    seed(() => {
      sql().prepare("UPDATE profiles SET cqfp = '01234' WHERE id = 'supervisor'").run()
      sql().prepare("INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES ('qf', 'role-supervisor', 'ventas.controlados_aprobar', ?, ?)").run(AT, AT)
    })
    input.controlledApprovalId = await withoutCapture(async () => (await requestApproval(db(), session(), {
      action: 'venta.controlado', payload: controlledApprovalPayload(input, [p.productId]), approverId: 'supervisor', pin: PIN
    }, when)).approvalId)
    await op('sales.register', () => registerSale(db(), session(), input, when))
    expectAllowed(last(), 'sales.register')
    expect(tables()).toEqual(expect.arrayContaining(['prescriptions', 'controlled_records', 'approvals']))
    expect(last().rows.find(r => r.t === 'controlled_records')!.r).toMatchObject({ product_id: p.productId, qty_base: 1, approved_by: 'supervisor' })
    expect(last().rows.find(r => r.t === 'approvals')!.r.consumed_ref).toBeTruthy()
  })

  it('anulación real de boleta: captura NC con líneas y reversión de kardex', async () => {
    const p = stock()
    const saleId = seed(() => registerSale(db(), session(), saleInput(p, 'boleta'), when))
    const reason = 'Error de digitación'
    const approvalId = await withoutCapture(() => approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), session(), when))
    await op('sales.void', () => voidSale(db(), session(), { saleId, reason, approvalId }, when))
    expectAllowed(last(), 'sales.void')
    expect(tables()).toEqual(expect.arrayContaining(['sales', 'sale_items', 'sale_voids', 'document_series', 'einvoice_documents', 'inventory_movements', 'movement_costs', 'approvals', 'audit_log']))
    const nc = last().rows.find(r => r.t === 'sales')!.r
    expect(nc).toMatchObject({ doc_type: 'nota_credito', ref_sale_id: saleId, total_cents: 118 })
    expect(last().rows.find(r => r.t === 'sale_items')!.r).toMatchObject({ sale_id: nc.id, total_cents: 118 })
    expect(last().rows.find(r => r.t === 'inventory_movements')!.r).toMatchObject({ type: 'anulacion_venta', qty_base: 1 })
  })

  it('saveProduct real crea categoría, laboratorio, unidades, códigos y precios permitidos', async () => {
    const id = await op('products.save', () => saveProduct(db(), session(), null, productData({
      categoryName: 'Categoría nueva', laboratoryName: 'Laboratorio nuevo', barcodes: [{ barcode: '7750000000001', unitName: 'tableta' }]
    }), { canEditPrices: true, at: AT }))
    expectAllowed(last(), 'products.save')
    expect(tables()).toEqual(expect.arrayContaining(['products', 'categories', 'laboratories', 'product_units', 'product_barcodes', 'price_history', 'audit_log']))
    expect(last().rows.find(r => r.t === 'products')!.r.id).toBe(id)
  })

  it('compra real a crédito con cambio de precio captura todos sus efectos permitidos', async () => {
    const p = purchaseFixture()
    await op('purchases.register', () => registerPurchase(db(), session(), p.input, { canEditPrices: true }, when))
    expectAllowed(last(), 'purchases.register')
    expect(tables()).toEqual(expect.arrayContaining(['purchases', 'purchase_items', 'purchase_item_costs', 'payables', 'lots',
      'inventory_movements', 'movement_costs', 'product_units', 'price_history', 'audit_log']))
    expect(last().rows.find(r => r.t === 'inventory_movements')!.r).toMatchObject({ type: 'compra', qty_base: 10 })
  })

  it('anulación de compra real solo captura tablas y devoluciones declaradas', async () => {
    const p = purchaseFixture()
    const purchaseId = seed(() => registerPurchase(db(), session(), p.input, { canEditPrices: true }, when))
    const reason = 'Comprobante duplicado'
    const approvalId = await withoutCapture(() => approve(db(), 'compra.anular', purchaseAnnulApprovalPayload({ purchaseId, reason }), session(), when))
    await op('purchases.annul', () => annulPurchase(db(), session(), { purchaseId, reason, approvalId }, when))
    expectAllowed(last(), 'purchases.annul')
    expect(tables()).toEqual(expect.arrayContaining(['purchases', 'payables', 'inventory_movements', 'movement_costs', 'approvals', 'audit_log']))
  })

  it('pago real de deuda solo captura el pago y auditoría declarados', async () => {
    const p = purchaseFixture()
    const purchaseId = seed(() => registerPurchase(db(), session(), p.input, { canEditPrices: true }, when))
    const payableId = (sql().prepare('SELECT id FROM payables WHERE purchase_id = ?').get(purchaseId) as { id: string }).id
    await op('payables.pay', () => registerPayment(db(), session(), { opId: randomUUID(), payableId, amountCents: 100, method: 'transferencia', reference: null, paidAt: '2026-11-13' }, when))
    expectAllowed(last(), 'payables.pay')
    expect(tables()).toEqual(expect.arrayContaining(['payable_payments', 'audit_log']))
  })

  it('ajuste real consume aprobación y captura solo tablas y movimientos declarados', async () => {
    const p = stock()
    const input: AdjustmentInput = { productId: p.productId, lotId: p.lotId, type: 'merma', qtyBase: 2,
      newLot: null, reason: 'Envases deteriorados', approvalId: 'pendiente' }
    input.approvalId = await withoutCapture(() => approve(db(), adjustmentApprovalAction(input.type), adjustmentApprovalPayload(input), session(), when))
    await op('inventory.adjust', () => registerAdjustment(db(), session(), input, when))
    expectAllowed(last(), 'inventory.adjust')
    expect(tables()).toEqual(expect.arrayContaining(['inventory_movements', 'movement_costs', 'approvals', 'audit_log']))
    expect(last().rows.find(r => r.t === 'inventory_movements')!.r).toMatchObject({ type: 'merma', qty_base: -2 })
  })

  it('apertura real de caja captura su sesión y auditoría permitidas', async () => {
    await op('cash.open', () => openCashSession(db(), session(), 1000, NOW))
    expectAllowed(last(), 'cash.open')
    expect(tables()).toEqual(expect.arrayContaining(['cash_sessions', 'audit_log']))
  })

  it('movimiento real de caja captura solo movimiento y auditoría permitidos', async () => {
    seed(() => openCashSession(db(), session(), 1000, NOW))
    await op('cash.movement', () => addCashMovement(db(), session(), {
      opId: '00000000-0000-4000-8000-000000000002', type: 'egreso', amountCents: 100, reason: 'Pago de movilidad'
    }, when))
    expectAllowed(last(), 'cash.movement')
    expect(tables()).toEqual(expect.arrayContaining(['cash_movements', 'audit_log']))
  })

  it('cierre real de caja captura arqueo, sesión final y auditoría permitidos', async () => {
    const cash = seed(() => openCashSession(db(), session(), 1000, NOW))
    await op('cash.close', () => closeCashSession(db(), session(), {
      sessionId: cash.id, counts: [{ method: 'efectivo', countedCents: 1000 }], notes: null
    }, when))
    expectAllowed(last(), 'cash.close')
    expect(tables()).toEqual(expect.arrayContaining(['cash_sessions', 'cash_counts', 'audit_log']))
    expect(last().rows.find(r => r.t === 'cash_sessions')!.r.status).toBe('cerrada')
  })

  it('saveCustomer real captura alta y edición con la última foto y tablas permitidas', async () => {
    const input = { docType: 'DNI' as const, docNumber: '12345678', name: 'Ana Inicial', address: null, phone: null, email: null }
    await op('customers.save', () => {
      saveCustomer(db(), session(), input, AT)
      saveCustomer(db(), session(), { ...input, name: 'Ana Final' }, AT)
    })
    expectAllowed(last(), 'customers.save')
    expect(tables()).toEqual(expect.arrayContaining(['customers', 'audit_log']))
    expect(last().rows.filter(r => r.t === 'customers')).toHaveLength(1)
    expect(last().rows.find(r => r.t === 'customers')!.r.name).toBe('Ana Final')
  })

  it('inserción y varias actualizaciones producen una única foto completa final', async () => {
    await op('catalog.createCategory', () => {
      insertCategory(db(), 'final')
      sql().prepare("UPDATE categories SET name = 'Intermedia', margin_bp = 1000 WHERE id = 'final'").run()
      sql().prepare("UPDATE categories SET name = 'Final', margin_bp = 4200, synced_at = ? WHERE id = 'final'").run(AT)
    })
    expect(last().rows).toEqual([{ t: 'categories', r: {
      id: 'final', branch_id: null, created_at: AT, updated_at: AT, deleted_at: null, name: 'Final', margin_bp: 4200
    } }])
    expect(count(db(), 'sync_capture')).toBe(0)
    expect(count(db(), 'sync_envelope')).toBe(0)
  })

  it('serializa booleanos reales true y false en el payload', async () => {
    await op('products.save', () => createProduct(db(), { isGeneric: true, active: false }))
    expect(last().rows.find(r => r.t === 'products')!.r).toMatchObject({ is_generic: true, active: false })
    expect(last().rows.find(r => r.t === 'product_units')!.r).toMatchObject({ is_base: true, is_default: true })
  })

  it('columnas JSON conservan objetos anidados, listas, booleanos y nulos', async () => {
    const value = { nombre: 'Ácido', lista: [1, false, null, { receta: true }] }
    await op('sistema.sesion', () => sql().prepare(`INSERT INTO audit_log
      (id, created_at, updated_at, action, entity, before, after, occurred_at)
      VALUES ('json', ?, ?, 'prueba', 'prueba', NULL, ?, ?)`).run(AT, AT, JSON.stringify(value), AT))
    expect(last().rows[0]).toMatchObject({ t: 'audit_log', r: { before: null, after: value } })
    expect(typeof last().rows[0]!.r.after).toBe('object')
  })

  it('hash SHA256 coincide con JSON.stringify(rows) calculado fuera de producción', async () => {
    await op('catalog.createCategory', () => { insertCategory(db(), 'uno'); insertCategory(db(), 'dos') })
    const saved = outbox(db())[0]!
    expect(saved.payload_hash).toBe(createHash('sha256').update(JSON.stringify(saved.payload.rows)).digest('hex'))
    expect(saved.payload_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(saved.id).toBe(saved.payload.op_id)
  })

  it('registra el sobre antes de la primera escritura y descarta una operación vacía', async () => {
    await op('catalog.createCategory', () => {
      expect(sql().prepare('SELECT op_type, author_id, terminal_id FROM sync_envelope').all())
        .toEqual([{ op_type: 'catalog.createCategory', author_id: 'owner', terminal_id: 'terminal' }])
    })
    expect(outbox(db())).toEqual([])
    expect(count(db(), 'sync_envelope')).toBe(0)
  })

  it('dos operaciones con awaits y finalización inversa no mezclan fotos ni autores', async () => {
    const a = deferred(), b = deferred()
    const first = runOp(db(), meta(), async () => {
      insertCategory(db(), 'a1'); await a.promise; insertCategory(db(), 'a2')
    })
    const second = runOp(db(), { ...meta(), authorId: 'cashier' }, async () => {
      insertCategory(db(), 'b1'); await b.promise; insertCategory(db(), 'b2')
    })
    try {
      expect(count(db(), 'sync_envelope')).toBe(2)
      b.resolve(); await second
      expect(last().rows.map(r => r.r.id)).toEqual(['b1', 'b2'])
      expect(last().author_id).toBe('cashier')
      a.resolve(); await first
      expect(last().rows.map(r => r.r.id)).toEqual(['a1', 'a2'])
      expect(last().author_id).toBe('owner')
      expect(activeOps()).toBe(0)
    } finally { a.resolve(); b.resolve(); await Promise.all([first, second]) }
  })

  it('savepoint anidado revertido no deja filas ni fotos en la operación exterior', async () => {
    await op('catalog.createCategory', () => sql().transaction(() => {
      insertCategory(db(), 'conservada')
      expect(() => sql().transaction(() => {
        insertCategory(db(), 'revertida')
        sql().prepare("UPDATE categories SET name = 'También revertido' WHERE id = 'conservada'").run()
        throw new Error('revertir savepoint')
      })()).toThrow('revertir savepoint')
    })())
    expect(last().rows.map(r => r.r.id)).toEqual(['conservada'])
    expect(last().rows[0]!.r.name).toBe('conservada')
    expect(sql().prepare("SELECT id FROM categories WHERE id = 'revertida'").get()).toBeUndefined()
  })

  it('error posterior a un commit conserva y empaqueta lo confirmado', async () => {
    const failure = new Error('handler roto después del commit')
    await expect(op('catalog.createCategory', () => {
      sql().transaction(() => insertCategory(db(), 'confirmada'))()
      throw failure
    })).rejects.toBe(failure)
    expect(last().rows.map(r => r.r.id)).toEqual(['confirmada'])
    expect(count(db(), 'sync_capture')).toBe(0)
    expect(count(db(), 'sync_envelope')).toBe(0)
  })

  it('error dentro de una transacción completa no empaqueta cambios revertidos', async () => {
    await expect(op('catalog.createCategory', () => sql().transaction(() => {
      insertCategory(db(), 'no-confirmada'); throw new Error('rollback total')
    })())).rejects.toThrow('rollback total')
    expect(outbox(db())).toEqual([])
    expect(count(db(), 'sync_capture')).toBe(0)
    expect(count(db(), 'sync_envelope')).toBe(0)
  })

  it('recupera tras reabrir la base el sobre original, autor, terminal y fecha del corte', () => {
    sql().prepare('INSERT INTO sync_envelope VALUES (?, ?, ?, ?, ?)').run('corte', 'catalog.createCategory', 'cashier', 'terminal-original', AT)
    insertCategory(db(), 'recuperada')
    sql().prepare("UPDATE sync_capture SET op_id = 'corte'").run()
    // No se borra nada: otra conexión modela el reinicio del proceso.
    const reopened = openDatabase(sql().name)
    try {
      loadCaptureState(reopened)
      expect(isCaptureEnabled(reopened)).toBe(true)
      expect(recoverOrphans(reopened)).toBe(1)
      expect(outbox(reopened)[0]!.payload).toMatchObject({
        op_id: 'corte', op_type: 'catalog.createCategory', author_id: 'cashier', terminal_id: 'terminal-original', created_at: AT
      })
      expect(outbox(reopened)[0]!.payload.rows.map(r => r.r.id)).toEqual(['recuperada'])
      expect(recoverOrphans(reopened)).toBe(0)
    } finally { reopened.$client.close() }
  })

  it('capturas sin op_id se agrupan en sistema.huerfana sin perder filas', () => {
    insertCategory(db(), 'sin-contexto-1'); insertCategory(db(), 'sin-contexto-2')
    expect(recoverOrphans(db())).toBe(1)
    expect(last()).toMatchObject({ op_type: 'sistema.huerfana', author_id: null, terminal_id: null })
    expect(last().rows.map(r => r.r.id)).toEqual(['sin-contexto-1', 'sin-contexto-2'])
    expect(count(db(), 'sync_capture')).toBe(0)
  })

  it('recuperación no toca operaciones aún activas aunque estén suspendidas', async () => {
    const gate = deferred()
    const pending = op('catalog.createCategory', async () => { insertCategory(db(), 'activa'); await gate.promise })
    try {
      expect(recoverOrphans(db())).toBe(0)
      expect(outbox(db())).toEqual([])
      expect(count(db(), 'sync_envelope')).toBe(1)
    } finally { gate.resolve(); await pending }
    expect(last().rows[0]!.r.id).toBe('activa')
  })

  it('escritura tardía heredada de una operación empaquetada crea otra del mismo tipo', async () => {
    const gate = deferred()
    let late!: Promise<void>
    await op('catalog.createCategory', () => {
      insertCategory(db(), 'temprana')
      late = (async () => { await gate.promise; insertCategory(db(), 'tardía') })()
    })
    const original = outbox(db())[0]!
    gate.resolve(); await late
    expect(recoverOrphans(db())).toBe(1)
    const saved = outbox(db())
    expect(saved).toHaveLength(2)
    expect(saved[0]).toEqual(original)
    expect(saved[1]!.id).not.toBe(original.id)
    expectAllowed(saved[1]!.payload, 'catalog.createCategory')
    expect(saved[1]!.payload.rows.map(r => r.r.id)).toEqual(['tardía'])
    expect(count(db(), 'sync_capture')).toBe(0)
  })

  it('finalizar dos veces es idempotente y no duplica el sobre empaquetado', async () => {
    await op('catalog.createCategory', () => insertCategory(db(), 'idempotente'))
    const saved = outbox(db())
    finalizeOp(db(), saved[0]!.id, meta())
    expect(outbox(db())).toEqual(saved)
  })

  it('fallo al empaquetar conserva sobre y fotos para recuperar sin perder tipo ni autor', async () => {
    sql().exec("CREATE TEMP TRIGGER fallar_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'disco temporalmente lleno'); END")
    await op('catalog.createCategory', () => insertCategory(db(), 'reintentar-empaque'))
    expect(outbox(db())).toEqual([])
    expect(count(db(), 'sync_envelope')).toBe(1)
    expect(count(db(), 'sync_capture')).toBe(1)
    sql().exec('DROP TRIGGER fallar_outbox')
    expect(recoverOrphans(db())).toBe(1)
    expectAllowed(last(), 'catalog.createCategory')
    expect(last().rows.map(r => r.r.id)).toEqual(['reintentar-empaque'])
    expect(count(db(), 'sync_envelope')).toBe(0)
    expect(count(db(), 'sync_capture')).toBe(0)
  })

  it('autor conocido al terminar el ingreso queda en el payload aunque el sobre naciera anónimo', async () => {
    await runOp(db(), { opType: 'auth.login', authorId: null, terminalId: 'terminal' }, () => {
      sql().prepare(`INSERT INTO audit_log (id, created_at, updated_at, action, entity, occurred_at)
        VALUES ('ingreso', ?, ?, 'auth.login', 'profiles', ?)`).run(AT, AT, AT)
    }, () => 'cashier')
    expect(last()).toMatchObject({ op_type: 'auth.login', author_id: 'cashier', terminal_id: 'terminal' })
  })

  it('sin nube no instala triggers ni crea sobres, capturas o outbox durante runOp', async () => {
    setCaptureEnabled(db(), false, AT)
    expect(sql().prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'sync_cap_*'").all()).toEqual([])
    await op('catalog.createCategory', () => {
      expect(count(db(), 'sync_envelope')).toBe(0)
      insertCategory(db(), 'sin-nube')
    })
    for (const t of ['sync_envelope', 'sync_capture', 'outbox']) expect(count(db(), t)).toBe(0)
    expect(count(db(), 'categories')).toBe(1)
  })

  it('base recién migrada permanece sin captura al cargar su estado por primera vez', async () => {
    const local = await syncDb(false)
    try {
      loadCaptureState(local.db)
      expect(isCaptureEnabled(local.db)).toBe(false)
      expect(local.db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'sync_cap_*'").all()).toEqual([])
      await runOp(local.db, meta(), () => insertCategory(local.db, 'local'))
      expect(outbox(local.db)).toEqual([])
    } finally { local.close() }
  })

  it('withoutCapture atraviesa awaits y después restaura la captura de la operación', async () => {
    await op('catalog.createCategory', async () => {
      await withoutCapture(async () => { insertCategory(db(), 'semilla-1'); await Promise.resolve(); insertCategory(db(), 'semilla-2') })
      insertCategory(db(), 'negocio')
    })
    expect(count(db(), 'categories')).toBe(3)
    expect(last().rows.map(r => r.r.id)).toEqual(['negocio'])
  })

  it.each(['impresora_tickets', 'secreto.token', 'secreto.certificado', 'secreto.'])('nunca captura altas ni actualizaciones de %s', async key => {
    await op('security.update', () => {
      setSetting(db(), key, { privado: 1 }, null, AT)
      setSetting(db(), key, { privado: 2 }, null, AT)
      setSetting(db(), 'negocio.visible', { publico: true }, null, AT)
    })
    expect(last().rows.map(r => r.r.key)).toEqual(['negocio.visible'])
    expect(count(db(), 'settings')).toBe(2)
    expect(count(db(), 'sync_capture')).toBe(0)
  })

  it('habilitar dos veces no duplica triggers; cada tabla sincronizable tiene insert y update', () => {
    setCaptureEnabled(db(), true, AT)
    const names = (sql().prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'sync_cap_*'").all() as { name: string }[]).map(r => r.name).sort()
    expect(names).toEqual(SYNC_TABLES.flatMap(t => [`sync_cap_${t.name}_insert`, `sync_cap_${t.name}_update`]).sort())
    expect(names).not.toContain('sync_cap_stock_balances_insert')
  })

  it('orden de carga inicial incluye cada tabla una vez y coloca sus padres antes', () => {
    const names = SYNC_TABLES_IN_ORDER.map(t => t.name)
    expect([...names].sort()).toEqual(SYNC_TABLES.map(t => t.name).sort())
    for (const table of SYNC_TABLES_IN_ORDER) {
      for (const parent of table.dependsOn.filter(p => names.includes(p))) {
        expect(names.indexOf(parent), `${parent} debe preceder a ${table.name}`).toBeLessThan(names.indexOf(table.name))
      }
    }
  })
})
