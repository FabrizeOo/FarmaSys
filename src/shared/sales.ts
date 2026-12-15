import { z } from 'zod'
import { isValidIsoDate } from './dates'
import { isValidCe, isValidDni, isValidRuc } from './validators'

const id = z.string().min(1).max(64)
const cents = z.number().int().min(0).max(100_000_000)
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null))

// ---------- Comprobantes y pagos ----------

export const SALE_DOC_TYPES = { boleta: 'Boleta', factura: 'Factura', nota_venta: 'Nota de venta' } as const
export type SaleDocType = keyof typeof SALE_DOC_TYPES
/** Tipos que se emiten a SUNAT (la nota de venta es interna). */
export const ELECTRONIC_DOC_TYPES: readonly string[] = ['boleta', 'factura', 'nota_credito']

export const SALE_PAYMENT_METHODS = { efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', tarjeta: 'Tarjeta', transferencia: 'Transferencia' } as const
export type SalePaymentMethod = keyof typeof SALE_PAYMENT_METHODS

export const CUSTOMER_DOC_TYPES = { DNI: 'DNI', CE: 'Carné de extranjería', RUC: 'RUC', PASAPORTE: 'Pasaporte', SIN_DOC: 'Sin documento' } as const
export type CustomerDocType = keyof typeof CUSTOMER_DOC_TYPES
/** Código SUNAT (catálogo 06) del tipo de documento del cliente. */
export const SUNAT_CUSTOMER_DOC_CODE: Record<CustomerDocType, string> = { DNI: '1', CE: '4', RUC: '6', PASAPORTE: '7', SIN_DOC: '0' }

export function isValidCustomerDoc(type: CustomerDocType, number: string | null): boolean {
  if (type === 'SIN_DOC') return number === null || number === ''
  if (!number) return false
  if (type === 'DNI') return isValidDni(number)
  if (type === 'CE') return isValidCe(number)
  if (type === 'RUC') return isValidRuc(number)
  return /^[A-Za-z0-9]{5,15}$/.test(number)
}

export const customerInputSchema = z
  .object({
    docType: z.enum(Object.keys(CUSTOMER_DOC_TYPES) as [CustomerDocType, ...CustomerDocType[]]),
    docNumber: optText(15),
    name: z.string().trim().min(2, 'Ingrese el nombre o razón social').max(200),
    address: optText(250),
    phone: optText(40),
    email: optText(120)
  })
  .refine((c) => isValidCustomerDoc(c.docType, c.docNumber), { message: 'Número de documento inválido', path: ['docNumber'] })
export type CustomerInput = z.infer<typeof customerInputSchema>

export interface Customer extends CustomerInput {
  id: string
}

// ---------- Receta ----------

export const prescriptionInputSchema = z.object({
  doctorName: z.string().trim().min(3, 'Ingrese el nombre del médico').max(150),
  doctorCmp: z.string().trim().regex(/^\d{3,6}$/, 'CMP inválido (solo números)'),
  patientName: z.string().trim().min(3, 'Ingrese el nombre del paciente').max(150),
  patientDocNumber: optText(15),
  prescriptionDate: z.string().refine(isValidIsoDate, 'Fecha inválida'),
  /** Obligatorio para controlados (receta especial). */
  specialPrescriptionNumber: optText(30),
  notes: optText(300)
})
export type PrescriptionInput = z.infer<typeof prescriptionInputSchema>

// ---------- Venta ----------

export const saleLineInputSchema = z.object({
  productId: id,
  unitId: id,
  qtyUnits: z.number().int().min(1).max(100_000),
  lineDiscountCents: cents
})
export type SaleLineInput = z.infer<typeof saleLineInputSchema>

export const salePaymentInputSchema = z.object({
  method: z.enum(Object.keys(SALE_PAYMENT_METHODS) as [SalePaymentMethod, ...SalePaymentMethod[]]),
  amountCents: z.number().int().min(1).max(100_000_000),
  /** Solo efectivo: lo que entregó el cliente (para el vuelto). */
  receivedCents: cents.nullable(),
  reference: optText(60)
})
export type SalePaymentInput = z.infer<typeof salePaymentInputSchema>

export const saleInputSchema = z.object({
  /** Id de operación generado por la pantalla: reintentar no duplica la venta. */
  opId: z.string().uuid(),
  docType: z.enum(Object.keys(SALE_DOC_TYPES) as [SaleDocType, ...SaleDocType[]]),
  customerId: id.nullable(),
  /** Cliente nuevo o editado en el momento (se guarda y se usa). */
  customer: customerInputSchema.nullable(),
  lines: z.array(saleLineInputSchema).min(1, 'Agregue al menos un producto').max(200),
  globalDiscountCents: cents,
  payments: z.array(salePaymentInputSchema).min(1, 'Indique el pago').max(6),
  prescription: prescriptionInputSchema.nullable(),
  /** Aprobación de descuento sobre el límite del rol. */
  discountApprovalId: id.nullable(),
  /** Aprobación del Químico Farmacéutico para controlados. */
  controlledApprovalId: id.nullable()
})
export type SaleInput = z.infer<typeof saleInputSchema>

/** Contenido que sella la aprobación de descuento: líneas, descuentos y total. */
export function discountApprovalPayload(i: Pick<SaleInput, 'lines' | 'globalDiscountCents'>) {
  return {
    lines: i.lines.map((l) => ({ productId: l.productId, unitId: l.unitId, qtyUnits: l.qtyUnits, lineDiscountCents: l.lineDiscountCents })),
    globalDiscountCents: i.globalDiscountCents
  }
}

/** Contenido que sella la aprobación de controlados: productos, cantidades y receta. */
export function controlledApprovalPayload(i: Pick<SaleInput, 'lines' | 'prescription'>, controlledProductIds: readonly string[]) {
  const set = new Set(controlledProductIds)
  return {
    lines: i.lines.filter((l) => set.has(l.productId)).map((l) => ({ productId: l.productId, unitId: l.unitId, qtyUnits: l.qtyUnits })),
    // La receta completa: cualquier cambio después de la aprobación invalida el PIN.
    prescription: i.prescription
      ? {
          doctorName: i.prescription.doctorName.trim(),
          doctorCmp: i.prescription.doctorCmp.trim(),
          patientName: i.prescription.patientName.trim(),
          patientDocNumber: i.prescription.patientDocNumber?.trim() || null,
          prescriptionDate: i.prescription.prescriptionDate,
          specialPrescriptionNumber: i.prescription.specialPrescriptionNumber?.trim() || null,
          notes: i.prescription.notes?.trim() || null
        }
      : null
  }
}

// ---------- Vista previa (cálculo en el main, la pantalla no decide precios) ----------

export interface CartLineView {
  productId: string
  productName: string
  unitId: string
  unitName: string
  unitFactor: number
  qtyUnits: number
  unitPriceCents: number
  lineDiscountCents: number
  totalCents: number
  saleCondition: 'libre' | 'receta' | 'controlado'
  /** Lotes FEFO que se usarán (null si no hay stock suficiente). */
  lots: { lotCode: string; expiryDate: string; qtyBase: number }[] | null
  availableBase: number
}

export interface CartPreview {
  lines: CartLineView[]
  grossCents: number
  discountCents: number
  opGravadasCents: number
  opExoneradasCents: number
  opInafectasCents: number
  igvCents: number
  totalCents: number
  /** Descuento total en puntos básicos sobre el bruto y el límite del rol. */
  discountBp: number
  maxDiscountBp: number
  needsDiscountApproval: boolean
  needsPrescription: boolean
  needsControlledApproval: boolean
  controlledProductIds: string[]
  /** Boleta sobre S/ 700: exige DNI/CE del cliente. */
  requiresCustomerId: boolean
}

export const cartPreviewInputSchema = z.object({
  docType: z.enum(Object.keys(SALE_DOC_TYPES) as [SaleDocType, ...SaleDocType[]]),
  lines: z.array(saleLineInputSchema).max(200),
  globalDiscountCents: cents
})
export type CartPreviewInput = z.infer<typeof cartPreviewInputSchema>

// ---------- Resultado / comprobante ----------

export interface SaleLineDetail {
  lineNo: number
  productName: string
  unitName: string
  qtyUnits: number
  unitPriceCents: number
  discountCents: number
  totalCents: number
  baseCents: number
  igvCents: number
  sunatAffectationCode: string
  lots: { lotCode: string; expiryDate: string; qtyBase: number }[]
}

export interface SaleDetail {
  id: string
  docType: SaleDocType | 'nota_credito'
  docLabel: string
  series: string
  number: number
  issuedAt: string
  issueDate: string
  customerDocType: CustomerDocType | null
  customerDocNumber: string | null
  customerName: string | null
  customerAddress: string | null
  grossCents: number
  discountCents: number
  opGravadasCents: number
  opExoneradasCents: number
  opInafectasCents: number
  igvCents: number
  totalCents: number
  igvRateBp: number
  paidCents: number
  changeCents: number
  payments: { method: SalePaymentMethod; amountCents: number; reference: string | null }[]
  lines: SaleLineDetail[]
  userName: string
  voided: boolean
  voidReason: string | null
  /** Estado SUNAT (null para nota de venta). */
  einvoiceStatus: string | null
  /** Cadena del QR SUNAT (null para nota de venta). */
  qrText: string | null
  refSaleLabel: string | null
}

/** Datos del emisor que se imprimen en el comprobante. */
export interface IssuerInfo {
  ruc: string
  businessName: string
  tradeName: string | null
  address: string
  phone: string | null
  sanitaryAuthorization: string | null
  technicalDirector: string | null
  /** Logo de la farmacia como data URL PNG/JPEG validado, o null. */
  logo: string | null
}

export interface SaleListItem {
  id: string
  docLabel: string
  issuedAt: string
  customerName: string | null
  totalCents: number
  userName: string
  voided: boolean
  einvoiceStatus: string | null
}

export const saleVoidInputSchema = z.object({
  saleId: id,
  reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300),
  approvalId: id
})
export type SaleVoidInput = z.infer<typeof saleVoidInputSchema>
export const saleVoidApprovalPayload = (i: Pick<SaleVoidInput, 'saleId' | 'reason'>) => ({ saleId: i.saleId, reason: i.reason.trim() })

// ---------- Ventas en espera ----------

export const heldSaleInputSchema = z.object({
  label: z.string().trim().min(1).max(60),
  payload: z.object({
    docType: z.enum(Object.keys(SALE_DOC_TYPES) as [SaleDocType, ...SaleDocType[]]),
    customerId: id.nullable(),
    customer: customerInputSchema.and(z.object({ id: z.string().max(64) })).nullable().optional(),
    lines: z.array(saleLineInputSchema).max(200),
    globalDiscountCents: cents
  })
})
export type HeldSaleInput = z.infer<typeof heldSaleInputSchema>
export interface HeldSale extends HeldSaleInput {
  id: string
  createdAt: string
}

// ---------- Caja (mínimo para vender; la fase 7 completa arqueo y cierre) ----------

export interface CashSessionInfo {
  id: string
  openedAt: string
  openingCents: number
  userName: string
}

export const cashOpenInputSchema = z.object({ openingCents: cents })

// ---------- Importe en letras (comprobante) ----------

const UNITS = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE']
const TENS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA']
const HUNDREDS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS']

function under1000(n: number): string {
  if (n === 0) return ''
  if (n === 100) return 'CIEN'
  const h = Math.floor(n / 100)
  const r = n % 100
  const rest = r < 30 ? UNITS[r]! : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` Y ${UNITS[r % 10]}` : ''}`
  return [HUNDREDS[h], rest].filter(Boolean).join(' ')
}

/** "SON: CIENTO VEINTITRÉS CON 45/100 SOLES" (leyenda obligatoria del comprobante). */
export function amountInWords(cents: number): string {
  const soles = Math.floor(cents / 100)
  const dec = String(cents % 100).padStart(2, '0')
  let words: string
  if (soles === 0) words = 'CERO'
  else {
    const millions = Math.floor(soles / 1_000_000)
    const thousands = Math.floor((soles % 1_000_000) / 1000)
    const rest = soles % 1000
    const parts: string[] = []
    if (millions) parts.push(millions === 1 ? 'UN MILLÓN' : `${under1000(millions).replace(/UNO$/, 'UN')} MILLONES`)
    if (thousands) parts.push(thousands === 1 ? 'MIL' : `${under1000(thousands).replace(/UNO$/, 'UN')} MIL`)
    if (rest) parts.push(under1000(rest))
    words = parts.join(' ')
  }
  return `SON: ${words} CON ${dec}/100 SOLES`
}

/** Cadena del QR según SUNAT: RUC|TIPO|SERIE|NÚMERO|IGV|TOTAL|FECHA|TIPO DOC CLIENTE|NÚM DOC CLIENTE|HASH| */
export function sunatQrText(p: {
  ruc: string
  docType: 'boleta' | 'factura' | 'nota_credito'
  series: string
  number: number
  igvCents: number
  totalCents: number
  issueDate: string
  customerDocType: CustomerDocType | null
  customerDocNumber: string | null
  hash: string | null
}): string {
  const code = p.docType === 'factura' ? '01' : p.docType === 'boleta' ? '03' : '07'
  const money = (c: number) => (c / 100).toFixed(2)
  return [
    p.ruc,
    code,
    p.series,
    String(p.number),
    money(p.igvCents),
    money(p.totalCents),
    p.issueDate,
    p.customerDocType ? SUNAT_CUSTOMER_DOC_CODE[p.customerDocType] : '-',
    p.customerDocNumber || '-',
    p.hash ?? ''
  ].join('|') + '|'
}


export interface SeriesReview {
  required: boolean
  series: { id: string; docType: string; series: string; nextNumber: number; lastNumber: number; lastIssuedAt: string | null }[]
}
