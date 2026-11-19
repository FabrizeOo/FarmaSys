import { z } from 'zod'

/** Cómo se emiten los comprobantes electrónicos. SUNAT directo = SEE del contribuyente (sin PSE/OSE de pago). */
export const SUNAT_MODES = {
  simulado: 'Simulado (pruebas internas, no se envía nada a SUNAT)',
  sunat_beta: 'SUNAT – ambiente de pruebas (beta)',
  sunat_produccion: 'SUNAT – producción'
} as const
export type SunatMode = keyof typeof SUNAT_MODES

export const EINVOICE_STATUS = {
  pendiente: 'Pendiente de envío',
  enviando: 'Enviando',
  incierto: 'Sin respuesta (se reintentará)',
  aceptado: 'Aceptado por SUNAT',
  observado: 'Aceptado con observaciones',
  rechazado: 'Rechazado',
  anulado: 'Anulado'
} as const
export type EInvoiceStatus = keyof typeof EINVOICE_STATUS

export interface SunatConfig {
  mode: SunatMode
  /** Usuario secundario SOL (sin el RUC). */
  solUser: string | null
  hasSolPassword: boolean
  certificateName: string | null
  hasCertificatePassword: boolean
  /** Días para enviar cada comprobante (configurable; ver PENDIENTES_NORMATIVOS.md). */
  deadlineDays: number
  ruc: string
  /** true si el modo SUNAT ya está implementado en esta versión (fase 11). */
  sunatAvailable: boolean
}

export const sunatConfigInputSchema = z.object({
  mode: z.enum(Object.keys(SUNAT_MODES) as [SunatMode, ...SunatMode[]]),
  solUser: z
    .string()
    .trim()
    .max(30)
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : null)),
  /** null = no cambiar la clave guardada. */
  solPassword: z.string().max(60).nullable(),
  certificatePassword: z.string().max(100).nullable(),
  deadlineDays: z.number().int().min(1).max(7)
})
export type SunatConfigInput = z.infer<typeof sunatConfigInputSchema>

export interface EInvoiceSummary {
  pendiente: number
  incierto: number
  rechazado: number
  aceptado: number
  /** Pendientes cuyo plazo de envío ya venció. */
  overdue: number
}
