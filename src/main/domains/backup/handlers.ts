import { app, dialog, shell } from 'electron'
import { basename, dirname, join, resolve } from 'node:path'
import { closeDb } from '../../db/client'
import { stopCloud } from '../cloud/handlers'
import { stopEInvoiceWorker } from '../einvoice/queue'
import { getDb } from '../../db/client'
import { handle, type HandlerContext } from '../../ipc/registry'
import { readdirSync } from 'node:fs'
import { backupsDir, databasePath, dataDir, migrationsDir } from '../../paths'
import { log } from '../../logger'
import { getSession, type Session } from '../../session'
import { heavyWorker } from '../../services/worker-pool'
import {
  BACKUP_EVERY_MS,
  BACKUP_KEEP_DAYS,
  BACKUP_REASON_LABEL,
  dueBackup,
  isLiveDatabasePath,
  lastBackupAt,
  cleanupInterruptedRestore,
  EINVOICE_FOLDER,
  USB_EINVOICE_FOLDER,
  mirrorFolder,
  swapDatabase,
  validateBackupFile,
  listBackups,
  type BackupFile,
  type BackupReason
} from '../../services/backup'
import type { BackupInfo, BackupStatus } from '@shared/ipc/contract'
import { AppError } from '@shared/errors'
import { limaDate } from '@shared/dates'
import { isSessionExpired } from '../auth/service'
import { windowOf } from '../products/handlers'

/**
 * Respaldos locales automáticos (services/backup.ts): revisa cada minuto si toca uno (inicio del día, 12:00, 18:00,
 * cada 5 horas) y hace otro al cerrar caja. La copia corre en el worker: la venta nunca se congela.
 */
const CHECK_EVERY_MS = 60_000
let running: Promise<BackupFile | null> | null = null
/** Pedido llegado mientras otra copia estaba en curso: esa copia puede no incluir lo último (p. ej. el cierre de caja). */
let queued: BackupReason | null = null
let lastError: string | null = null
let timer: NodeJS.Timeout | null = null
let restoring = false

/** Migraciones que conoce esta versión de la app (un respaldo de una versión más nueva no se restaura). */
function knownMigrations(): number {
  try {
    return readdirSync(migrationsDir()).filter((f) => f.endsWith('.sql')).length
  } catch {
    return Number.MAX_SAFE_INTEGER
  }
}

/** XML firmados y CDR de SUNAT (carpeta de datos). */
const einvoiceDir = (): string => join(dataDir(), EINVOICE_FOLDER)

/**
 * ANTES de reemplazar la base: recupera los XML/CDR que falten en la carpeta de datos desde el espejo de los respaldos automáticos
 * y, si el respaldo vino de otra carpeta (USB u otra PC), desde su "FarmaSys-comprobantes" o "comprobantes". Nunca sobrescribe un archivo existente:
 * el envío a SUNAT vuelve a verificar firma e identidad de cada XML antes de usarlo. Si una copia falla, lanza: la
 * restauración se cancela (la base actual no cambia) para no dejar ventas enviadas sin su XML firmado.
 */
function recoverEInvoiceFiles(source: string): void {
  const sources = [join(backupsDir(), EINVOICE_FOLDER)]
  // Respaldo de otra carpeta: su copia manual (FarmaSys-comprobantes) o una carpeta de respaldos automáticos
  // traída de otra PC (comprobantes, junto a los .db).
  if (resolve(dirname(source)).toLowerCase() !== resolve(backupsDir()).toLowerCase()) {
    sources.push(join(dirname(source), USB_EINVOICE_FOLDER), join(dirname(source), EINVOICE_FOLDER))
  }
  for (const from of sources) {
    try {
      const r = mirrorFolder(from, einvoiceDir(), 'missing')
      if (r.copied) log.warn(`Comprobantes recuperados desde ${from}: ${r.copied}`)
    } catch (e) {
      log.error(`No se pudieron recuperar comprobantes desde ${from}`, e)
      throw new Error(`No se pudieron copiar los comprobantes electrónicos desde ${from}. Revise que la carpeta esté completa y que el disco tenga espacio.`)
    }
  }
}

/** Al arrancar: limpia un reemplazo de base que se haya cortado. */
export function recoverInterruptedRestore(): void {
  try {
    cleanupInterruptedRestore(databasePath())
  } catch (e) {
    log.warn('No se pudo limpiar una restauración interrumpida', e)
  }
}

function fail(reason: BackupReason, e: unknown): null {
  lastError = e instanceof Error ? e.message : String(e)
  log.error(`Falló el respaldo local (${reason})`, e)
  return null
}

async function doBackup(reason: BackupReason): Promise<BackupFile | null> {
  try {
    const b = await heavyWorker.run('db.backup', { dbFile: databasePath(), dir: backupsDir(), reason, now: Date.now(), einvoiceDir: einvoiceDir() }, 600_000)
    lastError = null
    log.info(`Respaldo local (${reason}): ${b.file} (${Math.round(b.sizeBytes / 1024)} KB)${b.einvoice ? `; comprobantes: ${b.einvoice.copied} nuevos de ${b.einvoice.files}` : ''}`)
    return b
  } catch (e) {
    return fail(reason, e)
  }
}

/**
 * Hace un respaldo. Si ya hay uno en curso, se encola otro para DESPUÉS (su foto podría ser anterior al pedido).
 * Nunca lanza: registra el error y lo muestra en Configuración.
 */
export function runBackup(reason: BackupReason): Promise<BackupFile | null> {
  if (running) {
    // Un cierre de caja o un pedido manual tienen prioridad sobre el motivo encolado del calendario.
    if (!queued || reason === 'cierre_caja' || reason === 'manual') queued = reason
    // La copia en curso hace la encolada al terminar: esta promesa incluye las dos.
    return running
  }
  running = (async () => {
    let result = await doBackup(reason)
    while (queued) {
      const next = queued
      queued = null
      result = await doBackup(next)
    }
    return result
  })().finally(() => {
    running = null
  })
  return running
}

/** Al salir: espera la copia en curso (p. ej. la del cierre de caja), con un límite para no colgar el cierre. */
export async function waitForBackups(maxMs = 90_000): Promise<void> {
  if (!running) return
  await Promise.race([running, new Promise((r) => setTimeout(r, maxMs))])
}

export function backupInProgress(): boolean {
  return running !== null
}

/** Revisa el calendario y respalda si corresponde. */
export async function checkBackupSchedule(now = Date.now()): Promise<void> {
  if (running || restoring) return
  let reason: BackupReason | null
  try {
    reason = dueBackup(now, lastBackupAt(backupsDir(), now))
  } catch (e) {
    fail('periodico', e)
    return
  }
  if (reason) await runBackup(reason)
}

export function startBackupScheduler(): void {
  if (timer || restoring) return
  // Primer chequeo a los 20 s del arranque: no compite con la apertura de la ventana.
  setTimeout(() => void checkBackupSchedule(), 20_000).unref()
  timer = setInterval(() => void checkBackupSchedule(), CHECK_EVERY_MS)
  timer.unref()
}

function info(b: BackupFile): BackupInfo {
  return { file: b.file, at: new Date(b.at).toISOString(), reason: b.reason, reasonLabel: BACKUP_REASON_LABEL[b.reason], sizeBytes: b.sizeBytes }
}

function status(): BackupStatus {
  let folder = ''
  let items: BackupFile[] = []
  try {
    folder = backupsDir()
    items = listBackups(folder)
  } catch (e) {
    fail('periodico', e)
  }
  return {
    folder,
    items: items.slice(0, 60).map(info),
    total: items.length,
    running: running !== null,
    lastError,
    keepDays: BACKUP_KEEP_DAYS,
    everyHours: BACKUP_EVERY_MS / 3_600_000
  }
}

/** Tras el diálogo "Guardar como" (puede quedar abierto mucho tiempo): misma sesión, vigente y con el permiso. */
function assertSameSession(requester: Session): void {
  const live = getSession()
  if (!live || live.userId !== requester.userId || live.startedAt !== requester.startedAt || isSessionExpired(getDb(), live)) {
    throw new AppError('NO_AUTENTICADO', 'La sesión cambió mientras elegía la carpeta. Ingrese de nuevo y repita la copia.')
  }
  if (!live.permissions.has('respaldos.gestionar') || !live.configModeUntil || live.configModeUntil <= Date.now()) {
    throw new AppError('MODO_CONFIGURACION', 'El modo configuración se bloqueó mientras elegía la carpeta. Desbloquéelo y repita la copia.')
  }
}

function sessionOf(ctx: HandlerContext): Session {
  if (!ctx.session) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
  return ctx.session
}

export function registerBackupHandlers(): void {
  handle('backup.status', () => status())
  handle('backup.now', async () => {
    const b = await runBackup('manual')
    if (!b) throw new AppError('REGLA_NEGOCIO', `No se pudo hacer el respaldo. ${lastError ?? ''}`.trim())
    return status()
  })
  handle('backup.copyTo', async (_i, ctx) => {
    const s = sessionOf(ctx)
    const win = windowOf(ctx)
    const opts = {
      title: 'Guardar copia de respaldo (por ejemplo, en una USB)',
      defaultPath: `Respaldo FarmaSys ${limaDate()}.db`,
      filters: [{ name: 'Respaldo FarmaSys', extensions: ['db'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return { saved: false, path: null }
    assertSameSession(s)
    if (isLiveDatabasePath(res.filePath, databasePath())) {
      throw new AppError('REGLA_NEGOCIO', 'Esa es la carpeta de datos del sistema. Elija otra carpeta o una USB.')
    }
    try {
      await heavyWorker.run('db.copyTo', { dbFile: databasePath(), target: res.filePath, einvoiceDir: einvoiceDir() }, 600_000)
    } catch (e) {
      log.error('Falló la copia de respaldo', e)
      throw new AppError('REGLA_NEGOCIO', 'No se pudo guardar la copia. Revise que la USB esté conectada y tenga espacio libre.')
    }
    log.info(`Copia de respaldo guardada en ${res.filePath} por ${s.userId}`)
    return { saved: true, path: res.filePath }
  })
  /**
   * Restauración guiada: valida el respaldo, guarda una copia de la base actual, la reemplaza y reinicia el programa.
   * `file` es un respaldo de la lista; sin él, se elige un archivo (USB u otra carpeta).
   */
  handle('backup.restore', async ({ file }, ctx) => {
    if (restoring) throw new AppError('CONFLICTO', 'Ya se está restaurando un respaldo.')
    const s = sessionOf(ctx)
    let source: string
    if (file) {
      const found = listBackups(backupsDir()).find((b) => b.file === basename(file))
      if (!found) throw new AppError('NO_ENCONTRADO', 'Ese respaldo ya no existe.')
      source = found.path
    } else {
      const win = windowOf(ctx)
      const opts = { title: 'Elegir el respaldo a restaurar', properties: ['openFile' as const], filters: [{ name: 'Respaldo FarmaSys', extensions: ['db'] }] }
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (res.canceled || !res.filePaths[0]) return { restarting: false }
      source = res.filePaths[0]
      assertSameSession(s)
    }
    if (isLiveDatabasePath(source, databasePath())) throw new AppError('REGLA_NEGOCIO', 'Ese archivo es la base de datos en uso.')
    const max = knownMigrations()
    const check = validateBackupFile(source, max)
    if (!check.ok) throw new AppError('REGLA_NEGOCIO', check.reason)
    restoring = true
    // Se detiene todo lo que usa la base antes de reemplazarla: calendario, respaldo en curso, nube y worker.
    if (timer) clearInterval(timer)
    timer = null
    try {
      await waitForBackups()
      await stopEInvoiceWorker()
      await stopCloud()
      await heavyWorker.terminate().catch(() => undefined)
      assertSameSession(s)
    } catch (e) {
      restoring = false
      startBackupScheduler()
      throw e
    }
    log.warn(`Restauración solicitada por ${s.userId} desde ${source}`)
    closeDb()
    try {
      recoverEInvoiceFiles(source)
      const { safetyCopy } = swapDatabase(databasePath(), source, join(backupsDir(), 'antes-de-restaurar'), Date.now(), max)
      log.warn(`Base restaurada desde ${source}. Copia previa: ${safetyCopy ?? 'ninguna'}`)
    } catch (e) {
      log.error('Falló la restauración', e)
      // La base original sigue en su lugar: se reinicia igual para reabrirla.
      setTimeout(() => {
        app.relaunch()
        app.exit(0)
      }, 300)
      const detail = e instanceof Error && e.message.startsWith('No se pudieron copiar los comprobantes') ? ` ${e.message}` : ''
      throw new AppError('REGLA_NEGOCIO', `No se pudo restaurar el respaldo.${detail} Sus datos actuales no cambiaron; el programa se reiniciará.`)
    }
    setTimeout(() => {
      app.relaunch()
      app.exit(0)
    }, 300)
    return { restarting: true }
  })

  handle('backup.openFolder', async () => {
    const err = await shell.openPath(backupsDir())
    if (err) throw new AppError('REGLA_NEGOCIO', 'No se pudo abrir la carpeta de respaldos.')
  })
}
