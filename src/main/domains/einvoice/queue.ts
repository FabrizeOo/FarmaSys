import type { Db } from '../../db/client'
import { runOp } from '../../sync/capture'
import type { EInvoiceSummary } from '@shared/einvoice'
import { SimulatedProvider, SunatDirectProvider, type EInvoiceProvider } from './provider'

/** Espera entre reintentos (minutos): 1, 5, 15, 60, 180 y luego cada 6 h. */
const BACKOFF_MIN = [1, 5, 15, 60, 180, 360]

export function backoffMs(attempts: number): number {
  return BACKOFF_MIN[Math.min(Math.max(attempts - 1, 0), BACKOFF_MIN.length - 1)]! * 60_000
}

interface QueueRow {
  id: string
  sale_id: string
  doc_key: string
  provider: string
  environment: 'beta' | 'produccion'
  attempts: number
  doc_type: 'boleta' | 'factura' | 'nota_credito'
  series: string
  number: number
  issue_date: string
}

export type ProviderFactory = (row: { provider: string; environment: 'beta' | 'produccion' }) => EInvoiceProvider

export const defaultProviders: ProviderFactory = (row) => (row.provider === 'simulado' ? new SimulatedProvider() : new SunatDirectProvider(row.environment))

/**
 * Envía los comprobantes pendientes (o sin respuesta) cuyo reintento ya venció. Cada documento se marca "enviando"
 * antes de llamar al proveedor, así dos procesos no lo envían a la vez. Nunca lanza: los errores quedan en last_error.
 */
export async function processQueue(db: Db, providers: ProviderFactory = defaultProviders, now = Date.now(), limit = 20): Promise<number> {
  const sql = db.$client
  const nowIso = new Date(now).toISOString()
  const rows = sql
    .prepare(
      `SELECT e.id, e.sale_id, e.doc_key, e.provider, e.environment, e.attempts, s.doc_type, s.series, s.number, s.issue_date
       FROM einvoice_documents e JOIN sales s ON s.id = e.sale_id
       WHERE e.status IN ('pendiente', 'incierto') AND e.deleted_at IS NULL AND (e.next_attempt_at IS NULL OR e.next_attempt_at <= ?)
       ORDER BY e.next_attempt_at, e.created_at LIMIT ?`
    )
    .all(nowIso, limit) as QueueRow[]
  let processed = 0
  for (const r of rows) {
    // Reclamo atómico: si otro proceso ya lo tomó, se salta.
    const claimed = sql
      .prepare(
        `UPDATE einvoice_documents SET status = 'enviando', attempts = attempts + 1, sent_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('pendiente', 'incierto') AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`
      )
      .run(nowIso, nowIso, r.id, nowIso)
    if (claimed.changes === 0) continue
    try {
      const res = await providers(r).send({ docKey: r.doc_key, docType: r.doc_type, series: r.series, number: r.number, issueDate: r.issue_date, content: { saleId: r.sale_id } })
      const at = new Date().toISOString()
      if (res.status === 'rechazado') {
        sql
          .prepare("UPDATE einvoice_documents SET status = 'rechazado', last_error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?")
          .run(res.message, at, r.id)
      } else {
        sql
          .prepare('UPDATE einvoice_documents SET status = ?, hash = ?, last_error = ?, accepted_at = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?')
          .run(res.status, res.hash, res.message, at, at, r.id)
      }
    } catch (e) {
      const at = new Date().toISOString()
      const message = e instanceof Error ? e.message : String(e)
      sql
        .prepare("UPDATE einvoice_documents SET status = 'incierto', last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?")
        .run(message.slice(0, 500), new Date(now + backoffMs(r.attempts + 1)).toISOString(), at, r.id)
    }
    processed++
  }
  return processed
}

/** Documentos que quedaron "enviando" por un cierre inesperado vuelven a "incierto" al arrancar. */
export function recoverInFlight(db: Db): void {
  db.$client.prepare("UPDATE einvoice_documents SET status = 'incierto', next_attempt_at = NULL WHERE status = 'enviando'").run()
}

export function einvoiceSummary(db: Db, branchId: string, now = Date.now()): EInvoiceSummary {
  const rows = db.$client
    .prepare("SELECT status, COUNT(*) AS n, SUM(CASE WHEN deadline_at < ? THEN 1 ELSE 0 END) AS late FROM einvoice_documents WHERE branch_id = ? AND deleted_at IS NULL GROUP BY status")
    .all(new Date(now).toISOString(), branchId) as { status: string; n: number; late: number }[]
  const get = (s: string) => rows.find((r) => r.status === s)
  const pending = ['pendiente', 'enviando', 'incierto']
  return {
    pendiente: (get('pendiente')?.n ?? 0) + (get('enviando')?.n ?? 0),
    incierto: get('incierto')?.n ?? 0,
    rechazado: get('rechazado')?.n ?? 0,
    aceptado: (get('aceptado')?.n ?? 0) + (get('observado')?.n ?? 0),
    overdue: rows.filter((r) => pending.includes(r.status)).reduce((s, r) => s + (r.late ?? 0), 0)
  }
}

let timer: NodeJS.Timeout | null = null
let running = false

/** Envío en segundo plano cada 30 s; nunca bloquea la interfaz ni la venta. */
export function startEInvoiceWorker(getDb: () => Db): void {
  if (timer) return
  // Escribe fuera de una llamada IPC: operación de sistema explícita (sincronización).
  const system = { opType: 'sistema.einvoice', authorId: null, terminalId: null }
  void runOp(getDb(), system, () => recoverInFlight(getDb()))
  const tick = async () => {
    if (running) return
    running = true
    try {
      await runOp(getDb(), system, () => processQueue(getDb()))
    } catch {
      // Se reintenta en el siguiente ciclo.
    } finally {
      running = false
    }
  }
  timer = setInterval(() => void tick(), 30_000)
  setTimeout(() => void tick(), 5_000)
}
