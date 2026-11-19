import { z } from 'zod'
import { SALE_PAYMENT_METHODS, type SalePaymentMethod } from './sales'

const id = z.string().min(1).max(64)
const cents = z.number().int().min(0).max(100_000_000)

export const CASH_METHODS = Object.keys(SALE_PAYMENT_METHODS) as SalePaymentMethod[]

export const cashMovementInputSchema = z.object({
  /** Id de operación generado por la pantalla (reintentos idempotentes). */
  opId: z.string().uuid(),
  type: z.enum(['ingreso', 'egreso']),
  amountCents: z.number().int().min(1, 'Ingrese el monto').max(100_000_000),
  reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(200)
})
export type CashMovementInput = z.infer<typeof cashMovementInputSchema>

export interface CashMethodLine {
  method: SalePaymentMethod
  openingCents: number
  salesCents: number
  refundsCents: number
  ingresosCents: number
  egresosCents: number
  expectedCents: number
  /** Solo en cajas cerradas. */
  countedCents: number | null
  differenceCents: number | null
}

export interface CashMovementRow {
  id: string
  type: 'ingreso' | 'egreso'
  amountCents: number
  reason: string
  userName: string
  occurredAt: string
}

export interface CashSessionSummary {
  id: string
  status: 'abierta' | 'cerrada'
  userId: string
  userName: string
  terminalName: string
  openedAt: string
  closedAt: string | null
  closedByName: string | null
  closingNotes: string | null
  reopenedAt: string | null
  openingCents: number
  salesCount: number
  voidsCount: number
  salesTotalCents: number
  methods: CashMethodLine[]
  movements: CashMovementRow[]
  /** Suma de diferencias (contado − esperado) de la caja cerrada. */
  differenceCents: number | null
}

export const cashCloseInputSchema = z.object({
  sessionId: id,
  counts: z
    // Con signo: un medio electrónico puede quedar neto negativo si se devolvió un pago de otro turno. El efectivo no.
    .array(z.object({ method: z.enum(CASH_METHODS as [SalePaymentMethod, ...SalePaymentMethod[]]), countedCents: z.number().int().min(-100_000_000).max(100_000_000) }))
    .min(1)
    .max(CASH_METHODS.length),
  notes: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .transform((v) => (v ? v : null))
})
export type CashCloseInput = z.infer<typeof cashCloseInputSchema>

export const cashReopenInputSchema = z.object({
  sessionId: id,
  reason: z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300),
  approvalId: id
})
export type CashReopenInput = z.infer<typeof cashReopenInputSchema>
export const cashReopenApprovalPayload = (i: Pick<CashReopenInput, 'sessionId' | 'reason'>) => ({ sessionId: i.sessionId, reason: i.reason.trim() })

export const cashHistoryQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  userId: id.nullable(),
  terminalId: id.nullable()
})
export type CashHistoryQuery = z.infer<typeof cashHistoryQuerySchema>

export interface CashHistoryRow {
  id: string
  status: 'abierta' | 'cerrada'
  userName: string
  terminalName: string
  openedAt: string
  closedAt: string | null
  salesTotalCents: number
  differenceCents: number | null
  reopened: boolean
}
