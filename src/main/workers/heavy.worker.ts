import { parentPort } from 'node:worker_threads'
import Database from 'better-sqlite3'
import type { JobName, WorkerJobs, WorkerRequest, WorkerResponse } from './protocol'

/**
 * Worker para trabajo pesado (recalcular saldos/kardex, aplicar descargas grandes, reportes,
 * respaldos). Usa su propia conexión SQLite para no bloquear el punto de venta.
 */
type JobFn<J extends JobName> = (input: WorkerJobs[J]['input']) => WorkerJobs[J]['output']

const jobs: { [J in JobName]: JobFn<J> } = {
  ping: (input) => ({ sentAt: input.sentAt }),
  'db.quickCheck': ({ dbFile }) => {
    const db = new Database(dbFile, { readonly: true, fileMustExist: true })
    try {
      db.pragma('busy_timeout = 5000')
      const rows = db.pragma('quick_check') as { quick_check: string }[]
      const detail = rows.map((r) => r.quick_check).join('; ')
      return { ok: detail === 'ok', detail }
    } finally {
      db.close()
    }
  }
}

parentPort?.on('message', (msg: WorkerRequest) => {
  let response: WorkerResponse
  try {
    const fn = jobs[msg.job] as JobFn<JobName>
    if (!fn) throw new Error(`Trabajo desconocido: ${String(msg.job)}`)
    response = { id: msg.id, ok: true, output: fn(msg.input as never) }
  } catch (err) {
    response = { id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  parentPort?.postMessage(response)
})
