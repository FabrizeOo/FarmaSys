import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { PURCHASE_ANNUL_MARK } from '@shared/purchases'
import { addDays, limaDate } from '@shared/dates'
import { newId, naturalId } from '@shared/ids'
import { splitIgv, type TaxAffectation } from '@shared/tax'
import {
  PURCHASE_DOC_TYPES,
  monthsBetween,
  purchaseAnnulApprovalPayload,
  type Payable,
  type PayablePaymentInput,
  type PurchaseAnnulInput,
  type PurchaseDetail,
  type PurchaseDocType,
  type PurchaseInput,
  type PurchaseLine,
  type PurchaseListQuery,
  type PurchasePreview,
  type PurchaseProductInfo,
  type PurchaseSummary,
  type ReorderSuggestion,
  type ShortExpiryWarning,
  type Supplier,
  type SupplierInput
} from '@shared/purchases'
import { writeAudit } from '../../services/audit'
import { getSetting } from '../../services/settings'
import { consumeApproval } from '../auth/approvals'
import { averageCostMicro, ensureLot, postMovement } from '../inventory/ledger'
import { reindexProduct } from '../products/service'

const ANNUL_MARK = PURCHASE_ANNUL_MARK

export function docLabel(type: string, series: string | null, number: string): string {
  const label = PURCHASE_DOC_TYPES[type as PurchaseDocType] ?? type
  const n = number.split(ANNUL_MARK)[0]
  return `${label} ${series ? `${series}-` : ''}${n}`
}

// ---------- Proveedores ----------

interface SupplierRow {
  id: string
  ruc: string
  business_name: string
  trade_name: string | null
  contact_name: string | null
  phone: string | null
  email: string | null
  address: string | null
  payment_terms_days: number
  notes: string | null
  active: number
  pending_cents: number | null
}

// La deuda pendiente es de la sucursal de la sesión (el catálogo de proveedores es global, los saldos no).
const SUPPLIER_SELECT = `SELECT s.*, (SELECT SUM(p.total_cents - COALESCE((SELECT SUM(pp.amount_cents) FROM payable_payments pp
    WHERE pp.payable_id = p.id AND pp.deleted_at IS NULL), 0)) FROM payables p
    WHERE p.supplier_id = s.id AND p.deleted_at IS NULL AND p.branch_id = @branchId) AS pending_cents
  FROM suppliers s WHERE s.deleted_at IS NULL`

/** Qué datos financieros del proveedor ve la sesión. */
export interface SupplierView {
  branchId: string
  /** Con cuentas_pagar.gestionar ve la deuda pendiente; sin él, pendingCents = null. */
  withBalances: boolean
}

function toSupplier(r: SupplierRow, withBalances: boolean): Supplier {
  return {
    id: r.id,
    ruc: r.ruc,
    businessName: r.business_name,
    tradeName: r.trade_name,
    contactName: r.contact_name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    paymentTermsDays: r.payment_terms_days,
    notes: r.notes,
    active: r.active === 1,
    pendingCents: withBalances ? (r.pending_cents ?? 0) : null
  }
}

export function listSuppliers(db: Db, view: SupplierView): Supplier[] {
  return (
    db.$client.prepare(`${SUPPLIER_SELECT} ORDER BY s.active DESC, s.business_name COLLATE NOCASE`).all({ branchId: view.branchId }) as SupplierRow[]
  ).map((r) => toSupplier(r, view.withBalances))
}

export function getSupplier(db: Db, id: string, view: SupplierView): Supplier {
  const r = db.$client.prepare(`${SUPPLIER_SELECT} AND s.id = @id`).get({ branchId: view.branchId, id }) as SupplierRow | undefined
  if (!r) throw new AppError('NO_ENCONTRADO', 'El proveedor no existe.')
  return toSupplier(r, view.withBalances)
}

export function saveSupplier(db: Db, session: Session, id: string | null, input: SupplierInput, now = Date.now()): Supplier {
  const view: SupplierView = { branchId: session.branchId, withBalances: session.permissions.has('cuentas_pagar.gestionar') }
  const at = new Date(now).toISOString()
  const sql = db.$client
  return sql.transaction(() => {
    const dup = sql.prepare('SELECT id FROM suppliers WHERE ruc = ? AND id IS NOT ?').get(input.ruc, id) as { id: string } | undefined
    if (dup) throw new AppError('CONFLICTO', 'Ya existe un proveedor con ese RUC.')
    const fields = {
      ruc: input.ruc,
      business_name: input.businessName,
      trade_name: input.tradeName,
      contact_name: input.contactName,
      phone: input.phone,
      email: input.email,
      address: input.address,
      payment_terms_days: input.paymentTermsDays,
      notes: input.notes,
      active: input.active ? 1 : 0
    }
    let supplierId = id
    let before: Supplier | null = null
    if (id) {
      before = getSupplier(db, id, view)
      sql
        .prepare(`UPDATE suppliers SET ${Object.keys(fields).map((k) => `${k} = @${k}`).join(', ')}, updated_at = @at WHERE id = @id`)
        .run({ ...fields, at, id })
    } else {
      supplierId = naturalId('supplier', String(fields.ruc))
      sql
        .prepare(
          `INSERT INTO suppliers (id, branch_id, created_at, updated_at, ${Object.keys(fields).join(', ')})
           VALUES (@id, NULL, @at, @at, ${Object.keys(fields).map((k) => `@${k}`).join(', ')})`
        )
        .run({ ...fields, id: supplierId, at })
    }
    writeAudit(db, { userId: session.userId, action: id ? 'proveedor.editar' : 'proveedor.crear', entity: 'suppliers', entityId: supplierId!, before, after: input, at })
    return getSupplier(db, supplierId!, view)
  })()
}

// ---------- Compras: cálculo ----------

interface ProductForPurchase {
  id: string
  name: string
  tax_affectation: TaxAffectation
}

interface ResolvedLine {
  lineNo: number
  product: ProductForPurchase
  unitId: string
  unitFactor: number
  qtyBase: number
  lineTotalCents: number
  baseUnitCostMicro: number
}

/**
 * Costo de inventario: por defecto SIN IGV en líneas gravadas (el IGV de compra es crédito fiscal y la utilidad se
 * calcula sobre ventas sin IGV). Con el ajuste `costo_incluye_igv` (Nuevo RUS, sin crédito fiscal) se usa el importe con IGV.
 */
function costSettings(db: Db): { igvBp: number; includeIgv: boolean } {
  return { igvBp: getSetting<number>(db, 'igv_rate_bp', 1800), includeIgv: getSetting<boolean>(db, 'costo_incluye_igv', false) }
}

function resolveLines(db: Db, input: PurchaseInput): ResolvedLine[] {
  const sql = db.$client
  const { igvBp, includeIgv } = costSettings(db)
  const prodStmt = sql.prepare('SELECT id, name, tax_affectation FROM products WHERE id = ? AND deleted_at IS NULL')
  const unitStmt = sql.prepare('SELECT factor FROM product_units WHERE id = ? AND product_id = ? AND deleted_at IS NULL')
  return input.items.map((item, i) => {
    const product = prodStmt.get(item.productId) as ProductForPurchase | undefined
    if (!product) throw new AppError('NO_ENCONTRADO', `Línea ${i + 1}: el producto no existe.`)
    const unit = unitStmt.get(item.unitId, item.productId) as { factor: number } | undefined
    if (!unit) throw new AppError('VALIDACION', `Línea ${i + 1}: la unidad no corresponde al producto.`)
    const qtyBase = (item.qtyUnits + item.bonusUnits) * unit.factor
    if (!Number.isSafeInteger(qtyBase) || qtyBase > 100_000_000) throw new AppError('VALIDACION', `Línea ${i + 1}: cantidad demasiado grande.`)
    const lineTotal = BigInt(item.unitCostCents) * BigInt(item.qtyUnits) - BigInt(item.discountCents)
    if (lineTotal > BigInt(Number.MAX_SAFE_INTEGER)) throw new AppError('VALIDACION', `Línea ${i + 1}: importe demasiado grande.`)
    const lineTotalCents = Number(lineTotal)
    // La bonificación entra sin costo: reparte el importe entre todas las unidades recibidas (BigInt, redondeo half-up).
    const withoutIgv = !includeIgv && product.tax_affectation === 'gravado'
    const num = withoutIgv ? lineTotal * 10_000n * 10_000n : lineTotal * 10_000n
    const den = withoutIgv ? BigInt(qtyBase) * BigInt(10_000 + igvBp) : BigInt(qtyBase)
    const baseUnitCostMicro = Number((2n * num + den) / (2n * den))
    return { lineNo: i + 1, product, unitId: item.unitId, unitFactor: unit.factor, qtyBase, lineTotalCents, baseUnitCostMicro }
  })
}

function totals(lines: ResolvedLine[], igvBp: number): { subtotalCents: number; igvCents: number; totalCents: number } {
  let subtotal = 0n
  let total = 0n
  for (const l of lines) {
    total += BigInt(l.lineTotalCents)
    // Solo las líneas gravadas llevan IGV; exoneradas e inafectas entran completas a la base.
    subtotal += BigInt(l.product.tax_affectation === 'gravado' ? splitIgv(l.lineTotalCents, igvBp).baseCents : l.lineTotalCents)
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new AppError('VALIDACION', 'El total de la compra es demasiado grande.')
  return { subtotalCents: Number(subtotal), igvCents: Number(total - subtotal), totalCents: Number(total) }
}

function shortExpiryWarnings(db: Db, input: PurchaseInput, lines: ResolvedLine[], today: string): { warnings: ShortExpiryWarning[]; minMonths: number } {
  const minMonths = getSetting<number>(db, 'min_expiry_months_purchase', 6)
  const warnings: ShortExpiryWarning[] = []
  input.items.forEach((item, i) => {
    const months = monthsBetween(today, item.expiryDate)
    if (months < minMonths) warnings.push({ lineNo: i + 1, productName: lines[i]!.product.name, expiryDate: item.expiryDate, months: Math.max(months, 0) })
  })
  return { warnings, minMonths }
}

export function previewPurchase(db: Db, input: PurchaseInput, today = limaDate()): PurchasePreview {
  const lines = resolveLines(db, input)
  const { warnings, minMonths } = shortExpiryWarnings(db, input, lines, today)
  return { ...totals(lines, getSetting<number>(db, 'igv_rate_bp', 1800)), shortExpiry: warnings, minMonths }
}

// ---------- Compras: registro ----------

export interface RegisterOptions {
  canEditPrices: boolean
}

export function registerPurchase(db: Db, session: Session, input: PurchaseInput, opts: RegisterOptions, now = Date.now()): string {
  const at = new Date(now).toISOString()
  const today = limaDate(new Date(now))
  const sql = db.$client
  return sql.transaction(() => {
    const supplier = sql.prepare('SELECT id, active FROM suppliers WHERE id = ? AND deleted_at IS NULL').get(input.supplierId) as
      | { id: string; active: number }
      | undefined
    if (!supplier) throw new AppError('NO_ENCONTRADO', 'El proveedor no existe.')
    if (!supplier.active) throw new AppError('REGLA_NEGOCIO', 'El proveedor está desactivado.')
    if (input.issueDate > today) throw new AppError('VALIDACION', 'La fecha de emisión no puede ser futura.')

    const series = input.docSeries?.toUpperCase() ?? null
    const number = input.docNumber.replace(/^0+(?=\d)/, '')
    // El índice único no detecta series NULL repetidas: se valida aquí.
    const dup = sql
      .prepare('SELECT 1 FROM purchases WHERE supplier_id = ? AND doc_type = ? AND doc_series IS ? AND doc_number = ? AND deleted_at IS NULL')
      .get(input.supplierId, input.docType, series, number)
    if (dup) throw new AppError('CONFLICTO', 'Ese comprobante del proveedor ya fue registrado.')

    const lines = resolveLines(db, input)
    for (const item of input.items) {
      if (item.expiryDate <= today) throw new AppError('REGLA_NEGOCIO', `No se puede ingresar un lote vencido o que vence hoy (${item.lotCode}).`)
    }
    const { warnings } = shortExpiryWarnings(db, input, lines, today)
    if (warnings.length > 0 && !input.acceptShortExpiry) {
      throw new AppError('REGLA_NEGOCIO', 'Hay productos con vencimiento corto: revise y confirme las advertencias.')
    }
    if (!opts.canEditPrices && input.items.some((i) => i.newSalePriceCents !== null)) {
      throw new AppError('SIN_PERMISO', 'Su usuario no puede cambiar precios de venta.')
    }

    const t = totals(lines, getSetting<number>(db, 'igv_rate_bp', 1800))
    const purchaseId = newId()
    sql
      .prepare(
        `INSERT INTO purchases (id, branch_id, created_at, updated_at, supplier_id, doc_type, doc_series, doc_number, issue_date, received_at,
           payment_condition, due_date, subtotal_cents, igv_cents, total_cents, status, user_id, confirmed_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmada', ?, ?, ?)`
      )
      .run(purchaseId, session.branchId, at, at, input.supplierId, input.docType, series, number, input.issueDate, at, input.paymentCondition,
        input.paymentCondition === 'credito' ? input.dueDate : null, t.subtotalCents, t.igvCents, t.totalCents, session.userId, at, input.notes)

    const itemStmt = sql.prepare(
      `INSERT INTO purchase_items (id, branch_id, created_at, updated_at, purchase_id, line_no, product_id, unit_id, unit_factor, qty_units,
         bonus_units, qty_base, lot_id, lot_code, expiry_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const costStmt = sql.prepare(
      `INSERT INTO purchase_item_costs (id, branch_id, created_at, updated_at, purchase_item_id, unit_cost_cents, discount_cents, line_total_cents, base_unit_cost_micro)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const priceStmt = sql.prepare('SELECT price_cents FROM product_units WHERE id = ?')
    const priceUpd = sql.prepare('UPDATE product_units SET price_cents = ?, updated_at = ? WHERE id = ?')
    const priceHist = sql.prepare(
      `INSERT INTO price_history (id, branch_id, created_at, updated_at, product_id, unit_id, old_price_cents, new_price_cents, changed_by, reason, changed_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    input.items.forEach((item, i) => {
      const line = lines[i]!
      const lotCode = item.lotCode.trim()
      const lotId = ensureLot(db, item.productId, lotCode, item.expiryDate, at)
      const itemId = newId()
      itemStmt.run(itemId, session.branchId, at, at, purchaseId, line.lineNo, item.productId, item.unitId, line.unitFactor, item.qtyUnits,
        item.bonusUnits, line.qtyBase, lotId, lotCode, item.expiryDate)
      costStmt.run(newId(), session.branchId, at, at, itemId, item.unitCostCents, item.discountCents, line.lineTotalCents, line.baseUnitCostMicro)
      postMovement(db, {
        branchId: session.branchId,
        productId: item.productId,
        lotId,
        type: 'compra',
        qtyBase: line.qtyBase,
        unitCostMicro: line.baseUnitCostMicro,
        userId: session.userId,
        terminalId: session.terminalId,
        reason: null,
        refType: 'purchase',
        refId: purchaseId,
        at
      })
      if (item.newSalePriceCents !== null) {
        const old = priceStmt.get(item.unitId) as { price_cents: number }
        if (old.price_cents !== item.newSalePriceCents) {
          priceUpd.run(item.newSalePriceCents, at, item.unitId)
          priceHist.run(newId(), at, at, item.productId, item.unitId, old.price_cents, item.newSalePriceCents, session.userId, `Compra ${docLabel(input.docType, series, number)}`, at)
          reindexProduct(db, item.productId)
        }
      }
    })

    if (input.paymentCondition === 'credito') {
      sql
        .prepare('INSERT INTO payables (id, branch_id, created_at, updated_at, purchase_id, supplier_id, total_cents, due_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(newId(), session.branchId, at, at, purchaseId, input.supplierId, t.totalCents, input.dueDate)
    }
    writeAudit(db, {
      userId: session.userId,
      action: 'compra.confirmar',
      entity: 'purchases',
      entityId: purchaseId,
      after: { supplierId: input.supplierId, doc: docLabel(input.docType, series, number), items: input.items.length, totalCents: t.totalCents, shortExpiryAccepted: warnings.length },
      at
    })
    return purchaseId
  })()
}

// ---------- Compras: anulación ----------

export function annulPurchase(db: Db, session: Session, input: PurchaseAnnulInput, now = Date.now()): void {
  const at = new Date(now).toISOString()
  const sql = db.$client
  sql.transaction(() => {
    const p = sql
      .prepare('SELECT id, status, doc_number, total_cents, received_at FROM purchases WHERE id = ? AND branch_id = ? AND deleted_at IS NULL')
      .get(input.purchaseId, session.branchId) as { id: string; status: string; doc_number: string; total_cents: number; received_at: string } | undefined
    if (!p) throw new AppError('NO_ENCONTRADO', 'La compra no existe.')
    if (p.status === 'anulada') throw new AppError('REGLA_NEGOCIO', 'La compra ya está anulada.')
    const paid = sql
      .prepare(`SELECT COALESCE(SUM(pp.amount_cents), 0) AS paid FROM payable_payments pp JOIN payables pa ON pa.id = pp.payable_id
                WHERE pa.purchase_id = ? AND pp.deleted_at IS NULL`)
      .get(p.id) as { paid: number }
    if (paid.paid > 0) throw new AppError('REGLA_NEGOCIO', 'La compra tiene pagos registrados: no se puede anular.')
    // La anulación es para corregir errores de digitación. Si de algún producto de la compra salió mercadería después
    // de recibirla (de cualquier lote: el costo promedio es por producto), esas salidas ya se valorizaron con esta compra
    // y revertirla dejaría el promedio corrupto. Se rechaza; para devolver lo que queda, use un ajuste con PIN.
    const consumed = sql
      .prepare(
        `SELECT pd.name FROM purchase_items i JOIN inventory_movements m ON m.product_id = i.product_id AND m.branch_id = ?
         JOIN products pd ON pd.id = i.product_id
         WHERE i.purchase_id = ? AND i.deleted_at IS NULL AND m.deleted_at IS NULL AND m.qty_base < 0 AND m.occurred_at >= ? LIMIT 1`
      )
      .get(session.branchId, p.id, p.received_at) as { name: string } | undefined
    if (consumed) {
      throw new AppError('REGLA_NEGOCIO', `No se puede anular: de ${consumed.name} ya salió mercadería después de esta compra. Use un ajuste con PIN.`)
    }
    const approval = consumeApproval(
      db,
      { approvalId: input.approvalId, action: 'compra.anular', payload: purchaseAnnulApprovalPayload(input), requestedBy: session.userId, consumedRef: `purchase_annul:${p.id}` },
      now
    )
    const items = sql
      .prepare(
        `SELECT i.product_id, i.lot_id, i.qty_base, i.lot_code, c.base_unit_cost_micro AS cost FROM purchase_items i
         LEFT JOIN purchase_item_costs c ON c.purchase_item_id = i.id WHERE i.purchase_id = ? AND i.deleted_at IS NULL ORDER BY i.line_no`
      )
      .all(p.id) as { product_id: string; lot_id: string; qty_base: number; lot_code: string; cost: number | null }[]
    for (const it of items) {
      try {
        postMovement(db, {
          branchId: session.branchId,
          productId: it.product_id,
          lotId: it.lot_id,
          type: 'devolucion_proveedor',
          qtyBase: -it.qty_base,
          // Sale al costo original: el promedio vuelve a quedar como si la compra no hubiera existido.
          unitCostMicro: it.cost,
          userId: session.userId,
          terminalId: session.terminalId,
          approvalId: input.approvalId,
          reason: `Anulación de compra: ${input.reason.trim()}`,
          refType: 'purchase_annul',
          refId: p.id,
          at
        })
      } catch (e) {
        if (e instanceof AppError && e.code === 'REGLA_NEGOCIO') {
          throw new AppError('REGLA_NEGOCIO', `No se puede anular: del lote ${it.lot_code} ya se vendió o retiró mercadería.`)
        }
        throw e
      }
    }
    // Se libera el número del comprobante para poder registrarlo de nuevo corregido.
    sql
      .prepare("UPDATE purchases SET status = 'anulada', doc_number = ?, updated_at = ? WHERE id = ?")
      .run(`${p.doc_number}${ANNUL_MARK}${p.id}`, at, p.id)
    sql.prepare('UPDATE payables SET deleted_at = ?, updated_at = ? WHERE purchase_id = ? AND deleted_at IS NULL').run(at, at, p.id)
    writeAudit(db, {
      userId: session.userId,
      action: 'compra.anular',
      entity: 'purchases',
      entityId: p.id,
      before: { status: p.status },
      after: { status: 'anulada', reason: input.reason.trim(), approverId: approval.approverId, approvalStatus: approval.status },
      at
    })
  })()
}

// ---------- Compras: lectura ----------

interface PurchaseRow {
  id: string
  supplier_id: string
  supplier_name: string
  supplier_ruc: string
  doc_type: string
  doc_series: string | null
  doc_number: string
  issue_date: string
  payment_condition: 'contado' | 'credito'
  due_date: string | null
  status: 'confirmada' | 'anulada'
  subtotal_cents: number
  igv_cents: number
  total_cents: number
  notes: string | null
  user_name: string
  items: number
}

const PURCHASE_SELECT = `SELECT p.*, s.business_name AS supplier_name, s.ruc AS supplier_ruc, pr.full_name AS user_name,
    (SELECT COUNT(*) FROM purchase_items i WHERE i.purchase_id = p.id AND i.deleted_at IS NULL) AS items
  FROM purchases p JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN profiles pr ON pr.id = p.user_id
  WHERE p.deleted_at IS NULL AND p.branch_id = ?`

function toSummary(r: PurchaseRow, withCosts: boolean): PurchaseSummary {
  return {
    id: r.id,
    supplierName: r.supplier_name,
    docLabel: docLabel(r.doc_type, r.doc_series, r.doc_number),
    issueDate: r.issue_date,
    paymentCondition: r.payment_condition,
    status: r.status,
    items: r.items,
    totalCents: withCosts ? r.total_cents : null
  }
}

export function listPurchases(db: Db, branchId: string, q: PurchaseListQuery, withCosts: boolean): PurchaseSummary[] {
  const where: string[] = []
  const args: unknown[] = [branchId]
  if (q.supplierId) {
    where.push('p.supplier_id = ?')
    args.push(q.supplierId)
  }
  if (q.from) {
    where.push('p.issue_date >= ?')
    args.push(q.from)
  }
  if (q.to) {
    where.push('p.issue_date <= ?')
    args.push(q.to)
  }
  args.push(q.limit)
  const rows = db.$client
    .prepare(`${PURCHASE_SELECT}${where.map((w) => ` AND ${w}`).join('')} ORDER BY p.issue_date DESC, p.created_at DESC LIMIT ?`)
    .all(...args) as PurchaseRow[]
  return rows.map((r) => toSummary(r, withCosts))
}

export function getPurchase(db: Db, branchId: string, id: string, withCosts: boolean): PurchaseDetail {
  const r = db.$client.prepare(`${PURCHASE_SELECT} AND p.id = ?`).get(branchId, id) as PurchaseRow | undefined
  if (!r) throw new AppError('NO_ENCONTRADO', 'La compra no existe.')
  const lines = db.$client
    .prepare(
      `SELECT i.line_no, i.product_id, pd.name AS product_name, u.name AS unit_name, i.unit_factor, i.qty_units, i.bonus_units, i.qty_base,
              i.lot_code, i.expiry_date, c.unit_cost_cents, c.discount_cents, c.line_total_cents
       FROM purchase_items i JOIN products pd ON pd.id = i.product_id JOIN product_units u ON u.id = i.unit_id
       LEFT JOIN purchase_item_costs c ON c.purchase_item_id = i.id AND c.deleted_at IS NULL
       WHERE i.purchase_id = ? AND i.deleted_at IS NULL ORDER BY i.line_no`
    )
    .all(id) as Record<string, number | string>[]
  return {
    ...toSummary(r, withCosts),
    supplierId: r.supplier_id,
    supplierRuc: r.supplier_ruc,
    docType: r.doc_type as PurchaseDocType,
    docSeries: r.doc_series,
    docNumber: r.doc_number.split(ANNUL_MARK)[0]!,
    dueDate: r.due_date,
    notes: r.notes,
    userName: r.user_name,
    subtotalCents: withCosts ? r.subtotal_cents : null,
    igvCents: withCosts ? r.igv_cents : null,
    lines: lines.map((l) => {
      const line: PurchaseLine = {
        lineNo: l.line_no as number,
        productId: l.product_id as string,
        productName: l.product_name as string,
        unitName: l.unit_name as string,
        unitFactor: l.unit_factor as number,
        qtyUnits: l.qty_units as number,
        bonusUnits: l.bonus_units as number,
        qtyBase: l.qty_base as number,
        lotCode: l.lot_code as string,
        expiryDate: l.expiry_date as string
      }
      if (withCosts) {
        line.unitCostCents = l.unit_cost_cents as number
        line.discountCents = l.discount_cents as number
        line.lineTotalCents = l.line_total_cents as number
      }
      return line
    })
  }
}

/** Unidades, margen de la categoría y último costo (si la sesión ve costos) para la línea de compra. */
export function purchaseProductInfo(db: Db, branchId: string, productId: string, withCosts: boolean): PurchaseProductInfo {
  const sql = db.$client
  const p = sql
    .prepare(
      `SELECT p.id, p.name, COALESCE(c.margin_bp, 3000) AS margin_bp FROM products p LEFT JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
       WHERE p.id = ? AND p.deleted_at IS NULL`
    )
    .get(productId) as { id: string; name: string; margin_bp: number } | undefined
  if (!p) throw new AppError('NO_ENCONTRADO', 'El producto no existe.')
  const units = sql
    .prepare('SELECT id, name, factor, price_cents AS priceCents FROM product_units WHERE product_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY factor DESC')
    .all(productId) as PurchaseProductInfo['units']
  const info: PurchaseProductInfo = { productId: p.id, name: p.name, units, marginBp: p.margin_bp }
  if (withCosts) {
    const last = sql
      .prepare(
        `SELECT c.base_unit_cost_micro AS m FROM purchase_items i JOIN purchases pu ON pu.id = i.purchase_id
         JOIN purchase_item_costs c ON c.purchase_item_id = i.id
         WHERE i.product_id = ? AND pu.branch_id = ? AND pu.status = 'confirmada' AND i.deleted_at IS NULL
         ORDER BY pu.received_at DESC LIMIT 1`
      )
      .get(productId, branchId) as { m: number } | undefined
    info.lastCostCents = last ? Math.round(last.m / 10_000) : null
    info.avgCostMicro = averageCostMicro(db, branchId, productId)
  }
  return info
}

// ---------- Sugerencia de pedido ----------

/**
 * Productos bajo el mínimo o cuya venta de 30 días supera el stock vendible (sin lotes vencidos).
 * Sugerido = max(mínimo, venta de 30 días) − stock: cubrir un mes de rotación sin bajar del mínimo.
 */
export function reorderSuggestions(db: Db, branchId: string, today = limaDate()): ReorderSuggestion[] {
  const since = `${addDays(today, -30)}T05:00:00.000Z`
  const rows = db.$client
    .prepare(
      `WITH stock AS (SELECT sb.product_id, SUM(sb.qty_base) AS q FROM stock_balances sb JOIN lots l ON l.id = sb.lot_id
                     WHERE sb.branch_id = ? AND l.expiry_date >= ? GROUP BY sb.product_id),
            sold AS (SELECT product_id, -SUM(qty_base) AS q FROM inventory_movements
                     WHERE branch_id = ? AND type IN ('venta', 'anulacion_venta', 'devolucion_cliente') AND occurred_at >= ? GROUP BY product_id),
            lastsup AS (SELECT i.product_id, s.business_name AS name, MAX(pu.received_at) AS at FROM purchase_items i
                        JOIN purchases pu ON pu.id = i.purchase_id JOIN suppliers s ON s.id = pu.supplier_id
                        WHERE pu.branch_id = ? AND pu.status = 'confirmada' GROUP BY i.product_id)
       SELECT p.id, p.name, p.base_unit_name, p.min_stock_base, COALESCE(st.q, 0) AS stock, MAX(COALESCE(so.q, 0), 0) AS sold, ls.name AS supplier
       FROM products p LEFT JOIN stock st ON st.product_id = p.id LEFT JOIN sold so ON so.product_id = p.id LEFT JOIN lastsup ls ON ls.product_id = p.id
       WHERE p.deleted_at IS NULL AND p.active = 1
         AND (COALESCE(st.q, 0) < p.min_stock_base OR COALESCE(st.q, 0) < COALESCE(so.q, 0))
       ORDER BY p.name COLLATE NOCASE`
    )
    .all(branchId, today, branchId, since, branchId) as {
    id: string
    name: string
    base_unit_name: string
    min_stock_base: number
    stock: number
    sold: number
    supplier: string | null
  }[]
  return rows.map((r) => ({
    productId: r.id,
    productName: r.name,
    baseUnitName: r.base_unit_name,
    stockBase: r.stock,
    minStockBase: r.min_stock_base,
    soldLast30Base: r.sold,
    suggestedBase: Math.max(Math.max(r.min_stock_base, r.sold) - Math.max(r.stock, 0), 0),
    lastSupplierName: r.supplier
  }))
}

// ---------- Cuentas por pagar ----------

export function listPayables(db: Db, branchId: string, includePaid: boolean, today = limaDate()): Payable[] {
  const rows = db.$client
    .prepare(
      `SELECT pa.id, pa.purchase_id, pa.supplier_id, s.business_name, pu.doc_type, pu.doc_series, pu.doc_number, pu.issue_date, pa.due_date, pa.total_cents,
              COALESCE((SELECT SUM(amount_cents) FROM payable_payments pp WHERE pp.payable_id = pa.id AND pp.deleted_at IS NULL), 0) AS paid
       FROM payables pa JOIN purchases pu ON pu.id = pa.purchase_id JOIN suppliers s ON s.id = pa.supplier_id
       WHERE pa.deleted_at IS NULL AND pa.branch_id = ?
       ORDER BY pa.due_date IS NULL, pa.due_date, pu.issue_date`
    )
    .all(branchId) as {
    id: string
    purchase_id: string
    supplier_id: string
    business_name: string
    doc_type: string
    doc_series: string | null
    doc_number: string
    issue_date: string
    due_date: string | null
    total_cents: number
    paid: number
  }[]
  return rows
    .map((r) => {
      const balance = r.total_cents - r.paid
      return {
        id: r.id,
        purchaseId: r.purchase_id,
        supplierId: r.supplier_id,
        supplierName: r.business_name,
        docLabel: docLabel(r.doc_type, r.doc_series, r.doc_number),
        issueDate: r.issue_date,
        dueDate: r.due_date,
        totalCents: r.total_cents,
        paidCents: r.paid,
        balanceCents: balance,
        overdue: balance > 0 && r.due_date !== null && r.due_date < today
      }
    })
    .filter((p) => includePaid || p.balanceCents > 0)
}

export function registerPayment(db: Db, session: Session, input: PayablePaymentInput, now = Date.now()): string {
  const at = new Date(now).toISOString()
  const sql = db.$client
  return sql.transaction(() => {
    const existing = sql.prepare('SELECT * FROM payable_payments WHERE op_id = ?').get(input.opId) as Record<string, unknown> | undefined
    if (existing) {
      if (existing.branch_id !== session.branchId || existing.user_id !== session.userId || existing.payable_id !== input.payableId || existing.amount_cents !== input.amountCents || existing.method !== input.method || existing.reference !== input.reference || existing.paid_at !== input.paidAt) {
        throw new AppError('REGLA_NEGOCIO', 'Este identificador de pago ya fue utilizado con otros datos.')
      }
      return existing.id as string
    }
    const pa = sql
      .prepare(
        `SELECT pa.id, pa.total_cents, COALESCE((SELECT SUM(amount_cents) FROM payable_payments pp WHERE pp.payable_id = pa.id AND pp.deleted_at IS NULL), 0) AS paid
         FROM payables pa WHERE pa.id = ? AND pa.branch_id = ? AND pa.deleted_at IS NULL`
      )
      .get(input.payableId, session.branchId) as { id: string; total_cents: number; paid: number } | undefined
    if (!pa) throw new AppError('NO_ENCONTRADO', 'La cuenta por pagar no existe.')
    const balance = pa.total_cents - pa.paid
    if (input.amountCents > balance) throw new AppError('REGLA_NEGOCIO', 'El pago supera el saldo pendiente.')
    if (input.paidAt > limaDate(new Date(now))) throw new AppError('VALIDACION', 'La fecha de pago no puede ser futura.')
    const id = newId()
    sql
      .prepare(
        `INSERT INTO payable_payments (id, branch_id, created_at, updated_at, payable_id, amount_cents, method, reference, paid_at, user_id, op_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, session.branchId, at, at, pa.id, input.amountCents, input.method, input.reference, input.paidAt, session.userId, input.opId)
    writeAudit(db, { userId: session.userId, action: 'compra.pago', entity: 'payable_payments', entityId: id, after: input, at })
    return id
  })()
}
