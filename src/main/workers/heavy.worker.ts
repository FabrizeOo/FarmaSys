import { renameSync, rmSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { AppError } from '@shared/errors'
import { openDatabase } from '../db/client'
import { buildReportCore, previewOf } from '../domains/reports/core'
import { buildReportWorkbook } from '../domains/reports/excel'
import { renderReportHtml, reportFooterHtml } from '../domains/reports/pdf'
import { dirname, join } from 'node:path'
import { USB_EINVOICE_FOLDER, copyDatabase, createBackup, isLiveDatabasePath, mirrorFolder } from '../services/backup'
import type { JobName, WorkerJobs, WorkerRequest, WorkerResponse } from './protocol'

/**
 * Worker para trabajo pesado (recalcular saldos/kardex, aplicar descargas grandes, reportes,
 * respaldos). Usa su propia conexión SQLite para no bloquear el punto de venta.
 */
type JobFn<J extends JobName> = (input: WorkerJobs[J]['input']) => WorkerJobs[J]['output'] | Promise<WorkerJobs[J]['output']>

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
  },
  'db.backup': ({ dbFile, dir, reason, now, einvoiceDir }) => createBackup(dbFile, dir, reason, now, einvoiceDir),
  'db.copyTo': ({ dbFile, target, einvoiceDir }) => {
    if (isLiveDatabasePath(target, dbFile)) throw new Error('El destino es la base de datos en uso')
    // Los comprobantes van a una carpeta junto a la copia (p. ej. E:\\FarmaSys-comprobantes), acumulativa.
    const mirror = join(dirname(target), USB_EINVOICE_FOLDER)
    if (einvoiceDir && isLiveDatabasePath(mirror, dbFile)) throw new Error('El destino está dentro de la carpeta de datos')
    // La copia se publica (reemplazando una anterior con el mismo nombre) solo cuando los comprobantes ya se copiaron:
    // si la USB se llena a medias, queda la copia anterior completa y la operación informa el error.
    const staged = `${target}.pendiente`
    try {
      const { sizeBytes } = copyDatabase(dbFile, staged)
      const einvoice = einvoiceDir ? mirrorFolder(einvoiceDir, mirror, 'update') : null
      renameSync(staged, target)
      return { sizeBytes, einvoice }
    } catch (e) {
      rmSync(staged, { force: true })
      throw e
    }
  },
  'report.build': ({ dbFile, viewer, query, now, previewRows }) => {
    const db = openDatabase(dbFile, { readonly: true })
    try {
      const doc = buildReportCore(db, viewer, query, now)
      return previewRows === null ? doc : previewOf(doc, previewRows)
    } finally {
      db.$client.close()
    }
  },
  'report.file': async ({ dbFile, viewer, query, now, issuer, format }) => {
    const db = openDatabase(dbFile, { readonly: true })
    let core
    try {
      core = buildReportCore(db, viewer, query, now)
    } finally {
      db.$client.close()
    }
    const doc = { ...core, issuer }
    const meta = { reportId: doc.reportId, title: doc.title, from: doc.from, to: doc.to, branchName: doc.branchName, filters: doc.filters, orientation: doc.orientation }
    if (format === 'xlsx') return { doc: meta, xlsx: new Uint8Array(await buildReportWorkbook(doc)), html: null, footerHtml: null }
    return { doc: meta, xlsx: null, html: renderReportHtml(doc), footerHtml: reportFooterHtml(doc) }
  }
}

parentPort?.on('message', async (msg: WorkerRequest) => {
  let response: WorkerResponse
  try {
    const fn = jobs[msg.job] as JobFn<JobName>
    if (!fn) throw new Error(`Trabajo desconocido: ${String(msg.job)}`)
    response = { id: msg.id, ok: true, output: await fn(msg.input as never) }
  } catch (err) {
    response = err instanceof AppError
      ? { id: msg.id, ok: false, error: err.message, code: err.code }
      : { id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  parentPort?.postMessage(response)
})
