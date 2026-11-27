import { z } from 'zod'
import { isValidIsoDate } from './dates'
import { isValidRuc } from './validators'

const id = z.string().min(1).max(64)
const isoDate = z.string().refine(isValidIsoDate, 'Fecha inválida')
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null))
const cents = z.number().int().min(0).max(1_000_000_000)

// ---------- Proveedores ----------

export const supplierInputSchema = z.object({
  ruc: z.string().trim().refine(isValidRuc, 'RUC inválido (11 dígitos con dígito verificador correcto)'),
  businessName: z.string().trim().min(2, 'Ingrese la razón social').max(200),
  tradeName: optText(200),
  contactName: optText(120),
  phone: optText(40),
  email: optText(120).refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Correo inválido'),
  address: optText(250),
  paymentTermsDays: z.number().int().min(0).max(365),
  notes: optText(500),
  active: z.boolean()
})
export type SupplierInput = z.infer<typeof supplierInputSchema>

export interface Supplier extends SupplierInput {
  id: string
  /** Deuda pendiente en la sucursal; null si la sesión no gestiona cuentas por pagar. */
  pendingCents: number | null
}

// ---------- Compras ----------

export const PURCHASE_DOC_TYPES = { factura: 'Factura', boleta: 'Boleta', guia: 'Guía de remisión' } as const
export type PurchaseDocType = keyof typeof PURCHASE_DOC_TYPES

export const purchaseItemInputSchema = z
  .object({
    productId: id,
    unitId: id,
    qtyUnits: z.number().int().min(1, 'Cantidad mínima 1').max(1_000_000),
    bonusUnits: z.number().int().min(0).max(1_000_000),
    lotCode: z.string().trim().min(1, 'Ingrese el lote').max(40),
    expiryDate: isoDate,
    /** Costo por unidad de compra, con IGV. */
    unitCostCents: cents,
    discountCents: cents,
    /** Nuevo precio de venta para la unidad comprada (opcional; exige permiso de precios). */
    newSalePriceCents: cents.nullable()
  })
  .refine((l) => l.discountCents <= l.unitCostCents * l.qtyUnits, { message: 'El descuento supera el importe', path: ['discountCents'] })

export const purchaseInputSchema = z
  .object({
    supplierId: id,
    docType: z.enum(Object.keys(PURCHASE_DOC_TYPES) as [PurchaseDocType, ...PurchaseDocType[]]),
    docSeries: optText(10),
    docNumber: z.string().trim().min(1, 'Ingrese el número').max(20),
    issueDate: isoDate,
    paymentCondition: z.enum(['contado', 'credito']),
    dueDate: isoDate.nullable(),
    notes: optText(500),
    items: z.array(purchaseItemInputSchema).min(1, 'Agregue al menos un producto').max(300),
    /** true si el usuario ya vio y aceptó las advertencias de vencimiento corto. */
    acceptShortExpiry: z.boolean()
  })
  .refine((p) => p.paymentCondition === 'contado' || p.dueDate !== null, { message: 'Indique la fecha de vencimiento del crédito', path: ['dueDate'] })
  .refine((p) => p.dueDate === null || p.dueDate >= p.issueDate, { message: 'El vencimiento no puede ser anterior a la emisión', path: ['dueDate'] })
export type PurchaseInput = z.infer<typeof purchaseInputSchema>
export type PurchaseItemInput = z.infer<typeof purchaseItemInputSchema>

export const purchaseListQuerySchema = z.object({
  supplierId: id.nullable(),
  from: isoDate.nullable(),
  to: isoDate.nullable(),
  limit: z.number().int().min(1).max(500)
})
export type PurchaseListQuery = z.infer<typeof purchaseListQuerySchema>

export interface PurchaseSummary {
  id: string
  supplierName: string
  docLabel: string
  issueDate: string
  paymentCondition: 'contado' | 'credito'
  status: 'confirmada' | 'anulada'
  items: number
  totalCents: number | null
}

export interface PurchaseLine {
  lineNo: number
  productId: string
  productName: string
  unitName: string
  unitFactor: number
  qtyUnits: number
  bonusUnits: number
  qtyBase: number
  lotCode: string
  expiryDate: string
  unitCostCents?: number
  discountCents?: number
  lineTotalCents?: number
}

export interface PurchaseDetail extends PurchaseSummary {
  supplierId: string
  supplierRuc: string
  docType: PurchaseDocType
  docSeries: string | null
  docNumber: string
  dueDate: string | null
  notes: string | null
  userName: string
  subtotalCents: number | null
  igvCents: number | null
  lines: PurchaseLine[]
}

/** Advertencias que el usuario debe aceptar antes de confirmar (vencimiento corto). */
export interface ShortExpiryWarning {
  lineNo: number
  productName: string
  expiryDate: string
  months: number
}

export interface PurchasePreview {
  subtotalCents: number
  igvCents: number
  totalCents: number
  shortExpiry: ShortExpiryWarning[]
  minMonths: number
}

export const purchaseAnnulInputSchema = z.object({
  purchaseId: id,
  reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300),
  approvalId: id
})
export type PurchaseAnnulInput = z.infer<typeof purchaseAnnulInputSchema>
export const purchaseAnnulApprovalPayload = (i: Pick<PurchaseAnnulInput, 'purchaseId' | 'reason'>) => ({ purchaseId: i.purchaseId, reason: i.reason.trim() })

/** Datos para la pantalla de compra: costo previo y precio sugerido por margen de la categoría. */
export interface PurchaseProductInfo {
  productId: string
  name: string
  units: { id: string; name: string; factor: number; priceCents: number }[]
  marginBp: number
  lastCostCents?: number | null
  avgCostMicro?: number | null
}

/** Precio sugerido = costo × (1 + margen), redondeado a 10 céntimos hacia arriba. */
export function suggestedPriceCents(unitCostCents: number, marginBp: number): number {
  const raw = Math.ceil((unitCostCents * (10_000 + marginBp)) / 10_000)
  return Math.ceil(raw / 10) * 10
}

/** Meses completos entre dos fechas ISO (para la advertencia de vencimiento corto). */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number]
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number]
  let months = (ty - fy) * 12 + (tm - fm)
  if (td < fd) months -= 1
  return months
}

// ---------- Sugerencia de pedido ----------

export interface ReorderSuggestion {
  productId: string
  productName: string
  baseUnitName: string
  stockBase: number
  minStockBase: number
  soldLast30Base: number
  suggestedBase: number
  lastSupplierName: string | null
}

// ---------- Cuentas por pagar ----------

export interface Payable {
  id: string
  purchaseId: string
  supplierId: string
  supplierName: string
  docLabel: string
  issueDate: string
  dueDate: string | null
  totalCents: number
  paidCents: number
  balanceCents: number
  overdue: boolean
}

export const PAYMENT_METHODS = { efectivo: 'Efectivo', transferencia: 'Transferencia', yape: 'Yape', plin: 'Plin', cheque: 'Cheque', otro: 'Otro' } as const
export type PaymentMethod = keyof typeof PAYMENT_METHODS

export const payablePaymentInputSchema = z.object({
  opId: z.string().uuid(),
  payableId: id,
  amountCents: z.number().int().min(1, 'Ingrese el monto').max(1_000_000_000),
  method: z.enum(Object.keys(PAYMENT_METHODS) as [PaymentMethod, ...PaymentMethod[]]),
  reference: optText(80),
  paidAt: isoDate
})
export type PayablePaymentInput = z.infer<typeof payablePaymentInputSchema>

/** Sufijo interno que libera la clave única del documento al anular una compra (no se muestra al usuario). */
export const PURCHASE_ANNUL_MARK = '~anulada-'
