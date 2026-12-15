import { createHash } from 'node:crypto'
import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { addDays, limaDate } from '@shared/dates'
import { newId, naturalId } from '@shared/ids'
import { canonicalJson } from '@shared/auth'
import { MoneyError } from '@shared/money'
import { computeSale, type TaxAffectation } from '@shared/tax'
import { boletaRequiresCustomerId } from '@shared/validators'
import {
  SALE_DOC_TYPES,
  controlledApprovalPayload,
  discountApprovalPayload,
  saleVoidApprovalPayload,
  sunatQrText,
  type CartLineView,
  type CartPreview,
  type CartPreviewInput,
  type CashSessionInfo,
  type Customer,
  type CustomerDocType,
  type CustomerInput,
  type HeldSale,
  type HeldSaleInput,
  type IssuerInfo,
  type SaleDetail,
  type SaleDocType,
  type SaleInput,
  type SaleLineInput,
  type SaleListItem,
  type SalePaymentMethod,
  type SaleVoidInput
} from '@shared/sales'
import { writeAudit } from '../../services/audit'
import { getSetting, technicalDirectorLabel } from '../../services/settings'
import { pharmacyLogo } from '../pharmacy/service'
import { consumeApproval } from '../auth/approvals'
import { allocateFefo, postMovement, productLots } from '../inventory/ledger'

// ---------- Caja (mínimo para vender) ----------

export function currentCashSession(db: Db, session: Session): CashSessionInfo | null {
  if (!session.terminalId) return null
  const r = db.$client
    .prepare(
      `SELECT c.id, c.opened_at, c.opening_cents, p.full_name FROM cash_sessions c JOIN profiles p ON p.id = c.user_id
       WHERE c.terminal_id = ? AND c.user_id = ? AND c.status = 'abierta' AND c.deleted_at IS NULL ORDER BY c.opened_at DESC LIMIT 1`
    )
    .get(session.terminalId, session.userId) as { id: string; opened_at: string; opening_cents: number; full_name: string } | undefined
  return r ? { id: r.id, openedAt: r.opened_at, openingCents: r.opening_cents, userName: r.full_name } : null
}

export function openCashSession(db: Db, session: Session, openingCents: number, now = Date.now()): CashSessionInfo {
  const at = new Date(now).toISOString()
  if (!session.terminalId) throw new AppError('REGLA_NEGOCIO', 'Esta computadora no está registrada como caja.')
  return db.$client.transaction(() => {
    if (currentCashSession(db, session)) throw new AppError('REGLA_NEGOCIO', 'Ya tiene una caja abierta en esta computadora.')
    const id = newId()
    db.$client
      .prepare(
        `INSERT INTO cash_sessions (id, branch_id, created_at, updated_at, terminal_id, user_id, status, opened_at, opening_cents)
         VALUES (?, ?, ?, ?, ?, ?, 'abierta', ?, ?)`
      )
      .run(id, session.branchId, at, at, session.terminalId, session.userId, at, openingCents)
    writeAudit(db, { userId: session.userId, action: 'caja.abrir', entity: 'cash_sessions', entityId: id, after: { openingCents }, at })
    return currentCashSession(db, session)!
  })()
}

function requireCash(db: Db, session: Session): CashSessionInfo {
  const cash = currentCashSession(db, session)
  if (!cash) throw new AppError('REGLA_NEGOCIO', 'Abra la caja antes de vender.')
  return cash
}

// ---------- Emisor ----------

export function issuerInfo(db: Db, branchId: string): IssuerInfo {
  const b = db.$client.prepare('SELECT address, district, phone, sanitary_authorization FROM branches WHERE id = ?').get(branchId) as
    | { address: string | null; district: string | null; phone: string | null; sanitary_authorization: string | null }
    | undefined
  const director = technicalDirectorLabel(db)
  const fiscal = getSetting<string>(db, 'direccion_fiscal', '')
  return {
    ruc: getSetting<string>(db, 'ruc', ''),
    businessName: getSetting<string>(db, 'razon_social', ''),
    tradeName: getSetting<string | null>(db, 'nombre_comercial', null),
    address: [b?.address ?? fiscal, b?.district].filter(Boolean).join(', '),
    phone: b?.phone ?? null,
    sanitaryAuthorization: b?.sanitary_authorization ?? null,
    technicalDirector: director,
    logo: pharmacyLogo(db)
  }
}

// ---------- Carrito ----------

interface LineProduct {
  product_id: string
  name: string
  sale_condition: 'libre' | 'receta' | 'controlado'
  tax_affectation: TaxAffectation
  base_unit_name: string
  unit_name: string
  factor: number
  price_cents: number
  active: number
  unit_active: number
}

function lineProduct(db: Db, l: SaleLineInput, i: number): LineProduct {
  const r = db.$client
    .prepare(
      `SELECT p.id AS product_id, p.name, p.sale_condition, p.tax_affectation, p.base_unit_name, p.active,
              u.name AS unit_name, u.factor, u.price_cents, u.active AS unit_active
       FROM products p JOIN product_units u ON u.product_id = p.id AND u.id = ? AND u.deleted_at IS NULL
       WHERE p.id = ? AND p.deleted_at IS NULL`
    )
    .get(l.unitId, l.productId) as LineProduct | undefined
  if (!r) throw new AppError('NO_ENCONTRADO', `Línea ${i + 1}: el producto o su unidad no existe.`)
  return r
}

interface Computed {
  products: LineProduct[]
  totals: ReturnType<typeof computeSale>
  discountBp: number
}

function compute(db: Db, lines: SaleLineInput[], globalDiscountCents: number): Computed {
  const products = lines.map((l, i) => lineProduct(db, l, i))
  try {
    const totals = computeSale(
      lines.map((l, i) => ({
        unitPriceCents: products[i]!.price_cents,
        quantity: l.qtyUnits,
        lineDiscountCents: l.lineDiscountCents,
        affectation: products[i]!.tax_affectation
      })),
      globalDiscountCents,
      getSetting<number>(db, 'igv_rate_bp', 1800)
    )
    const discountBp = totals.grossCents > 0 ? Math.ceil((totals.discountCents * 10_000) / totals.grossCents) : 0
    return { products, totals, discountBp }
  } catch (e) {
    if (e instanceof MoneyError) throw new AppError('VALIDACION', e.message.charAt(0).toUpperCase() + e.message.slice(1) + '.')
    throw e
  }
}

export function previewCart(db: Db, session: Session, input: CartPreviewInput, today = limaDate()): CartPreview {
  if (input.lines.length === 0) {
    return {
      lines: [], grossCents: 0, discountCents: 0, opGravadasCents: 0, opExoneradasCents: 0, opInafectasCents: 0, igvCents: 0, totalCents: 0,
      discountBp: 0, maxDiscountBp: session.maxDiscountBp, needsDiscountApproval: false, needsPrescription: false, needsControlledApproval: false,
      controlledProductIds: [], requiresCustomerId: false
    }
  }
  const { products, totals, discountBp } = compute(db, input.lines, input.globalDiscountCents)
  // Stock por producto ya pedido en líneas anteriores (el mismo producto puede ir en varias líneas).
  const used = new Map<string, number>()
  const lines: CartLineView[] = input.lines.map((l, i) => {
    const p = products[i]!
    const lots = productLots(db, session.branchId, l.productId, today).filter((x) => !x.expired && x.qtyBase > 0)
    const available = lots.reduce((s, x) => s + x.qtyBase, 0)
    const need = l.qtyUnits * p.factor
    const before = used.get(l.productId) ?? 0
    used.set(l.productId, before + need)
    let skip = before
    let pending = need
    const plan: { lotCode: string; expiryDate: string; qtyBase: number }[] = []
    for (const x of lots) {
      const free = Math.max(x.qtyBase - skip, 0)
      skip = Math.max(skip - x.qtyBase, 0)
      if (free === 0 || pending === 0) continue
      const take = Math.min(free, pending)
      plan.push({ lotCode: x.lotCode, expiryDate: x.expiryDate, qtyBase: take })
      pending -= take
    }
    return {
      productId: l.productId,
      productName: p.name,
      unitId: l.unitId,
      unitName: p.unit_name,
      unitFactor: p.factor,
      qtyUnits: l.qtyUnits,
      unitPriceCents: p.price_cents,
      lineDiscountCents: l.lineDiscountCents,
      totalCents: totals.lines[i]!.totalCents,
      saleCondition: p.sale_condition,
      lots: pending === 0 ? plan : null,
      availableBase: Math.max(available - before, 0)
    }
  })
  const controlled = [...new Set(products.filter((p) => p.sale_condition === 'controlado').map((p) => p.product_id))]
  return {
    lines,
    grossCents: totals.grossCents,
    discountCents: totals.discountCents,
    opGravadasCents: totals.opGravadasCents,
    opExoneradasCents: totals.opExoneradasCents,
    opInafectasCents: totals.opInafectasCents,
    igvCents: totals.igvCents,
    totalCents: totals.totalCents,
    discountBp,
    maxDiscountBp: session.maxDiscountBp,
    needsDiscountApproval: discountBp > session.maxDiscountBp,
    needsPrescription: products.some((p) => p.sale_condition !== 'libre'),
    needsControlledApproval: controlled.length > 0,
    controlledProductIds: controlled,
    requiresCustomerId: input.docType === 'boleta' && boletaRequiresCustomerId(totals.totalCents)
  }
}

// ---------- Clientes ----------

interface CustomerRow {
  id: string
  doc_type: CustomerDocType
  doc_number: string | null
  name: string
  address: string | null
  phone: string | null
  email: string | null
}
const toCustomer = (r: CustomerRow): Customer => ({
  id: r.id,
  docType: r.doc_type,
  docNumber: r.doc_number,
  name: r.name,
  address: r.address,
  phone: r.phone,
  email: r.email
})

export function searchCustomers(db: Db, q: string): Customer[] {
  const term = q.trim()
  if (!term) return []
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  return (
    db.$client
      .prepare(
        `SELECT * FROM customers WHERE deleted_at IS NULL AND (doc_number LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')
         ORDER BY CASE WHEN doc_number = ? THEN 0 ELSE 1 END, name COLLATE NOCASE LIMIT 20`
      )
      .all(like, like, term) as CustomerRow[]
  ).map(toCustomer)
}

export function getCustomer(db: Db, id: string): Customer {
  const r = db.$client.prepare('SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL').get(id) as CustomerRow | undefined
  if (!r) throw new AppError('NO_ENCONTRADO', 'El cliente no existe.')
  return toCustomer(r)
}

/** Crea el cliente o actualiza el existente con el mismo documento. Sin documento no se guarda (se usa solo en la venta). */
export function saveCustomer(db: Db, session: Session, input: CustomerInput, at: string): Customer | null {
  if (input.docType === 'SIN_DOC' || !input.docNumber) return null
  const sql = db.$client
  const existing = sql.prepare('SELECT id FROM customers WHERE doc_type = ? AND doc_number = ?').get(input.docType, input.docNumber) as
    | { id: string }
    | undefined
  // Sin clientes.editar no se toca el maestro: solo se enlaza un cliente existente (la venta guarda su propia copia).
  if (!session.permissions.has('clientes.editar')) return existing ? getCustomer(db, existing.id) : null
  const id = existing?.id ?? naturalId('customer', `${input.docType}|${input.docNumber}`)
  if (existing) {
    sql
      .prepare('UPDATE customers SET name = ?, address = ?, phone = ?, email = ?, deleted_at = NULL, updated_at = ? WHERE id = ?')
      .run(input.name, input.address, input.phone, input.email, at, id)
  } else {
    sql
      .prepare(
        `INSERT INTO customers (id, branch_id, created_at, updated_at, doc_type, doc_number, name, address, phone, email)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, at, at, input.docType, input.docNumber, input.name, input.address, input.phone, input.email)
  }
  writeAudit(db, { userId: session.userId, action: existing ? 'cliente.editar' : 'cliente.crear', entity: 'customers', entityId: id, after: input, at })
  return getCustomer(db, id)
}

// ---------- Series ----------

function nextNumber(db: Db, terminalId: string, docType: string): { series: string; number: number } {
  if (docType !== 'nota_venta' && (db.$client.prepare("SELECT value FROM local_meta WHERE key = 'series.verificar'").get() as { value: string } | undefined)?.value === '1') {
    throw new AppError('REGLA_NEGOCIO', 'Respaldo restaurado: un administrador debe confirmar el siguiente número de cada serie en Configuración > SUNAT antes de emitir comprobantes o notas de crédito.')
  }
  const row = db.$client
    .prepare(
      `UPDATE document_series SET next_number = next_number + 1, updated_at = ?
       WHERE id = (SELECT id FROM document_series WHERE terminal_id = ? AND doc_type = ? AND active = 1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1)
       RETURNING series, next_number - 1 AS number`
    )
    .get(new Date().toISOString(), terminalId, docType) as { series: string; number: number } | undefined
  if (!row) throw new AppError('REGLA_NEGOCIO', `Esta computadora no tiene serie para ${docType.replace(/_/g, ' ')}. Configúrela en Configuración.`)
  return row
}

const SUNAT_DOC_CODE: Record<string, string> = { factura: '01', boleta: '03', nota_credito: '07' }

function queueEinvoice(db: Db, sale: { id: string; docType: string; series: string; number: number; issueDate: string; branchId: string }, content: unknown, at: string, original?: { provider: string; environment: string }): string {
  const ruc = getSetting<string>(db, 'ruc', '')
  const mode = getSetting<string>(db, 'sunat_modo', 'simulado')
  const id = newId()
  db.$client
    .prepare(
      `INSERT INTO einvoice_documents (id, branch_id, created_at, updated_at, sale_id, doc_key, content_hash, status, channel, provider, environment, attempts, next_attempt_at, deadline_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pendiente', 'individual', ?, ?, 0, ?, ?)`
    )
    .run(
      id,
      sale.branchId,
      at,
      at,
      sale.id,
      `${ruc}-${SUNAT_DOC_CODE[sale.docType]}-${sale.series}-${sale.number}`,
      createHash('sha256').update(canonicalJson(content)).digest('hex'),
      original?.provider ?? (mode === 'simulado' ? 'simulado' : 'sunat'),
      original?.environment ?? (mode === 'sunat_produccion' ? 'produccion' : 'beta'),
      at,
      // Plazo de envío configurable (por defecto 3 días calendario): ver PENDIENTES_NORMATIVOS.md.
      // Fin del día de Lima (UTC−5) guardado en UTC, comparable como texto con el resto de fechas ISO.
      new Date(`${addDays(sale.issueDate, getSetting<number>(db, 'sunat_plazo_dias', 3))}T23:59:59.999-05:00`).toISOString()
    )
  return id
}

/**
 * Huella del contenido completo de una venta (comprobante, cliente, líneas, descuentos, pagos con recibido y referencia,
 * y receta) para detectar un opId reutilizado con otros datos.
 */
interface Fingerprint {
  docType: string
  customer: [string | null, string | null, string | null, string | null]
  lines: [string, string, number, number][]
  globalDiscountCents: number
  payments: [string, number, number | null, string | null][]
  prescription: (string | null)[] | null
}

const rxTuple = (r: Record<string, string | null> | null | undefined): (string | null)[] | null =>
  r ? [r.doctorName, r.doctorCmp, r.patientName, r.patientDocNumber, r.prescriptionDate, r.specialPrescriptionNumber, r.notes].map((v) => v?.trim() || null) : null

function inputFingerprint(db: Db, i: SaleInput): string {
  const c = i.customer ?? (i.customerId ? getCustomer(db, i.customerId) : null)
  const f: Fingerprint = {
    docType: i.docType,
    customer: [c?.docType ?? null, c?.docNumber ?? null, c?.name ?? null, c?.address ?? null],
    lines: i.lines.map((l) => [l.productId, l.unitId, l.qtyUnits, l.lineDiscountCents]),
    globalDiscountCents: i.globalDiscountCents,
    payments: i.payments.map((p) => [p.method, p.amountCents, p.method === 'efectivo' ? (p.receivedCents ?? p.amountCents) : null, p.reference]),
    prescription: rxTuple(i.prescription as unknown as Record<string, string | null> | null)
  }
  return canonicalJson(f)
}

function saleFingerprint(db: Db, saleId: string): string {
  const sql = db.$client
  const s = sql
    .prepare('SELECT doc_type, customer_doc_type, customer_doc_number, customer_name, customer_address FROM sales WHERE id = ?')
    .get(saleId) as { doc_type: string; customer_doc_type: string | null; customer_doc_number: string | null; customer_name: string | null; customer_address: string | null }
  const items = sql
    .prepare('SELECT product_id, unit_id, qty_units, line_discount_cents, global_discount_cents FROM sale_items WHERE sale_id = ? ORDER BY line_no')
    .all(saleId) as { product_id: string; unit_id: string; qty_units: number; line_discount_cents: number; global_discount_cents: number }[]
  const pays = sql
    .prepare('SELECT method, amount_cents, received_cents, reference FROM sale_payments WHERE sale_id = ? ORDER BY rowid')
    .all(saleId) as { method: string; amount_cents: number; received_cents: number | null; reference: string | null }[]
  const rx = sql
    .prepare(
      `SELECT doctor_name AS doctorName, doctor_cmp AS doctorCmp, patient_name AS patientName, patient_doc_number AS patientDocNumber,
              prescription_date AS prescriptionDate, special_prescription_number AS specialPrescriptionNumber, notes FROM prescriptions WHERE sale_id = ?`
    )
    .get(saleId) as Record<string, string | null> | undefined
  const f: Fingerprint = {
    docType: s.doc_type,
    customer: [s.customer_doc_type, s.customer_doc_number, s.customer_name, s.customer_address],
    lines: items.map((l) => [l.product_id, l.unit_id, l.qty_units, l.line_discount_cents]),
    globalDiscountCents: items.reduce((t, l) => t + l.global_discount_cents, 0),
    payments: pays.map((p) => [p.method, p.amount_cents, p.method === 'efectivo' ? p.received_cents : null, p.reference]),
    prescription: rxTuple(rx)
  }
  return canonicalJson(f)
}

/** Quién puede ver una venta: su vendedor o quien tiene caja.ver_todas. */
export interface SaleViewer {
  userId: string
  all: boolean
}

export function assertCanView(db: Db, branchId: string, saleId: string, viewer: SaleViewer): void {
  if (viewer.all) return
  const r = db.$client.prepare('SELECT user_id FROM sales WHERE id = ? AND branch_id = ?').get(saleId, branchId) as { user_id: string } | undefined
  if (r && r.user_id !== viewer.userId) throw new AppError('SIN_PERMISO', 'Solo puede ver sus propias ventas.')
}

// ---------- Registrar venta ----------

export function registerSale(db: Db, session: Session, input: SaleInput, now = Date.now()): string {
  const at = new Date(now).toISOString()
  const today = limaDate(new Date(now))
  const sql = db.$client
  if (!session.terminalId) throw new AppError('REGLA_NEGOCIO', 'Esta computadora no está registrada como caja.')
  const terminalId = session.terminalId
  return sql.transaction(() => {
    // Reintento de la misma operación (doble clic, corte de red de la pantalla): devuelve la venta ya registrada.
    const dup = sql.prepare('SELECT id FROM sales WHERE op_id = ? AND user_id = ?').get(input.opId, session.userId) as { id: string } | undefined
    if (dup) {
      if (saleFingerprint(db, dup.id) !== inputFingerprint(db, input)) {
        throw new AppError('CONFLICTO', 'Esta venta ya se registró con otros datos. Revise "Ventas de hoy" antes de cobrar de nuevo.')
      }
      return dup.id
    }
    const cash = requireCash(db, session)

    const { products, totals, discountBp } = compute(db, input.lines, input.globalDiscountCents)
    products.forEach((p, i) => {
      if (!p.active || !p.unit_active) throw new AppError('REGLA_NEGOCIO', `Línea ${i + 1}: ${p.name} está desactivado.`)
      if (p.price_cents <= 0) throw new AppError('REGLA_NEGOCIO', `${p.name} no tiene precio de venta. Pida a un encargado que lo complete.`)
    })
    if (totals.totalCents <= 0) throw new AppError('VALIDACION', 'El total de la venta debe ser mayor a cero.')

    // Descuento sobre el límite del rol: aprobación sellada a líneas + descuentos.
    let discountApprover: string | null = null
    if (discountBp > session.maxDiscountBp) {
      if (!input.discountApprovalId) throw new AppError('REGLA_NEGOCIO', 'El descuento supera su límite: pida autorización con PIN.')
      discountApprover = consumeApproval(
        db,
        { approvalId: input.discountApprovalId, action: 'venta.descuento', payload: discountApprovalPayload(input), requestedBy: session.userId, consumedRef: `sale_discount:${input.opId}` },
        now
      ).approverId
    }

    // Cliente
    let customer: { id: string | null; docType: CustomerDocType | null; docNumber: string | null; name: string | null; address: string | null } = {
      id: null, docType: null, docNumber: null, name: null, address: null
    }
    if (input.customer) {
      const saved = saveCustomer(db, session, input.customer, at) // respeta clientes.editar
      customer = { id: saved?.id ?? null, docType: input.customer.docType, docNumber: input.customer.docNumber, name: input.customer.name, address: input.customer.address }
    } else if (input.customerId) {
      const c = getCustomer(db, input.customerId)
      customer = { id: c.id, docType: c.docType, docNumber: c.docNumber, name: c.name, address: c.address }
    }
    if (input.docType === 'factura' && customer.docType !== 'RUC') throw new AppError('REGLA_NEGOCIO', 'La factura exige el RUC del cliente.')
    if (input.docType === 'factura' && !customer.address) throw new AppError('REGLA_NEGOCIO', 'La factura exige la dirección del cliente.')
    if (input.docType === 'boleta' && boletaRequiresCustomerId(totals.totalCents) && (!customer.docType || customer.docType === 'SIN_DOC')) {
      throw new AppError('REGLA_NEGOCIO', 'Boleta mayor a S/ 700: ingrese el DNI o carné de extranjería del cliente.')
    }

    // Receta y controlados
    const needsRx = products.some((p) => p.sale_condition !== 'libre')
    const controlledIds = [...new Set(products.filter((p) => p.sale_condition === 'controlado').map((p) => p.product_id))]
    if (needsRx && !input.prescription) throw new AppError('REGLA_NEGOCIO', 'Hay productos que requieren receta: complete los datos de la receta.')
    if (input.prescription && input.prescription.prescriptionDate > today) throw new AppError('VALIDACION', 'La fecha de la receta no puede ser futura.')
    let controlledApprover: string | null = null
    if (controlledIds.length > 0) {
      if (!input.prescription?.specialPrescriptionNumber) throw new AppError('REGLA_NEGOCIO', 'Los productos controlados exigen el N.° de receta especial.')
      if (!input.controlledApprovalId) throw new AppError('REGLA_NEGOCIO', 'Los productos controlados requieren la aprobación del Químico Farmacéutico.')
      controlledApprover = consumeApproval(
        db,
        {
          approvalId: input.controlledApprovalId,
          action: 'venta.controlado',
          payload: controlledApprovalPayload(input, controlledIds),
          requestedBy: session.userId,
          consumedRef: `sale_controlled:${input.opId}`
        },
        now
      ).approverId
    }

    // Pagos: los no efectivo no pueden superar el total; el efectivo recibido cubre su parte y genera el vuelto.
    if (input.payments.filter((p) => p.method === 'efectivo').length > 1) throw new AppError('VALIDACION', 'Registre el efectivo en una sola línea de pago.')
    const paySum = input.payments.reduce((s, p) => s + p.amountCents, 0)
    if (paySum !== totals.totalCents) throw new AppError('VALIDACION', 'Los pagos no suman el total de la venta.')
    let change = 0
    for (const p of input.payments) {
      if (p.method === 'efectivo') {
        const received = p.receivedCents ?? p.amountCents
        if (received < p.amountCents) throw new AppError('VALIDACION', 'El efectivo recibido no alcanza.')
        change += received - p.amountCents
      } else if (p.receivedCents !== null && p.receivedCents !== p.amountCents) {
        throw new AppError('VALIDACION', 'Solo el pago en efectivo puede tener vuelto.')
      }
    }

    // Comprobante
    const { series, number } = nextNumber(db, terminalId, input.docType)
    const saleId = newId()
    sql
      .prepare(
        `INSERT INTO sales (id, branch_id, created_at, updated_at, terminal_id, cash_session_id, doc_type, series, number, issued_at, issue_date,
           customer_id, customer_doc_type, customer_doc_number, customer_name, customer_address, currency, gross_cents, discount_cents,
           op_gravadas_cents, op_exoneradas_cents, op_inafectas_cents, igv_cents, total_cents, igv_rate_bp, paid_cents, change_cents, user_id,
           approval_id, op_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PEN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(saleId, session.branchId, at, at, terminalId, cash.id, input.docType, series, number, at, today, customer.id, customer.docType,
        customer.docNumber, customer.name, customer.address, totals.grossCents, totals.discountCents, totals.opGravadasCents,
        totals.opExoneradasCents, totals.opInafectasCents, totals.igvCents, totals.totalCents, totals.igvRateBp, totals.totalCents + change,
        change, session.userId, input.discountApprovalId && discountApprover ? input.discountApprovalId : null, input.opId)

    let prescriptionId: string | null = null
    if (input.prescription) {
      prescriptionId = newId()
      const rx = input.prescription
      sql
        .prepare(
          `INSERT INTO prescriptions (id, branch_id, created_at, updated_at, sale_id, doctor_name, doctor_cmp, patient_name, patient_doc_number,
             prescription_date, special_prescription_number, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(prescriptionId, session.branchId, at, at, saleId, rx.doctorName, rx.doctorCmp, rx.patientName, rx.patientDocNumber, rx.prescriptionDate,
          rx.specialPrescriptionNumber, rx.notes)
    }

    const itemStmt = sql.prepare(
      `INSERT INTO sale_items (id, branch_id, created_at, updated_at, sale_id, line_no, product_id, unit_id, product_name, unit_name, unit_factor,
         qty_units, qty_base, unit_price_cents, line_discount_cents, global_discount_cents, base_cents, igv_cents, total_cents, tax_affectation,
         sunat_affectation_code, igv_rate_bp, sale_condition) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const lotStmt = sql.prepare(
      'INSERT INTO sale_item_lots (id, branch_id, created_at, updated_at, sale_item_id, lot_id, qty_base, movement_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const costStmt = sql.prepare(
      'INSERT INTO sale_item_costs (id, branch_id, created_at, updated_at, sale_item_id, cost_micro_provisional) VALUES (?, ?, ?, ?, ?, ?)'
    )
    const ctrlStmt = sql.prepare(
      `INSERT INTO controlled_records (id, branch_id, created_at, updated_at, sale_id, sale_item_id, prescription_id, product_id, lot_id, qty_base,
         approved_by, approval_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    input.lines.forEach((l, i) => {
      const p = products[i]!
      const r = totals.lines[i]!
      const qtyBase = l.qtyUnits * p.factor
      const itemId = newId()
      itemStmt.run(itemId, session.branchId, at, at, saleId, i + 1, l.productId, l.unitId, p.name, p.unit_name, p.factor, l.qtyUnits, qtyBase,
        p.price_cents, r.lineDiscountCents, r.globalDiscountCents, r.baseCents, r.igvCents, r.totalCents, r.affectation, r.sunatAffectationCode,
        r.igvRateBp, p.sale_condition)
      // FEFO: nunca lotes vencidos (fecha de Lima). Se asigna después de las líneas anteriores (mismo producto en varias líneas).
      let cost: bigint | null = 0n
      for (const a of allocateFefo(db, session.branchId, l.productId, qtyBase, today)) {
        const posted = postMovement(db, {
          branchId: session.branchId,
          productId: l.productId,
          lotId: a.lotId,
          type: 'venta',
          qtyBase: -a.qtyBase,
          unitCostMicro: null,
          userId: session.userId,
          terminalId,
          refType: 'sale',
          refId: saleId,
          opId: input.opId,
          at
        })
        lotStmt.run(newId(), session.branchId, at, at, itemId, a.lotId, a.qtyBase, posted.id)
        cost = cost === null || posted.unitCostMicro === null ? null : cost + BigInt(posted.unitCostMicro) * BigInt(a.qtyBase)
        if (p.sale_condition === 'controlado') {
          ctrlStmt.run(newId(), session.branchId, at, at, saleId, itemId, prescriptionId, l.productId, a.lotId, a.qtyBase, controlledApprover,
            input.controlledApprovalId, at)
        }
      }
      costStmt.run(newId(), session.branchId, at, at, itemId, cost === null ? null : Number(cost))
    })

    const payStmt = sql.prepare(
      'INSERT INTO sale_payments (id, branch_id, created_at, updated_at, sale_id, method, amount_cents, received_cents, reference) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    for (const p of input.payments) {
      payStmt.run(newId(), session.branchId, at, at, saleId, p.method, p.amountCents, p.method === 'efectivo' ? (p.receivedCents ?? p.amountCents) : null, p.reference)
    }

    if (input.docType !== 'nota_venta') {
      queueEinvoice(db, { id: saleId, docType: input.docType, series, number, issueDate: today, branchId: session.branchId }, { input, totals, series, number, today }, at)
    }
    writeAudit(db, {
      userId: session.userId,
      action: 'venta.registrar',
      entity: 'sales',
      entityId: saleId,
      after: { doc: `${series}-${number}`, totalCents: totals.totalCents, discountBp, discountApprover, controlledApprover, lines: input.lines.length },
      at
    })
    return saleId
  })()
}

// ---------- Anular ----------

export function voidSale(db: Db, session: Session, input: SaleVoidInput, now = Date.now()): void {
  const at = new Date(now).toISOString()
  const today = limaDate(new Date(now))
  const sql = db.$client
  if (!session.terminalId) throw new AppError('REGLA_NEGOCIO', 'Esta computadora no está registrada como caja.')
  const terminalId = session.terminalId
  sql.transaction(() => {
    const s = sql
      .prepare('SELECT * FROM sales WHERE id = ? AND branch_id = ? AND deleted_at IS NULL')
      .get(input.saleId, session.branchId) as Record<string, string | number | null> | undefined
    if (!s) throw new AppError('NO_ENCONTRADO', 'La venta no existe.')
    if (s.doc_type === 'nota_credito') throw new AppError('REGLA_NEGOCIO', 'Una nota de crédito no se anula.')
    if (sql.prepare('SELECT 1 FROM sale_voids WHERE sale_id = ?').get(s.id)) throw new AppError('REGLA_NEGOCIO', 'La venta ya está anulada.')
    if (sql.prepare('SELECT 1 FROM sale_returns WHERE sale_id = ? AND deleted_at IS NULL').get(s.id)) {
      throw new AppError('REGLA_NEGOCIO', 'La venta tiene devoluciones registradas: no se puede anular completa.')
    }
    const cash = requireCash(db, session)
    const approval = consumeApproval(
      db,
      { approvalId: input.approvalId, action: 'venta.anular', payload: saleVoidApprovalPayload(input), requestedBy: session.userId, consumedRef: `sale_void:${s.id}` },
      now
    )

    // El stock vuelve al lote original, al mismo costo con que salió (el promedio no cambia).
    const lots = sql
      .prepare(
        `SELECT sil.lot_id, sil.qty_base, si.product_id, mc.unit_cost_micro_provisional AS cost
         FROM sale_item_lots sil JOIN sale_items si ON si.id = sil.sale_item_id
         LEFT JOIN movement_costs mc ON mc.movement_id = sil.movement_id
         WHERE si.sale_id = ? AND sil.deleted_at IS NULL`
      )
      .all(s.id) as { lot_id: string; qty_base: number; product_id: string; cost: number | null }[]
    for (const l of lots) {
      postMovement(db, {
        branchId: session.branchId,
        productId: l.product_id,
        lotId: l.lot_id,
        type: 'anulacion_venta',
        qtyBase: l.qty_base,
        unitCostMicro: l.cost,
        userId: session.userId,
        terminalId,
        approvalId: input.approvalId,
        reason: input.reason.trim(),
        refType: 'sale_void',
        refId: s.id as string,
        at
      })
    }

    // Comprobante electrónico: se emite una nota de crédito (motivo 01, anulación de la operación).
    let creditNoteId: string | null = null
    if (s.doc_type === 'boleta' || s.doc_type === 'factura') {
      const original = sql.prepare('SELECT provider, environment FROM einvoice_documents WHERE sale_id = ?').get(s.id) as { provider: string; environment: string } | undefined
      if (!original) throw new AppError('REGLA_NEGOCIO', 'No se encontró el ambiente del comprobante original.')
      creditNoteId = newId()
      const { series, number } = nextNumber(db, terminalId, s.doc_type === 'boleta' ? 'nota_credito_boleta' : 'nota_credito_factura')
      sql
        .prepare(
          `INSERT INTO sales (id, branch_id, created_at, updated_at, terminal_id, cash_session_id, doc_type, series, number, issued_at, issue_date,
             customer_id, customer_doc_type, customer_doc_number, customer_name, customer_address, currency, gross_cents, discount_cents,
             op_gravadas_cents, op_exoneradas_cents, op_inafectas_cents, igv_cents, total_cents, igv_rate_bp, paid_cents, change_cents, user_id,
             ref_sale_id, credit_note_reason_code, credit_note_reason, approval_id)
           SELECT ?, branch_id, ?, ?, ?, ?, 'nota_credito', ?, ?, ?, ?, customer_id, customer_doc_type, customer_doc_number, customer_name,
             customer_address, currency, gross_cents, discount_cents, op_gravadas_cents, op_exoneradas_cents, op_inafectas_cents, igv_cents,
             total_cents, igv_rate_bp, 0, 0, ?, id, '01', ?, ? FROM sales WHERE id = ?`
        )
        .run(creditNoteId, at, at, terminalId, cash.id, series, number, at, today, session.userId, input.reason.trim(), input.approvalId, s.id)
      sql
        .prepare(
          `INSERT INTO sale_items (id, branch_id, created_at, updated_at, sale_id, line_no, product_id, unit_id, product_name, unit_name, unit_factor,
             qty_units, qty_base, unit_price_cents, line_discount_cents, global_discount_cents, base_cents, igv_cents, total_cents, tax_affectation,
             sunat_affectation_code, igv_rate_bp, sale_condition)
           SELECT lower(hex(randomblob(16))), branch_id, ?, ?, ?, line_no, product_id, unit_id, product_name, unit_name, unit_factor, qty_units, qty_base,
             unit_price_cents, line_discount_cents, global_discount_cents, base_cents, igv_cents, total_cents, tax_affectation, sunat_affectation_code,
             igv_rate_bp, sale_condition FROM sale_items WHERE sale_id = ?`
        )
        .run(at, at, creditNoteId, s.id)
      queueEinvoice(db, { id: creditNoteId, docType: 'nota_credito', series, number, issueDate: today, branchId: session.branchId }, { ref: s.id, reason: input.reason }, at, original)
    }

    sql
      .prepare(
        `INSERT INTO sale_voids (id, branch_id, created_at, updated_at, sale_id, reason, user_id, approval_id, terminal_id, cash_session_id,
           refund_cents, refund_method, credit_note_sale_id, voided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(newId(), session.branchId, at, at, s.id, input.reason.trim(), session.userId, input.approvalId, terminalId, cash.id, s.total_cents,
        // La devolución replica los medios y montos originales (sale_payments); el arqueo de caja (fase 7) los toma de ahí.
        'mismos_medios', creditNoteId, at)
    writeAudit(db, {
      userId: session.userId,
      action: 'venta.anular',
      entity: 'sales',
      entityId: s.id as string,
      after: { reason: input.reason.trim(), approverId: approval.approverId, approvalStatus: approval.status, creditNoteId },
      at
    })
  })()
}

// ---------- Lectura ----------

const docLabel = (docType: string, series: string, number: number) =>
  `${docType === 'nota_credito' ? 'Nota de crédito' : (SALE_DOC_TYPES[docType as SaleDocType] ?? docType)} ${series}-${String(number).padStart(8, '0')}`

export function getSale(db: Db, branchId: string, id: string): SaleDetail {
  const sql = db.$client
  const s = sql
    .prepare(
      `SELECT s.*, p.full_name AS user_name, v.reason AS void_reason, e.status AS ei_status, e.qr_text, e.hash,
              r.doc_type AS ref_type, r.series AS ref_series, r.number AS ref_number
       FROM sales s JOIN profiles p ON p.id = s.user_id LEFT JOIN sale_voids v ON v.sale_id = s.id
       LEFT JOIN einvoice_documents e ON e.sale_id = s.id LEFT JOIN sales r ON r.id = s.ref_sale_id
       WHERE s.id = ? AND s.branch_id = ? AND s.deleted_at IS NULL`
    )
    .get(id, branchId) as Record<string, string | number | null> | undefined
  if (!s) throw new AppError('NO_ENCONTRADO', 'La venta no existe.')
  const items = sql.prepare('SELECT * FROM sale_items WHERE sale_id = ? AND deleted_at IS NULL ORDER BY line_no').all(id) as Record<string, string | number>[]
  const lotRows = sql
    .prepare(
      `SELECT sil.sale_item_id, l.lot_code, l.expiry_date, sil.qty_base FROM sale_item_lots sil JOIN lots l ON l.id = sil.lot_id
       JOIN sale_items si ON si.id = sil.sale_item_id WHERE si.sale_id = ? ORDER BY l.expiry_date`
    )
    .all(id) as { sale_item_id: string; lot_code: string; expiry_date: string; qty_base: number }[]
  const payments = sql
    .prepare('SELECT method, amount_cents, reference FROM sale_payments WHERE sale_id = ? AND deleted_at IS NULL ORDER BY rowid')
    .all(id) as { method: SalePaymentMethod; amount_cents: number; reference: string | null }[]
  const docType = s.doc_type as SaleDetail['docType']
  const qrText =
    docType === 'nota_venta'
      ? null
      : (s.qr_text as string | null) ??
        sunatQrText({
          ruc: getSetting<string>(db, 'ruc', ''),
          docType,
          series: s.series as string,
          number: s.number as number,
          igvCents: s.igv_cents as number,
          totalCents: s.total_cents as number,
          issueDate: s.issue_date as string,
          customerDocType: s.customer_doc_type as CustomerDocType | null,
          customerDocNumber: s.customer_doc_number as string | null,
          hash: s.hash as string | null
        })
  return {
    id,
    docType,
    docLabel: docLabel(docType, s.series as string, s.number as number),
    series: s.series as string,
    number: s.number as number,
    issuedAt: s.issued_at as string,
    issueDate: s.issue_date as string,
    customerDocType: s.customer_doc_type as CustomerDocType | null,
    customerDocNumber: s.customer_doc_number as string | null,
    customerName: s.customer_name as string | null,
    customerAddress: s.customer_address as string | null,
    grossCents: s.gross_cents as number,
    discountCents: s.discount_cents as number,
    opGravadasCents: s.op_gravadas_cents as number,
    opExoneradasCents: s.op_exoneradas_cents as number,
    opInafectasCents: s.op_inafectas_cents as number,
    igvCents: s.igv_cents as number,
    totalCents: s.total_cents as number,
    igvRateBp: s.igv_rate_bp as number,
    paidCents: s.paid_cents as number,
    changeCents: s.change_cents as number,
    payments: payments.map((p) => ({ method: p.method, amountCents: p.amount_cents, reference: p.reference })),
    lines: items.map((it) => ({
      lineNo: it.line_no as number,
      productName: it.product_name as string,
      unitName: it.unit_name as string,
      qtyUnits: it.qty_units as number,
      unitPriceCents: it.unit_price_cents as number,
      discountCents: (it.line_discount_cents as number) + (it.global_discount_cents as number),
      totalCents: it.total_cents as number,
      baseCents: it.base_cents as number,
      igvCents: it.igv_cents as number,
      sunatAffectationCode: it.sunat_affectation_code as string,
      lots: lotRows.filter((r) => r.sale_item_id === it.id).map((r) => ({ lotCode: r.lot_code, expiryDate: r.expiry_date, qtyBase: r.qty_base }))
    })),
    userName: s.user_name as string,
    voided: s.void_reason !== null,
    voidReason: s.void_reason as string | null,
    einvoiceStatus: s.ei_status as string | null,
    qrText,
    refSaleLabel: s.ref_type ? docLabel(s.ref_type as string, s.ref_series as string, s.ref_number as number) : null
  }
}

export function listSales(db: Db, branchId: string, date: string, userId: string | null): SaleListItem[] {
  const rows = db.$client
    .prepare(
      `SELECT s.id, s.doc_type, s.series, s.number, s.issued_at, s.customer_name, s.total_cents, p.full_name AS user_name,
              (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id) AS voided, e.status AS ei_status
       FROM sales s JOIN profiles p ON p.id = s.user_id LEFT JOIN einvoice_documents e ON e.sale_id = s.id
       WHERE s.branch_id = ? AND s.issue_date = ? AND s.deleted_at IS NULL AND (? IS NULL OR s.user_id = ?)
       ORDER BY s.issued_at DESC LIMIT 500`
    )
    .all(branchId, date, userId, userId) as {
    id: string
    doc_type: string
    series: string
    number: number
    issued_at: string
    customer_name: string | null
    total_cents: number
    user_name: string
    voided: number | null
    ei_status: string | null
  }[]
  return rows.map((r) => ({
    id: r.id,
    docLabel: docLabel(r.doc_type, r.series, r.number),
    issuedAt: r.issued_at,
    customerName: r.customer_name,
    totalCents: r.total_cents,
    userName: r.user_name,
    voided: r.voided === 1,
    einvoiceStatus: r.ei_status
  }))
}

// ---------- Ventas en espera ----------

export function listHeld(db: Db, session: Session): HeldSale[] {
  return (
    db.$client
      .prepare('SELECT id, label, payload, created_at FROM held_sales WHERE terminal_id = ? AND user_id = ? ORDER BY created_at')
      .all(session.terminalId ?? '', session.userId) as { id: string; label: string; payload: string; created_at: string }[]
  ).map((r) => ({ id: r.id, label: r.label, payload: JSON.parse(r.payload) as HeldSale['payload'], createdAt: r.created_at }))
}

export function holdSale(db: Db, session: Session, input: HeldSaleInput, now = Date.now()): HeldSale[] {
  if (!session.terminalId) throw new AppError('REGLA_NEGOCIO', 'Esta computadora no está registrada como caja.')
  const count = db.$client.prepare('SELECT COUNT(*) AS n FROM held_sales WHERE terminal_id = ? AND user_id = ?').get(session.terminalId, session.userId) as { n: number }
  if (count.n >= 10) throw new AppError('REGLA_NEGOCIO', 'Ya tiene 10 ventas en espera: retome o descarte alguna.')
  db.$client
    .prepare('INSERT INTO held_sales (id, terminal_id, user_id, label, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId(), session.terminalId, session.userId, input.label, JSON.stringify(input.payload), new Date(now).toISOString())
  return listHeld(db, session)
}

export function deleteHeld(db: Db, session: Session, id: string): HeldSale[] {
  db.$client.prepare('DELETE FROM held_sales WHERE id = ? AND terminal_id = ? AND user_id = ?').run(id, session.terminalId ?? '', session.userId)
  return listHeld(db, session)
}


export function seriesReview(db: Db): import('@shared/sales').SeriesReview {
  const rows = db.$client.prepare(`SELECT d.id, d.doc_type AS docType, d.series, d.next_number AS nextNumber,
    COALESCE(MAX(s.number), 0) AS lastNumber, MAX(s.issued_at) AS lastIssuedAt
    FROM document_series d LEFT JOIN sales s ON s.series = d.series
      AND s.doc_type = CASE WHEN d.doc_type LIKE 'nota_credito_%' THEN 'nota_credito' ELSE d.doc_type END
    WHERE d.deleted_at IS NULL AND d.doc_type != 'nota_venta' GROUP BY d.id ORDER BY d.series`).all() as import('@shared/sales').SeriesReview['series']
  return { required: (db.$client.prepare("SELECT value FROM local_meta WHERE key = 'series.verificar'").get() as { value: string } | undefined)?.value === '1', series: rows }
}

export function confirmSeries(db: Db, session: Session, values: { id: string; nextNumber: number }[]): import('@shared/sales').SeriesReview {
  return db.$client.transaction(() => {
    const before = seriesReview(db)
    if (values.length !== before.series.length || new Set(values.map(v => v.id)).size !== values.length) throw new AppError('VALIDACION', 'Confirme todas las series.')
    const at = new Date().toISOString()
    for (const row of before.series) {
      const value = values.find(v => v.id === row.id)
      if (!value || !Number.isSafeInteger(value.nextNumber) || value.nextNumber < row.lastNumber + 1) throw new AppError('VALIDACION', `El siguiente número de ${row.series} debe ser al menos ${row.lastNumber + 1}.`)
      db.$client.prepare('UPDATE document_series SET next_number = ?, updated_at = ? WHERE id = ?').run(value.nextNumber, at, row.id)
    }
    db.$client.prepare("DELETE FROM local_meta WHERE key = 'series.verificar'").run()
    writeAudit(db, { userId: session.userId, action: 'series.confirmar', entity: 'document_series', entityId: 'restauracion', before, after: values, at })
    return seriesReview(db)
  })()
}
