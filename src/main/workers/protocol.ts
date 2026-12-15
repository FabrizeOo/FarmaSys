import type { BackupFile, BackupReason, MirrorResult } from '../services/backup'
import type { ReportDoc, ReportIssuer, ReportQuery } from '@shared/reports'
import type { ReportViewer } from '../domains/reports/common'
import type { ReportCore } from '../domains/reports/core'

/** Mensajes entre el proceso main y el worker de tareas pesadas. */
export interface WorkerJobs {
  ping: { input: { sentAt: number }; output: { sentAt: number } }
  'db.quickCheck': { input: { dbFile: string }; output: { ok: boolean; detail: string } }
  /** Respaldo automático verificado (VACUUM INTO con conexión propia) + limpieza de los vencidos. */
  'db.backup': { input: { dbFile: string; dir: string; reason: BackupReason; now: number; einvoiceDir: string | null }; output: BackupFile & { einvoice: MirrorResult | null } }
  /** Copia verificada a un archivo elegido por el usuario (USB, otra carpeta). */
  'db.copyTo': { input: { dbFile: string; target: string; einvoiceDir: string | null }; output: { sizeBytes: number; einvoice: MirrorResult | null } }
  /** Reporte construido con una conexión de solo lectura; `previewRows` lo recorta antes de enviarlo. */
  'report.build': { input: { dbFile: string; viewer: ReportViewer; query: ReportQuery; now: number; previewRows: number | null }; output: ReportCore }
  /** Archivo listo: el Excel (bytes) o el HTML del PDF se arman aquí, no en el hilo principal. */
  'report.file': {
    input: { dbFile: string; viewer: ReportViewer; query: ReportQuery; now: number; issuer: ReportIssuer; format: 'xlsx' | 'pdf' }
    output: { doc: Pick<ReportDoc, 'reportId' | 'title' | 'from' | 'to' | 'branchName' | 'filters' | 'orientation'>; xlsx: Uint8Array | null; html: string | null; footerHtml: string | null }
  }
}

export type JobName = keyof WorkerJobs

export interface WorkerRequest<J extends JobName = JobName> {
  id: number
  job: J
  input: WorkerJobs[J]['input']
}

export type WorkerResponse =
  | { id: number; ok: true; output: unknown }
  /** `code`: código de AppError, para que el mensaje llegue tal cual al usuario. */
  | { id: number; ok: false; error: string; code?: string }
