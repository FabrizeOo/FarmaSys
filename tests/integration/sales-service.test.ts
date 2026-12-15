import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  seriesReview, confirmSeries, currentCashSession, openCashSession, previewCart, registerSale, voidSale, getSale, listSales,
  searchCustomers, saveCustomer, holdSale, listHeld, deleteHeld, issuerInfo, assertCanView
} from '../../src/main/domains/sales/service'
import { averageCostMicro, lotBalance } from '../../src/main/domains/inventory/ledger'
import { requestApproval } from '../../src/main/domains/auth/approvals'
import { setSetting } from '../../src/main/services/settings'
import {
  controlledApprovalPayload, discountApprovalPayload, saleVoidApprovalPayload, saleInputSchema,
  customerInputSchema, type CustomerInput, type PrescriptionInput, type SaleInput, type SaleLineInput
} from '../../src/shared/sales'
import { PIN } from './helpers/auth-db'
import {
  approve, AT, createProduct, expectStockMatchesLedger, lot, move, NOW, salesDb,
  salesSnapshot, session, TODAY, addBranch
} from './helpers/catalog-db'

// Sin mocks del servicio, impuestos, ledger, migraciones ni aprobación/PIN.
// Los importes esperados son constantes independientes de computeSale/previewCart.
describe('POS: integración independiente y adversarial', () => {
  let f: Awaited<ReturnType<typeof salesDb>>
  let productId: string
  let unitId: string
  let originalLot: string
  const when = NOW + 60_000 // posterior a las entradas del helper move
  const db = () => f.db
  const sql = () => db().$client
  const line = (patch: Partial<SaleLineInput> = {}): SaleLineInput => ({ productId, unitId, qtyUnits: 1, lineDiscountCents: 0, ...patch })
  const input = (patch: Partial<SaleInput> = {}): SaleInput => saleInputSchema.parse({
    opId: randomUUID(), docType: 'nota_venta', customerId: null, customer: null, lines: [line()],
    globalDiscountCents: 0, payments: [{ method: 'efectivo', amountCents: 118, receivedCents: null, reference: null }],
    prescription: null, discountApprovalId: null, controlledApprovalId: null, ...patch
  })
  const cash = () => openCashSession(db(), session(), 10_000, NOW)
  const register = (i = input(), now = when) => registerSale(db(), session(), i, now)
  const detail = (id: string) => getSale(db(), 'branch', id)
  const customer = (patch: Partial<CustomerInput> = {}): CustomerInput => customerInputSchema.parse({
    docType: 'DNI', docNumber: '12345678', name: 'María Pérez', address: 'Av. Prueba 123', phone: null, email: null, ...patch
  })
  const rx = (patch: Partial<PrescriptionInput> = {}): PrescriptionInput => ({
    doctorName: 'Ana Médica', doctorCmp: '12345', patientName: 'Juan Paciente', patientDocNumber: '12345678',
    prescriptionDate: TODAY, specialPrescriptionNumber: null, notes: null, ...patch
  })
  function rejectsWithoutWriting(fn: () => unknown, code = 'REGLA_NEGOCIO') {
    const before = salesSnapshot(db())
    expect(fn).toThrowError(expect.objectContaining({ code }))
    expect(salesSnapshot(db())).toEqual(before)
    expectStockMatchesLedger(db())
  }
  async function authorizeVoid(saleId: string, reason = 'Error de digitación') {
    return approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), session(), when)
  }
  function extraProduct(price: number, taxAffectation: 'gravado' | 'exonerado' | 'inafecto') {
    const id = createProduct(db(), { taxAffectation, units: [{ name: 'tableta', factor: 1, priceCents: price, isDefault: true }] })
    const unit = sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(id) as { id: string }
    move(db(), id, lot(db(), id), 100, 500_000)
    return line({ productId: id, unitId: unit.id })
  }


  it('restauración bloquea comprobantes y NC hasta confirmar todas las series sin retroceder', async () => {
    cash()
    const id = register(input({ docType: 'boleta' }))
    const approvalId = await authorizeVoid(id)
    sql().prepare("INSERT INTO local_meta VALUES ('series.verificar', '1', ?)").run(AT)
    expect(() => register(input({ docType: 'boleta' }))).toThrow(/administrador/)
    expect(() => voidSale(db(), session(), { saleId: id, reason: 'Error de digitación', approvalId }, when + 1)).toThrow(/administrador/)
    register(input()) // nota interna permitida
    const review = seriesReview(db())
    expect(review.required).toBe(true)
    expect(review.series.find(s => s.docType === 'boleta')?.lastNumber).toBe(1)
    expect(() => confirmSeries(db(), session(), [])).toThrow()
    expect(() => confirmSeries(db(), session(), review.series.map(s => ({ id: s.id, nextNumber: 1 })))).toThrow()
    expect(seriesReview(db()).required).toBe(true)
    confirmSeries(db(), session(), review.series.map(s => ({ id: s.id, nextNumber: Math.max(20, s.lastNumber + 1) })))
    expect(seriesReview(db()).required).toBe(false)
    expect(detail(register(input({ docType: 'boleta' }))).number).toBe(20)
    expect(sql().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'series.confirmar'").get()).toEqual({ n: 1 })
  })

  it.each([
    ['simulado', 'simulado', 'beta', 'sunat_produccion'],
    ['sunat_beta', 'sunat', 'beta', 'sunat_produccion'],
    ['sunat_produccion', 'sunat', 'produccion', 'simulado']
  ])('NC hereda proveedor y ambiente original %s pese a cambio de modo', async (mode, provider, environment, changed) => {
    cash()
    setSetting(db(), 'sunat_modo', mode)
    const id = register(input({ docType: 'boleta' }))
    setSetting(db(), 'sunat_modo', changed)
    voidSale(db(), session(), { saleId: id, reason: 'Error de digitación', approvalId: await authorizeVoid(id) }, when + 1)
    expect(sql().prepare("SELECT e.provider, e.environment FROM einvoice_documents e JOIN sales s ON s.id=e.sale_id WHERE s.ref_sale_id=?").get(id)).toEqual({ provider, environment })
  })

  beforeEach(async () => {
    f = await salesDb()
    productId = createProduct(db(), { units: [
      { name: 'tableta', factor: 1, priceCents: 118, isDefault: true },
      { name: 'caja', factor: 10, priceCents: 1000, isDefault: false }
    ] })
    unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ? AND factor = 1').get(productId) as { id: string }).id
    originalLot = lot(db(), productId, 'ORIGINAL', '2027-12-31')
    move(db(), productId, originalLot, 100, 500_000)
  })
  afterEach(() => { if (f) { expectStockMatchesLedger(db()); f.close() } })

  it('sin caja no vende ni escribe; apertura y segunda apertura rechazada', () => {
    expect(currentCashSession(db(), session())).toBeNull()
    rejectsWithoutWriting(() => register())
    const opened = cash()
    expect(opened).toMatchObject({ openingCents: 10_000, openedAt: AT, userName: 'Nombre owner' })
    expect(currentCashSession(db(), session())).toEqual(opened)
    rejectsWithoutWriting(() => cash())
  })

  it('caja de otro usuario o terminal no habilita vender; terminal nula se rechaza', () => {
    cash()
    expect(currentCashSession(db(), session('cashier'))).toBeNull()
    expect(currentCashSession(db(), session('owner', { terminalId: null }))).toBeNull()
    rejectsWithoutWriting(() => registerSale(db(), session('cashier'), input(), when))
    rejectsWithoutWriting(() => openCashSession(db(), session('owner', { terminalId: null }), 0, NOW))
    rejectsWithoutWriting(() => registerSale(db(), session('owner', { terminalId: null }), input(), when))
  })

  it('preview vacío devuelve ceros y no escribe', () => {
    const before = salesSnapshot(db())
    expect(previewCart(db(), session(), { docType: 'boleta', lines: [], globalDiscountCents: 0 }, TODAY))
      .toMatchObject({ lines: [], totalCents: 0, igvCents: 0, needsPrescription: false, needsDiscountApproval: false })
    expect(salesSnapshot(db())).toEqual(before)
  })

  it('ignora precio/total manipulados del cliente y relee product_units al cobrar', () => {
    cash()
    const i = input()
    Object.assign(i.lines[0]!, { unitPriceCents: 1, totalCents: 1 })
    Object.assign(i, { totalCents: 1 })
    expect(previewCart(db(), session(), i, TODAY)).toMatchObject({ totalCents: 118, lines: [{ unitPriceCents: 118 }] })
    sql().prepare('UPDATE product_units SET price_cents = 236 WHERE id = ?').run(unitId)
    rejectsWithoutWriting(() => register(i), 'VALIDACION')
    i.payments[0]!.amountCents = 236
    expect(detail(register(i))).toMatchObject({ totalCents: 236, igvCents: 36, lines: [{ unitPriceCents: 236 }] })
  })

  it('IGV por afectación y descuento global proporcional: base + IGV = total por línea y cabecera', async () => {
    cash()
    const lines = [line({ qtyUnits: 10, lineDiscountCents: 118 }), extraProduct(590, 'exonerado'), extraProduct(354, 'inafecto')]
    // Netos 1062:590:354 = 9:5:3; descuento 170 => 90,50,30.
    const i = input({ lines, globalDiscountCents: 170, payments: [{ method: 'efectivo', amountCents: 1836, receivedCents: null, reference: null }] })
    i.discountApprovalId = await approve(db(), 'venta.descuento', discountApprovalPayload(i), session(), when)
    const p = previewCart(db(), session(), i, TODAY)
    expect(p).toMatchObject({ grossCents: 2124, discountCents: 288, totalCents: 1836,
      opGravadasCents: 824, opExoneradasCents: 540, opInafectasCents: 324, igvCents: 148 })
    expect(p.lines.map(l => l.totalCents)).toEqual([972, 540, 324])
    const s = detail(register(i))
    expect(s.lines.map(l => [l.discountCents, l.baseCents, l.igvCents, l.totalCents, l.sunatAffectationCode]))
      .toEqual([[208, 824, 148, 972, '10'], [50, 540, 0, 540, '20'], [30, 324, 0, 324, '30']])
    for (const l of s.lines) expect(l.baseCents + l.igvCents).toBe(l.totalCents)
    expect(s.opGravadasCents + s.opExoneradasCents + s.opInafectasCents + s.igvCents).toBe(s.totalCents)
  })

  it('prorratea residuo de céntimo sin perder dinero y usa tasa configurable', () => {
    cash()
    setSetting(db(), 'igv_rate_bp', 1000, null, AT)
    const i = input({ lines: [line(), line(), line()], globalDiscountCents: 1,
      payments: [{ method: 'efectivo', amountCents: 353, receivedCents: null, reference: null }] })
    const s = detail(register(i))
    expect(s.lines.map(l => l.discountCents)).toEqual([1, 0, 0])
    // Bases redondeadas POR LÍNEA: 117/1,1 => 106; 118/1,1 => 107 dos veces.
    expect(s).toMatchObject({ totalCents: 353, igvCents: 33, opGravadasCents: 320, igvRateBp: 1000 })
  })

  it('unidad caja aplica su precio y factor reales al stock', () => {
    cash()
    const box = sql().prepare('SELECT id FROM product_units WHERE product_id = ? AND factor = 10').get(productId) as { id: string }
    const i = input({ lines: [line({ unitId: box.id, qtyUnits: 2 })], payments: [{ method: 'tarjeta', amountCents: 2000, receivedCents: null, reference: 'OP-1' }] })
    expect(detail(register(i))).toMatchObject({ totalCents: 2000, lines: [{ qtyUnits: 2, unitPriceCents: 1000, lots: [{ qtyBase: 20 }] }] })
    expect(lotBalance(db(), 'branch', originalLot)).toBe(80)
  })

  it('FEFO: dos líneas del mismo producto reservan sucesivamente, omiten vencido y venden hoy en Lima', () => {
    cash()
    const expired = lot(db(), productId, 'VENCIDO', '2026-11-12')
    const today = lot(db(), productId, 'HOY', TODAY)
    const soon = lot(db(), productId, 'PRONTO', '2026-11-14')
    move(db(), productId, expired, 20, 500_000)
    move(db(), productId, soon, 3, 500_000) // inserción contraria al orden FEFO
    move(db(), productId, today, 2, 500_000)
    const i = input({ lines: [line({ qtyUnits: 3 }), line({ qtyUnits: 4 })], payments: [{ method: 'efectivo', amountCents: 826, receivedCents: null, reference: null }] })
    const plan = [[{ lotCode: 'HOY', expiryDate: TODAY, qtyBase: 2 }, { lotCode: 'PRONTO', expiryDate: '2026-11-14', qtyBase: 1 }],
      [{ lotCode: 'PRONTO', expiryDate: '2026-11-14', qtyBase: 2 }, { lotCode: 'ORIGINAL', expiryDate: '2027-12-31', qtyBase: 2 }]]
    expect(previewCart(db(), session(), i, TODAY).lines.map(l => l.lots)).toEqual(plan)
    // 14/11 UTC todavía es 13/11 en Lima.
    expect(detail(register(i, Date.parse('2026-11-14T04:59:59.000Z'))).lines.map(l => l.lots)).toEqual(plan)
    expect(lotBalance(db(), 'branch', expired)).toBe(20)
    expect(lotBalance(db(), 'branch', today)).toBe(0)
    expect(lotBalance(db(), 'branch', soon)).toBe(0)
    expect(lotBalance(db(), 'branch', originalLot)).toBe(98)
  })

  it('stock insuficiente en segunda línea revierte TODO, incluido cliente, PIN y correlativo', async () => {
    cash()
    const i = input({ docType: 'boleta', customer: customer(), lines: [line({ qtyUnits: 60 }), line({ qtyUnits: 60 })],
      globalDiscountCents: 1416, payments: [{ method: 'efectivo', amountCents: 12744, receivedCents: null, reference: null }] })
    i.discountApprovalId = await approve(db(), 'venta.descuento', discountApprovalPayload(i), session(), when)
    expect(previewCart(db(), session(), i, TODAY).lines[1]).toMatchObject({ lots: null, availableBase: 40 })
    rejectsWithoutWriting(() => register(i))
    expect(sql().prepare('SELECT consumed_at FROM approvals WHERE id = ?').get(i.discountApprovalId)).toEqual({ consumed_at: null })
    expect(detail(register(input({ docType: 'boleta' })))).toMatchObject({ number: 1 })
  })

  it('stock exclusivamente vencido no permite vender', () => {
    cash()
    sql().prepare('UPDATE lots SET expiry_date = ? WHERE id = ?').run('2026-11-12', originalLot)
    rejectsWithoutWriting(() => register())
  })

  it.each(['producto', 'unidad', 'precio cero'] as const)('rechaza %s no vendible sin efectos', (kind) => {
    cash()
    if (kind === 'producto') sql().prepare('UPDATE products SET active = 0 WHERE id = ?').run(productId)
    if (kind === 'unidad') sql().prepare('UPDATE product_units SET active = 0 WHERE id = ?').run(unitId)
    if (kind === 'precio cero') sql().prepare('UPDATE product_units SET price_cents = 0 WHERE id = ?').run(unitId)
    rejectsWithoutWriting(() => register())
  })

  it('unidad de otro producto se rechaza sin escrituras', () => {
    cash()
    const other = extraProduct(118, 'gravado')
    rejectsWithoutWriting(() => register(input({ lines: [line({ unitId: other.unitId })] })), 'NO_ENCONTRADO')
  })

  it('descuento exactamente en el límite no pide PIN; un céntimo más exige aprobación', () => {
    cash()
    const i = input({ lines: [line({ qtyUnits: 10 })], globalDiscountCents: 59,
      payments: [{ method: 'efectivo', amountCents: 1121, receivedCents: null, reference: null }] })
    expect(previewCart(db(), session(), i, TODAY)).toMatchObject({ discountBp: 500, needsDiscountApproval: false })
    register(i)
    const over = input({ ...i, opId: randomUUID(), globalDiscountCents: 60,
      payments: [{ method: 'efectivo', amountCents: 1120, receivedCents: null, reference: null }] })
    expect(previewCart(db(), session(), over, TODAY).needsDiscountApproval).toBe(true)
    rejectsWithoutWriting(() => register(over))
  })

  it('descuento usa maxDiscountBp de la sesión; PIN sellado rechaza cambios y reutilización', async () => {
    cash()
    const requester = session('owner', { maxDiscountBp: 0 })
    const i = input({ globalDiscountCents: 1, payments: [{ method: 'efectivo', amountCents: 117, receivedCents: null, reference: null }] })
    expect(previewCart(db(), requester, i, TODAY).needsDiscountApproval).toBe(true)
    rejectsWithoutWriting(() => registerSale(db(), requester, i, when))
    i.discountApprovalId = await approve(db(), 'venta.descuento', discountApprovalPayload(i), requester, when)
    const altered = input({ ...i, globalDiscountCents: 2, payments: [{ method: 'efectivo', amountCents: 116, receivedCents: null, reference: null }] })
    rejectsWithoutWriting(() => registerSale(db(), requester, altered, when))
    const id = registerSale(db(), requester, i, when)
    expect(sql().prepare('SELECT consumed_ref FROM approvals WHERE id = ?').get(i.discountApprovalId)).toEqual({ consumed_ref: `sale_discount:${i.opId}` })
    expect(detail(id).totalCents).toBe(117)
    rejectsWithoutWriting(() => registerSale(db(), requester, { ...i, opId: randomUUID() }, when))
  })

  it('receta obligatoria; fecha futura rechazada; receta válida se persiste', () => {
    cash()
    sql().prepare("UPDATE products SET sale_condition = 'receta' WHERE id = ?").run(productId)
    expect(previewCart(db(), session(), input(), TODAY).needsPrescription).toBe(true)
    rejectsWithoutWriting(() => register())
    rejectsWithoutWriting(() => register(input({ prescription: rx({ prescriptionDate: '2026-11-14' }) })), 'VALIDACION')
    const id = register(input({ prescription: rx() }))
    expect(sql().prepare('SELECT doctor_cmp, patient_name, prescription_date FROM prescriptions WHERE sale_id = ?').get(id))
      .toEqual({ doctor_cmp: '12345', patient_name: 'Juan Paciente', prescription_date: TODAY })
    expect(sql().prepare('SELECT COUNT(*) n FROM controlled_records').get()).toEqual({ n: 0 })
  })

  it('controlado requiere receta especial, PIN y CQFP real; registra por cada lote', async () => {
    cash()
    sql().prepare("UPDATE products SET sale_condition = 'controlado' WHERE id = ?").run(productId)
    const i = input({ lines: [line({ qtyUnits: 2 })], prescription: rx(), payments: [{ method: 'efectivo', amountCents: 236, receivedCents: null, reference: null }] })
    rejectsWithoutWriting(() => register(i))
    i.prescription!.specialPrescriptionNumber = 'ESPECIAL-42'
    rejectsWithoutWriting(() => register(i))
    await expect(approve(db(), 'venta.controlado', controlledApprovalPayload(i, [productId]), session(), when))
      .rejects.toMatchObject({ code: 'SIN_PERMISO' })
    sql().prepare("UPDATE profiles SET cqfp = '12345' WHERE id = 'supervisor'").run()
    sql().prepare("INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES ('qf-controlados', 'role-supervisor', 'ventas.controlados_aprobar', ?, ?)").run(AT, AT)
    const near = lot(db(), productId, 'CONTROLADO-HOY', TODAY)
    move(db(), productId, near, 1, 500_000)
    const approval = await requestApproval(db(), session(), { action: 'venta.controlado', payload: controlledApprovalPayload(i, [productId]), approverId: 'supervisor', pin: PIN }, when)
    i.controlledApprovalId = approval.approvalId
    const altered = structuredClone(i)
    altered.prescription!.specialPrescriptionNumber = 'OTRA-43'
    rejectsWithoutWriting(() => register(altered))
    const changedQuantity = structuredClone(i)
    changedQuantity.lines[0]!.qtyUnits = 3
    changedQuantity.payments[0]!.amountCents = 354
    rejectsWithoutWriting(() => register(changedQuantity))
    const id = register(i)
    expect(sql().prepare('SELECT lot_id, qty_base, approved_by, approval_id FROM controlled_records WHERE sale_id = ? ORDER BY lot_id').all(id))
      .toEqual([near, originalLot].sort().map(lot_id => ({ lot_id, qty_base: 1, approved_by: 'supervisor', approval_id: approval.approvalId })))
    expect(sql().prepare(`SELECT COUNT(*) n FROM controlled_records c JOIN prescriptions p ON p.id = c.prescription_id
      JOIN sale_item_lots l ON l.sale_item_id = c.sale_item_id AND l.lot_id = c.lot_id WHERE c.sale_id = ? AND p.sale_id = c.sale_id`).get(id)).toEqual({ n: 2 })
    rejectsWithoutWriting(() => register({ ...i, opId: randomUUID() }))
  })

  it.each(['boleta', 'factura', 'nota_venta'] as const)('%s: correlativo continuo tras fallo y cola solo electrónica', (docType) => {
    cash()
    const i = input({ docType, customer: docType === 'factura' ? customer({ docType: 'RUC', docNumber: '20100070970' }) : null })
    const first = detail(register(i))
    // El fallo ocurre DESPUÉS de pedir correlativo y de insertar la cabecera.
    rejectsWithoutWriting(() => register(input({ ...i, opId: randomUUID(), lines: [line({ qtyUnits: 101 })],
      payments: [{ method: 'efectivo', amountCents: 11918, receivedCents: null, reference: null }] })))
    const second = detail(register({ ...i, opId: randomUUID() }))
    expect([first.number, second.number]).toEqual([1, 2])
    expect(first.series).toBe(docType === 'boleta' ? 'B001' : docType === 'factura' ? 'F001' : 'NV01')
    expect(first.einvoiceStatus).toBe(docType === 'nota_venta' ? null : 'pendiente')
    const docs = sql().prepare('SELECT status, attempts, content_hash, doc_key FROM einvoice_documents').all() as { status: string; attempts: number; content_hash: string; doc_key: string }[]
    expect(docs).toHaveLength(docType === 'nota_venta' ? 0 : 2)
    for (const doc of docs) { expect(doc.status).toBe('pendiente'); expect(doc.attempts).toBe(0); expect(doc.content_hash).toMatch(/^[a-f0-9]{64}$/) }
    expect(new Set(docs.map(d => d.doc_key)).size).toBe(docs.length)
  })

  it('boleta: umbral exacto S/700 sin cliente; mayor sin documento se rechaza y DNI/CE se aceptan', () => {
    cash()
    sql().prepare('UPDATE product_units SET price_cents = 70000 WHERE id = ?').run(unitId)
    const i = input({ docType: 'boleta', payments: [{ method: 'tarjeta', amountCents: 70000, receivedCents: null, reference: null }] })
    expect(previewCart(db(), session(), i, TODAY).requiresCustomerId).toBe(false)
    register(i)
    sql().prepare('UPDATE product_units SET price_cents = 70001 WHERE id = ?').run(unitId)
    const high = input({ docType: 'boleta', payments: [{ method: 'tarjeta', amountCents: 70001, receivedCents: null, reference: null }] })
    expect(previewCart(db(), session(), high, TODAY).requiresCustomerId).toBe(true)
    rejectsWithoutWriting(() => register(high))
    rejectsWithoutWriting(() => register({ ...high, customer: customer({ docType: 'SIN_DOC', docNumber: null }) }))
    for (const c of [customer(), customer({ docType: 'CE', docNumber: '123456789' })]) {
      expect(detail(register({ ...high, opId: randomUUID(), customer: c })).customerDocType).toBe(c.docType)
    }
  })

  it('factura exige RUC y dirección; esquema compartido rechaza dígito RUC inválido', () => {
    cash()
    rejectsWithoutWriting(() => register(input({ docType: 'factura' })))
    rejectsWithoutWriting(() => register(input({ docType: 'factura', customer: customer() })))
    rejectsWithoutWriting(() => register(input({ docType: 'factura', customer: customer({ docType: 'RUC', docNumber: '20100070970', address: null }) })))
    expect(customerInputSchema.safeParse({ ...customer(), docType: 'RUC', docNumber: '20100070971' }).success).toBe(false)
    const c = saveCustomer(db(), session(), customer({ docType: 'RUC', docNumber: '20100070970' }), AT)!
    expect(detail(register(input({ docType: 'factura', customerId: c.id })))).toMatchObject({ customerDocNumber: '20100070970', customerAddress: 'Av. Prueba 123' })
  })

  // Justificado (REVISIONES_CODEX.md fase 6): SUNAT pide el documento de identidad del comprador en boletas > S/ 700;
  // el pasaporte lo es para extranjeros. Se acepta y queda en PENDIENTES_NORMATIVOS.md para que lo valide el contador.
  it('boleta mayor de S/700 acepta pasaporte como documento de identidad', () => {
    cash()
    sql().prepare('UPDATE product_units SET price_cents = 70001 WHERE id = ?').run(unitId)
    const i = input({ docType: 'boleta', customer: customer({ docType: 'PASAPORTE', docNumber: 'AB1234567' }),
      payments: [{ method: 'tarjeta', amountCents: 70001, receivedCents: null, reference: null }] })
    expect(detail(register(i))).toMatchObject({ customerDocType: 'PASAPORTE' })
  })

  it.each(['doctorName', 'patientDocNumber', 'prescriptionDate'] as const)('controlado: el PIN debe sellar también %s de la receta', async (field) => {
    cash()
    sql().prepare("UPDATE products SET sale_condition = 'controlado' WHERE id = ?").run(productId)
    sql().prepare("UPDATE profiles SET cqfp = '12345' WHERE id = 'supervisor'").run()
    sql().prepare("INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES ('qf-controlados', 'role-supervisor', 'ventas.controlados_aprobar', ?, ?)").run(AT, AT)
    const i = input({ prescription: rx({ specialPrescriptionNumber: 'RX-SELLADA' }) })
    const approval = await requestApproval(db(), session(), { action: 'venta.controlado', payload: controlledApprovalPayload(i, [productId]), approverId: 'supervisor', pin: PIN }, when)
    i.controlledApprovalId = approval.approvalId
    const modified = structuredClone(i)
    modified.prescription![field] = field === 'doctorName' ? 'Otro Médico' : field === 'patientDocNumber' ? '87654321' : '2026-11-12'
    rejectsWithoutWriting(() => register(modified))
  })

  it.each([
    ['suma menor', 'efectivo', 117, null], ['suma mayor', 'efectivo', 119, null],
    ['efectivo insuficiente', 'efectivo', 118, 117], ['vuelto Yape', 'yape', 118, 200]
  ] as const)('pago inválido: %s revierte toda escritura', (_, method, amountCents, receivedCents) => {
    cash()
    rejectsWithoutWriting(() => register(input({ payments: [{ method, amountCents, receivedCents, reference: null }] })), 'VALIDACION')
  })

  it('pago mixto: vuelto exclusivamente efectivo y snapshot de medios/referencias', () => {
    cash()
    const i = input({ payments: [
      { method: 'efectivo', amountCents: 18, receivedCents: 100, reference: null },
      { method: 'yape', amountCents: 25, receivedCents: null, reference: 'Y-42' },
      { method: 'plin', amountCents: 25, receivedCents: null, reference: 'P-42' },
      { method: 'tarjeta', amountCents: 25, receivedCents: 25, reference: 'T-42' },
      { method: 'transferencia', amountCents: 25, receivedCents: null, reference: 'B-42' }
    ] })
    const s = detail(register(i))
    expect(s).toMatchObject({ totalCents: 118, paidCents: 200, changeCents: 82 })
    expect(s.payments).toEqual(i.payments.map(({ method, amountCents, reference }) => ({ method, amountCents, reference })))
    expect(sql().prepare('SELECT received_cents FROM sale_payments WHERE method != ?').all('efectivo')).toEqual(Array(4).fill({ received_cents: null }))
  })

  it('mismo opId devuelve misma venta sin ninguna escritura, stock ni correlativo extra', async () => {
    cash()
    const i = input({ docType: 'boleta', globalDiscountCents: 18, payments: [{ method: 'efectivo', amountCents: 100, receivedCents: null, reference: null }] })
    i.discountApprovalId = await approve(db(), 'venta.descuento', discountApprovalPayload(i), session(), when)
    const id = register(i)
    const before = salesSnapshot(db())
    expect(register(i, when + 1)).toBe(id)
    expect(salesSnapshot(db())).toEqual(before)
    expect(lotBalance(db(), 'branch', originalLot)).toBe(99)
    expect(detail(register(input({ docType: 'boleta' }))).number).toBe(2)
  })

  it('anulación exige aprobación sellada a venta y motivo; rechazos no consumen PIN', async () => {
    cash()
    const id = register()
    const other = register()
    const reason = 'Error de digitación'
    rejectsWithoutWriting(() => voidSale(db(), session(), { saleId: id, reason, approvalId: 'inexistente' }, when + 1))
    const approvalId = await authorizeVoid(id)
    rejectsWithoutWriting(() => voidSale(db(), session(), { saleId: id, reason: 'Otro motivo diferente', approvalId }, when + 1))
    rejectsWithoutWriting(() => voidSale(db(), session(), { saleId: other, reason, approvalId }, when + 1))
    voidSale(db(), session(), { saleId: id, reason, approvalId }, when + 1)
    expect(detail(id)).toMatchObject({ voided: true, voidReason: reason })
    rejectsWithoutWriting(() => voidSale(db(), session(), { saleId: id, reason, approvalId }, when + 2))
    rejectsWithoutWriting(() => voidSale(db(), session(), { saleId: other, reason, approvalId }, when + 2))
  })

  it.each(['boleta', 'factura', 'nota_venta'] as const)('anular %s repone lotes originales sin variar promedio y emite NC cuando corresponde', async (docType) => {
    cash()
    const near = lot(db(), productId, 'CERCANO', TODAY)
    move(db(), productId, near, 2, 1_000_000)
    const before = averageCostMicro(db(), 'branch', productId)
    const i = input({ docType, customer: docType === 'factura' ? customer({ docType: 'RUC', docNumber: '20100070970' }) : null,
      lines: [line({ qtyUnits: 3 })], payments: [{ method: 'efectivo', amountCents: 354, receivedCents: null, reference: null }] })
    const id = register(i)
    expect(lotBalance(db(), 'branch', near)).toBe(0)
    expect(lotBalance(db(), 'branch', originalLot)).toBe(99)
    voidSale(db(), session(), { saleId: id, reason: 'Error de digitación', approvalId: await authorizeVoid(id) }, when + 1)
    expect(lotBalance(db(), 'branch', near)).toBe(2)
    expect(lotBalance(db(), 'branch', originalLot)).toBe(100)
    expect(averageCostMicro(db(), 'branch', productId)).toBe(before)
    const notes = sql().prepare("SELECT id FROM sales WHERE doc_type = 'nota_credito'").all() as { id: string }[]
    expect(notes).toHaveLength(docType === 'nota_venta' ? 0 : 1)
    if (notes[0]) {
      expect(detail(notes[0].id)).toMatchObject({ docType: 'nota_credito', number: 1, series: docType === 'boleta' ? 'BC01' : 'FC01', totalCents: 354, einvoiceStatus: 'pendiente', refSaleLabel: detail(id).docLabel })
      expect(detail(notes[0].id).lines.map(l => [l.baseCents, l.igvCents, l.totalCents])).toEqual(detail(id).lines.map(l => [l.baseCents, l.igvCents, l.totalCents]))
      expect(sql().prepare('SELECT COUNT(*) n FROM einvoice_documents').get()).toEqual({ n: 2 })
    } else expect(sql().prepare('SELECT COUNT(*) n FROM einvoice_documents').get()).toEqual({ n: 0 })
    const outgoing = sql().prepare("SELECT mc.unit_cost_micro_provisional cost FROM inventory_movements m JOIN movement_costs mc ON mc.movement_id = m.id WHERE m.ref_id = ? AND m.type = 'venta' ORDER BY m.lot_id").all(id)
    const restored = sql().prepare("SELECT mc.unit_cost_micro_provisional cost FROM inventory_movements m JOIN movement_costs mc ON mc.movement_id = m.id WHERE m.ref_id = ? AND m.type = 'anulacion_venta' ORDER BY m.lot_id").all(id)
    expect(restored).toEqual(outgoing)
  })

  it('falta serie NC revierte reposición, anulación y consumo de aprobación', async () => {
    cash()
    const id = register(input({ docType: 'boleta' }))
    const approvalId = await authorizeVoid(id)
    sql().prepare("UPDATE document_series SET active = 0 WHERE doc_type = 'nota_credito_boleta'").run()
    rejectsWithoutWriting(() => voidSale(db(), session(), { saleId: id, reason: 'Error de digitación', approvalId }, when + 1))
  })

  it('notas de crédito usan correlativo propio continuo, sin consumir el de boletas', async () => {
    cash()
    for (let number = 1; number <= 2; number++) {
      const id = register(input({ docType: 'boleta' }), when + number * 2)
      expect(detail(id).number).toBe(number)
      voidSale(db(), session(), { saleId: id, reason: 'Error de digitación', approvalId: await authorizeVoid(id) }, when + number * 2 + 1)
    }
    expect(sql().prepare("SELECT series, number FROM sales WHERE doc_type = 'nota_credito' ORDER BY number").all())
      .toEqual([{ series: 'BC01', number: 1 }, { series: 'BC01', number: 2 }])
    expect(detail(register(input({ docType: 'boleta' }))).number).toBe(3)
  })

  it('la aprobación de descuento se revierte si fallan los pagos y puede usarse al corregirlos', async () => {
    cash()
    const i = input({ globalDiscountCents: 18 }) // sigue pagando 118 cuando el total correcto es 100
    i.discountApprovalId = await approve(db(), 'venta.descuento', discountApprovalPayload(i), session(), when)
    rejectsWithoutWriting(() => register(i), 'VALIDACION')
    i.payments[0]!.amountCents = 100
    expect(detail(register(i)).totalCents).toBe(100)
    expect(sql().prepare('SELECT consumed_at FROM approvals WHERE id = ?').get(i.discountApprovalId))
      .toEqual({ consumed_at: new Date(when).toISOString() })
  })

  it('sin serie de venta se rechaza sin consumir aprobación ni guardar cliente', async () => {
    cash()
    const i = input({ docType: 'factura', globalDiscountCents: 18,
      customer: customer({ docType: 'RUC', docNumber: '20100070970' }),
      payments: [{ method: 'efectivo', amountCents: 100, receivedCents: null, reference: null }] })
    i.discountApprovalId = await approve(db(), 'venta.descuento', discountApprovalPayload(i), session(), when)
    sql().prepare("UPDATE document_series SET active = 0 WHERE doc_type = 'factura'").run()
    rejectsWithoutWriting(() => register(i))
  })

  it('stock en otra sucursal no cubre faltante de la sucursal actual', () => {
    cash()
    addBranch(db())
    move(db(), productId, originalLot, 100, 500_000, { branchId: 'other' })
    const i = input({ lines: [line({ qtyUnits: 101 })], payments: [{ method: 'efectivo', amountCents: 11918, receivedCents: null, reference: null }] })
    expect(previewCart(db(), session(), i, TODAY).lines[0]).toMatchObject({ availableBase: 100, lots: null })
    rejectsWithoutWriting(() => register(i))
  })

  it('sale_item_costs = suma independiente de costo de movimiento × cantidad por lote', () => {
    cash()
    move(db(), productId, lot(db(), productId, 'COSTO-DISTINTO', TODAY), 2, 2_000_000)
    const id = register(input({ lines: [line({ qtyUnits: 3 }), line({ qtyUnits: 2 })], payments: [{ method: 'efectivo', amountCents: 590, receivedCents: null, reference: null }] }))
    const rows = sql().prepare(`SELECT c.cost_micro_provisional actual, SUM(mc.unit_cost_micro_provisional * l.qty_base) expected,
      SUM(l.qty_base) qty FROM sale_items i JOIN sale_item_costs c ON c.sale_item_id = i.id
      JOIN sale_item_lots l ON l.sale_item_id = i.id JOIN movement_costs mc ON mc.movement_id = l.movement_id
      WHERE i.sale_id = ? GROUP BY i.id ORDER BY i.line_no`).all(id) as { actual: number; expected: number; qty: number }[]
    expect(rows).toHaveLength(2)
    expect(rows.map(r => r.qty)).toEqual([3, 2])
    for (const r of rows) { expect(r.actual).toBeGreaterThan(0); expect(r.actual).toBe(r.expected) }
  })

  it('costo desconocido permanece null, distinto de costo cero', () => {
    cash()
    const p = createProduct(db())
    const u = (sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(p) as { id: string }).id
    move(db(), p, lot(db(), p), 5)
    const id = register(input({ lines: [line({ productId: p, unitId: u })], payments: [{ method: 'efectivo', amountCents: 100, receivedCents: null, reference: null }] }))
    expect(sql().prepare('SELECT c.cost_micro_provisional FROM sale_item_costs c JOIN sale_items i ON i.id = c.sale_item_id WHERE i.sale_id = ?').get(id)).toEqual({ cost_micro_provisional: null })
  })

  it('clientes: upsert por documento, búsqueda literal, borrado lógico y sin documento no persiste', () => {
    const c = saveCustomer(db(), session(), customer({ name: 'María 50%_Prueba' }), AT)!
    expect(saveCustomer(db(), session(), customer({ name: 'María 50%_Nueva' }), AT)!.id).toBe(c.id)
    saveCustomer(db(), session(), customer({ docNumber: '87654321', name: 'María otra' }), AT)
    expect(searchCustomers(db(), '50%_').map(c => c.id)).toEqual([c.id])
    expect(searchCustomers(db(), '12345678')[0]!.id).toBe(c.id)
    expect(searchCustomers(db(), "' OR 1=1 --")).toEqual([])
    expect(searchCustomers(db(), '  ')).toEqual([])
    sql().prepare('UPDATE customers SET deleted_at = ? WHERE id = ?').run(AT, c.id)
    expect(searchCustomers(db(), '12345678')).toEqual([])
    expect(saveCustomer(db(), session(), customer(), AT)!.id).toBe(c.id)
    const before = salesSnapshot(db())
    expect(saveCustomer(db(), session(), customer({ docType: 'SIN_DOC', docNumber: null }), AT)).toBeNull()
    expect(salesSnapshot(db())).toEqual(before)
  })

  it('getSale/listSales aíslan sucursal, día y usuario y conservan snapshot histórico', () => {
    cash()
    addBranch(db())
    const id = register(input({ customer: customer() }))
    sql().prepare('UPDATE products SET name = ? WHERE id = ?').run('Nombre cambiado', productId)
    sql().prepare('UPDATE product_units SET price_cents = 999 WHERE id = ?').run(unitId)
    saveCustomer(db(), session(), customer({ name: 'Nombre posterior' }), AT)
    expect(detail(id)).toMatchObject({ totalCents: 118, customerName: 'María Pérez', lines: [{ productName: 'Paracetamol prueba', unitPriceCents: 118 }] })
    expect(listSales(db(), 'branch', TODAY, 'owner').map(s => s.id)).toEqual([id])
    expect(listSales(db(), 'branch', TODAY, null)).toHaveLength(1)
    expect(listSales(db(), 'branch', TODAY, 'cashier')).toEqual([])
    expect(listSales(db(), 'branch', '2026-11-14', null)).toEqual([])
    expect(listSales(db(), 'other', TODAY, null)).toEqual([])
    expect(() => getSale(db(), 'other', id)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
  })

  it('issuerInfo combina configuración fiscal, sucursal y director técnico', () => {
    for (const [key, value] of Object.entries({ ruc: '20100070970', razon_social: 'Farmacia SAC', nombre_comercial: 'Salud', direccion_fiscal: 'Fiscal 10', director_tecnico: { nombre: 'Ana QF', cqfp: '12345' } })) setSetting(db(), key, value, null, AT)
    sql().prepare("UPDATE branches SET address = 'Sucursal 20', district = 'Lima', phone = '01424242', sanitary_authorization = 'AS-42' WHERE id = 'branch'").run()
    expect(issuerInfo(db(), 'branch')).toEqual({ ruc: '20100070970', businessName: 'Farmacia SAC', tradeName: 'Salud', address: 'Sucursal 20, Lima', phone: '01424242', sanitaryAuthorization: 'AS-42', technicalDirector: 'Ana QF (CQFP 12345)', logo: null })
  })

  it('espera: máximo 10 por usuario/terminal; otro usuario/terminal no lista ni borra', () => {
    const held = { label: 'Compra María', payload: { docType: 'nota_venta' as const, customerId: null, lines: [line()], globalDiscountCents: 0 } }
    for (let i = 0; i < 10; i++) holdSale(db(), session(), { ...held, label: `Compra ${i}` }, NOW + i)
    const own = listHeld(db(), session())
    expect(own).toHaveLength(10)
    expect(own[0]).toMatchObject({ label: 'Compra 0', payload: held.payload, createdAt: AT })
    rejectsWithoutWriting(() => holdSale(db(), session(), held, NOW))
    for (const other of [session('cashier'), session('owner', { terminalId: 'terminal-otra' })]) {
      expect(listHeld(db(), other)).toEqual([])
      expect(deleteHeld(db(), other, own[0]!.id)).toEqual([])
      expect(holdSale(db(), other, held, NOW)).toHaveLength(1)
    }
    expect(listHeld(db(), session())).toHaveLength(10)
    expect(deleteHeld(db(), session(), own[0]!.id)).toHaveLength(9)
    expect(holdSale(db(), session(), held, NOW)).toHaveLength(10)
  })
  describe('regresiones revisión adversarial fase 6', () => {
    it('rechaza dos líneas de pago en efectivo (el vuelto se calcula sobre una sola)', () => {
      cash()
      const total = detail(register()).totalCents
      const i = input({ opId: randomUUID(), payments: [
        { method: 'efectivo', amountCents: 1, receivedCents: 1, reference: null },
        { method: 'efectivo', amountCents: total - 1, receivedCents: total - 1, reference: null }
      ] })
      expect(() => register(i)).toThrow(/una sola línea/)
    })

    it('reutilizar el opId con otro contenido es un conflicto, no la venta anterior', () => {
      cash()
      const first = input()
      register(first)
      const changed = { ...first, lines: first.lines.map((l) => ({ ...l, qtyUnits: l.qtyUnits + 1 })) }
      expect(() => register(changed)).toThrowError(expect.objectContaining({ code: 'CONFLICTO' }))
    })

    it.each([
      ['cliente', (i: SaleInput): SaleInput => ({ ...i, customer: customer({ docType: 'DNI', docNumber: '45678912', name: 'Otro Cliente' }) })],
      ['efectivo recibido', (i: SaleInput): SaleInput => ({ ...i, payments: i.payments.map((p) => ({ ...p, receivedCents: (p.receivedCents ?? p.amountCents) + 3000 })) })],
      ['referencia de pago', (i: SaleInput): SaleInput => ({ ...i, payments: i.payments.map((p) => ({ ...p, method: 'yape' as const, receivedCents: null, reference: 'OP-2' })) })]
    ])('reutilizar el opId cambiando %s es un conflicto', (_name, change) => {
      cash()
      const first = input()
      register(first)
      expect(() => register(change(first))).toThrowError(expect.objectContaining({ code: 'CONFLICTO' }))
    })

    it('sin clientes.editar la venta no crea ni modifica el maestro de clientes', () => {
      cash()
      const noEdit = session('owner', { permissions: new Set([...session().permissions].filter((p) => p !== 'clientes.editar')) })
      const id = registerSale(db(), noEdit, input({ customer: customer({ docType: 'DNI', docNumber: '45678912', name: 'Nombre Nuevo' }) }), when)
      expect(sql().prepare("SELECT COUNT(*) AS n FROM customers WHERE doc_number = '45678912'").get()).toEqual({ n: 0 })
      expect(detail(id)).toMatchObject({ customerName: 'Nombre Nuevo', customerDocNumber: '45678912' })
    })

    it('un vendedor sin caja.ver_todas no puede ver ventas de otro usuario', () => {
      cash()
      const id = register()
      expect(() => assertCanView(db(), 'branch', id, { userId: 'otro-usuario', all: false })).toThrowError(expect.objectContaining({ code: 'SIN_PERMISO' }))
      expect(() => assertCanView(db(), 'branch', id, { userId: 'otro-usuario', all: true })).not.toThrow()
      expect(() => assertCanView(db(), 'branch', id, { userId: session().userId, all: false })).not.toThrow()
    })
  })
})
