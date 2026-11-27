import { randomUUID } from 'node:crypto'
import { openCashSession, registerSale, voidSale } from '../../../src/main/domains/sales/service'
import { requestApproval } from '../../../src/main/domains/auth/approvals'
import { registerAdjustment } from '../../../src/main/domains/inventory/service'
import { annulPurchase, registerPayment, registerPurchase, saveSupplier } from '../../../src/main/domains/purchases/service'
import { setSetting } from '../../../src/main/services/settings'
import type { Session } from '../../../src/main/session'
import type { ProductInput } from '../../../src/shared/catalog'
import { controlledApprovalPayload, saleInputSchema, saleVoidApprovalPayload, type SaleInput, type SaleLineInput } from '../../../src/shared/sales'
import { adjustmentApprovalAction, adjustmentApprovalPayload, type AdjustmentInput } from '../../../src/shared/inventory'
import { purchaseAnnulApprovalPayload, purchaseInputSchema, supplierInputSchema } from '../../../src/shared/purchases'
import { addBranch, approve, AT, createProduct, lot, move, NOW, salesDb, session } from './catalog-db'
import { PIN } from './auth-db'

export const OLD = '2026-01-01T17:00:00.000Z'
export const SALE_AT = '2026-11-13T17:01:00.000Z'
export const line = (p: { productId: string; unitId: string }, qtyUnits = 1): SaleLineInput => ({
  productId: p.productId, unitId: p.unitId, qtyUnits, lineDiscountCents: 0
})
export const prescription = {
  doctorName: 'María Médica', doctorCmp: '00123', patientName: 'Juan Paciente', patientDocNumber: '00123456',
  prescriptionDate: '2026-11-13', specialPrescriptionNumber: 'RX-001', notes: null
}

/** Solo prepara datos reales. Ningún resultado esperado se obtiene del módulo de reportes. */
export async function reportsDb() {
  const f = await salesDb()
  const db = f.db
  const sql = db.$client
  let sequence = 0
  openCashSession(db, session(), 0, Date.parse(OLD))
  function product(price = 1180, cost: number | null = 2_000_000, qty = 100, patch: Partial<ProductInput> = {}, at = OLD) {
    const productId = createProduct(db, {
      name: `Producto ${++sequence}`, baseUnitName: 'tableta', taxAffectation: 'gravado',
      units: [{ name: 'tableta', factor: 1, priceCents: price, isDefault: true }], ...patch
    })
    const unitId = (sql.prepare('SELECT id FROM product_units WHERE product_id = ? AND factor = 1').get(productId) as { id: string }).id
    const lotId = lot(db, productId, 'VIGENTE', '2027-12-31')
    if (qty) move(db, productId, lotId, qty, cost, { at })
    return { productId, unitId, lotId }
  }
  function input(lines: SaleLineInput[], total: number, patch: Partial<SaleInput> = {}) {
    return saleInputSchema.parse({ opId: randomUUID(), docType: 'nota_venta', customerId: null, customer: null,
      lines, globalDiscountCents: 0, payments: [{ method: 'efectivo', amountCents: total, receivedCents: null, reference: null }],
      prescription: null, discountApprovalId: null, controlledApprovalId: null, ...patch })
  }
  function sell(lines: SaleLineInput[], total: number, at = SALE_AT, patch: Partial<SaleInput> = {}, actor = session()) {
    return registerSale(db, actor, input(lines, total, patch), Date.parse(at))
  }
  async function cancel(saleId: string, at = '2026-11-13T18:00:00.000Z') {
    const now = Date.parse(at)
    const reason = 'Error de digitación'
    const approvalId = await approve(db, 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), session(), now)
    voidSale(db, session(), { saleId, reason, approvalId }, now)
  }
  function otherBranch() {
    addBranch(db)
    sql.prepare(`INSERT INTO terminals (id, branch_id, name, enrolled_at, created_at, updated_at)
      VALUES ('other-terminal', 'other', 'PC otra sucursal', ?, ?, ?)`).run(AT, AT, AT)
    for (const [docType, series] of [['boleta', 'B002'], ['factura', 'F002'], ['nota_venta', 'NV02'],
      ['nota_credito_boleta', 'BC02'], ['nota_credito_factura', 'FC02']]) {
      sql.prepare(`INSERT INTO document_series (id, branch_id, created_at, updated_at, terminal_id, doc_type, series)
        VALUES (?, 'other', ?, ?, 'other-terminal', ?, ?)`).run(`other:${docType}`, AT, AT, docType, series)
    }
    const actor = session('owner', { branchId: 'other', terminalId: 'other-terminal' })
    openCashSession(db, actor, 0, Date.parse(OLD))
    return actor
  }
  async function controlled(qty = 2) {
    const p = product(118, 200_000, 10, { saleCondition: 'controlado', name: 'Controlado de prueba' })
    sql.prepare("UPDATE profiles SET cqfp = '01234' WHERE id = 'supervisor'").run()
    sql.prepare(`INSERT OR IGNORE INTO role_permissions (id, role_id, permission, created_at, updated_at)
      VALUES ('report-qf', 'role-supervisor', 'ventas.controlados_aprobar', ?, ?)`).run(AT, AT)
    const near = lot(db, p.productId, 'CERCA', '2026-11-13')
    move(db, p.productId, near, 1, 200_000, { at: OLD })
    const i = input([line(p, qty)], 118 * qty, { docType: 'boleta', prescription })
    const now = Date.parse(SALE_AT)
    const approval = await requestApproval(db, session(), {
      action: 'venta.controlado', payload: controlledApprovalPayload(i, [p.productId]), approverId: 'supervisor', pin: PIN
    }, now)
    i.controlledApprovalId = approval.approvalId
    const saleId = registerSale(db, session(), i, now)
    return { ...p, saleId, near }
  }
  async function writeOff(productId: string, lotId: string, type: AdjustmentInput['type'], qtyBase = 2, at = '2026-11-13T17:02:00.000Z') {
    const now = Date.parse(at)
    const i: AdjustmentInput = { productId, lotId, type, qtyBase, newLot: null, reason: 'Envases deteriorados', approvalId: 'pendiente' }
    i.approvalId = await approve(db, adjustmentApprovalAction(type), adjustmentApprovalPayload(i), session(), now)
    return registerAdjustment(db, session(), i, now)
  }
  async function purchases() {
    const p = product(1180, null, 0)
    setSetting(db, 'costo_incluye_igv', true, null, AT)
    const supplierId = saveSupplier(db, session(), null, supplierInputSchema.parse({
      ruc: '20100070970', businessName: 'Droguería A', tradeName: null, contactName: null, phone: null, email: null,
      address: null, paymentTermsDays: 30, notes: null, active: true
    }), NOW).id
    const data = (docNumber: string) => purchaseInputSchema.parse({ supplierId, docType: 'factura', docSeries: 'F001', docNumber,
      issueDate: '2026-11-13', paymentCondition: 'credito', dueDate: '2026-11-30', notes: null, acceptShortExpiry: false,
      items: [{ ...line(p, 10), bonusUnits: 0, lotCode: `COMPRA-${docNumber}`, expiryDate: '2027-12-31', unitCostCents: 118, discountCents: 0, newSalePriceCents: null }]
    })
    const validId = registerPurchase(db, session(), data('1'), { canEditPrices: false }, NOW)
    const payable = sql.prepare('SELECT id FROM payables WHERE purchase_id = ?').get(validId) as { id: string }
    registerPayment(db, session(), { opId: randomUUID(), payableId: payable.id, amountCents: 380, method: 'transferencia', reference: 'P-1', paidAt: '2026-11-13' }, NOW + 1000)
    const voidId = registerPurchase(db, session(), data('2'), { canEditPrices: false }, NOW)
    const reason = 'Comprobante duplicado'
    const approvalId = await approve(db, 'compra.anular', purchaseAnnulApprovalPayload({ purchaseId: voidId, reason }), session(), NOW + 2000)
    annulPurchase(db, session(), { purchaseId: voidId, reason, approvalId }, NOW + 2000)
    // Un borrador no tiene movimientos ni cuentas por pagar; se inserta su cabecera directamente.
    sql.prepare(`INSERT INTO purchases (id, branch_id, created_at, updated_at, supplier_id, doc_type, doc_series, doc_number,
      issue_date, received_at, payment_condition, subtotal_cents, igv_cents, total_cents, status, user_id)
      VALUES ('draft', 'branch', ?, ?, ?, 'factura', 'F001', '3', '2026-11-13', ?, 'contado', 90000, 16200, 106200, 'borrador', 'owner')`).run(AT, AT, supplierId, AT)
    return { ...p, supplierId, validId, voidId, payableId: payable.id }
  }
  return { ...f, product, input, sell, cancel, otherBranch, controlled, writeOff, purchases }
}
