import type { Db } from '../../db/client'
import { isCaptureEnabled, runOp } from '../../sync/capture'
import { getInstallation } from '../../services/installation'
import type { EInvoiceSummary } from '@shared/einvoice'
import { SimulatedProvider, SunatDirectProvider, type EInvoiceProvider, type SunatDependencies } from './provider'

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

export function configuredProviders(deps: SunatDependencies): ProviderFactory {
  return row => row.provider === 'simulado' ? new SimulatedProvider() : new SunatDirectProvider(row.environment, deps)
}

/**
 * Envía los comprobantes pendientes (o sin respuesta) cuyo reintento ya venció. Cada documento se marca "enviando"
 * antes de llamar al proveedor, así dos procesos no lo envían a la vez. Nunca lanza: los errores quedan en last_error.
 */
export async function processQueue(
  db: Db,
  providers: ProviderFactory = defaultProviders,
  now = Date.now(),
  limit = 20,
  /** Con nube: solo la PC que emitió el comprobante lo envía (dos PCs nunca envían el mismo). */
  onlyTerminalId: string | null = null
): Promise<number> {
  const sql = db.$client
  const nowIso = new Date(now).toISOString()
  const rows = sql
    .prepare(
      `SELECT e.id, e.sale_id, e.doc_key, e.provider, e.environment, e.attempts, s.doc_type, s.series, s.number, s.issue_date
       FROM einvoice_documents e JOIN sales s ON s.id = e.sale_id
       WHERE e.status IN ('pendiente', 'incierto') AND e.deleted_at IS NULL AND (e.next_attempt_at IS NULL OR e.next_attempt_at <= ?)
         AND (? IS NULL OR s.terminal_id = ?)
         AND (s.doc_type <> 'nota_credito' OR EXISTS (
           SELECT 1 FROM einvoice_documents original
           WHERE original.sale_id = COALESCE(s.ref_sale_id, (SELECT v.sale_id FROM sale_voids v WHERE v.credit_note_sale_id = s.id))
             AND original.status IN ('aceptado', 'observado') AND original.deleted_at IS NULL
         ))
       ORDER BY CASE WHEN s.doc_type = 'nota_credito' THEN 1 ELSE 0 END, e.next_attempt_at, e.created_at LIMIT ?`
    )
    .all(nowIso, onlyTerminalId, onlyTerminalId, limit) as QueueRow[]
  let processed = 0
  for (const r of rows) {
    // Una NC nunca adelanta al original: un timeout del original debe poder recuperarse antes.
    if (r.doc_type === 'nota_credito') {
      const original = sql.prepare(`SELECT e.status FROM sales nc
        JOIN sales s ON s.id = COALESCE(nc.ref_sale_id, (SELECT v.sale_id FROM sale_voids v WHERE v.credit_note_sale_id = nc.id))
        JOIN einvoice_documents e ON e.sale_id = s.id WHERE nc.id = ?`).get(r.sale_id) as { status: string } | undefined
      if (!original || !['aceptado', 'observado'].includes(original.status)) continue
    }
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
      sql.prepare('UPDATE einvoice_documents SET xml_path = COALESCE(?, xml_path), cdr_path = COALESCE(?, cdr_path), qr_text = COALESCE(?, qr_text), hash = COALESCE(?, hash) WHERE id = ?')
        .run(res.xmlPath ?? null, res.cdrPath ?? null, res.qrText ?? null, res.hash ?? null, r.id)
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
let current: Promise<void> | null = null
let stopped = false

/**
 * Detiene el envío en segundo plano y espera el envío en curso (p. ej. antes de restaurar un respaldo):
 * la respuesta de SUNAT se guarda antes de cerrar la base.
 */
export async function stopEInvoiceWorker(): Promise<void> {
  stopped = true
  if (timer) clearInterval(timer)
  timer = null
  await current?.catch(() => undefined)
}

/** Envío en segundo plano cada 30 s; nunca bloquea la interfaz ni la venta. */
export function startEInvoiceWorker(getDb: () => Db, providers: ProviderFactory = defaultProviders): void {
  if (timer) return
  // Escribe fuera de una llamada IPC: operación de sistema explícita (sincronización).
  const system = { opType: 'sistema.einvoice', authorId: null, terminalId: null }
  void runOp(getDb(), system, () => recoverInFlight(getDb()))
  const tick = async () => {
    if (running || stopped) return
    running = true
    let done!: () => void
    current = new Promise<void>((r) => (done = r))
    try {
      const db = getDb()
      await runOp(db, system, () => processQueue(db, providers, Date.now(), 20, isCaptureEnabled(db) ? getInstallation(db).terminalId : null))
    } catch {
      // Se reintenta en el siguiente ciclo.
    } finally {
      running = false
      done()
      current = null
    }
  }
  timer = setInterval(() => void tick(), 30_000)
  setTimeout(() => void tick(), 5_000)
}
