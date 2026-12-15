import Database from 'better-sqlite3'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

/**
 * Respaldos locales automáticos de la base SQLite (sin Electron: se usa desde el worker y desde los tests).
 *
 * Calendario (hora de Lima):
 *  - Inicio del día: el primer momento en que la app está abierta cada día.
 *  - Mediodía (12:00) y tarde (18:00): si desde esa hora todavía no hay respaldo.
 *  - Cada 5 horas desde el último respaldo, mientras la app esté abierta.
 *  - Al cerrar caja.
 * Se conservan los respaldos automáticos de los últimos 30 días (y siempre los 10 más recientes); los manuales no se borran.
 */

export type BackupReason = 'inicio_dia' | 'mediodia' | 'tarde' | 'periodico' | 'cierre_caja' | 'manual'

export const BACKUP_REASON_LABEL: Record<BackupReason, string> = {
  inicio_dia: 'Inicio del día',
  mediodia: 'Mediodía',
  tarde: 'Tarde (6 p. m.)',
  periodico: 'Cada 5 horas',
  cierre_caja: 'Cierre de caja',
  manual: 'Manual'
}

export const BACKUP_EVERY_MS = 5 * 3_600_000
export const BACKUP_KEEP_DAYS = 30
export const BACKUP_KEEP_MIN = 10
/** Horas fijas del día (Lima). */
const SLOTS: { hour: number; reason: BackupReason }[] = [
  { hour: 12, reason: 'mediodia' },
  { hour: 18, reason: 'tarde' }
]

const LIMA_OFFSET_MS = -5 * 3_600_000
const PREFIX = 'auto-'
const FILE_RE = /^auto-(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})-([a-z_]+)\.db$/

/** Instante (ms) de las `hour`:00 de hoy en Lima. */
function limaTodayAt(now: number, hour: number): number {
  const lima = now + LIMA_OFFSET_MS
  const midnight = lima - (((lima % 86_400_000) + 86_400_000) % 86_400_000)
  return midnight - LIMA_OFFSET_MS + hour * 3_600_000
}

/**
 * ¿Toca un respaldo automático? `last` = instante del último respaldo (de cualquier tipo), o null si nunca hubo.
 * Un solo respaldo cubre todas las condiciones vencidas a la vez (abrir la PC a las 14:00 hace UNO, no tres).
 */
export function dueBackup(now: number, last: number | null): BackupReason | null {
  // Un respaldo "del futuro" (reloj de Windows corregido hacia atrás) no cuenta.
  if (last === null || last > now + 60_000 || last < limaTodayAt(now, 0)) return 'inicio_dia'
  for (const s of [...SLOTS].reverse()) {
    const at = limaTodayAt(now, s.hour)
    if (now >= at && last < at) return s.reason
  }
  if (now - last >= BACKUP_EVERY_MS) return 'periodico'
  return null
}

/** Nombre del archivo: auto-2026-11-26_18-00-05-tarde.db (hora de Lima). */
export function backupFileName(now: number, reason: BackupReason): string {
  const d = new Date(now + LIMA_OFFSET_MS).toISOString()
  return `${PREFIX}${d.slice(0, 10)}_${d.slice(11, 13)}-${d.slice(14, 16)}-${d.slice(17, 19)}-${reason}.db`
}

export interface BackupFile {
  file: string
  path: string
  at: number
  reason: BackupReason
  sizeBytes: number
}

/** Respaldos automáticos de la carpeta, del más reciente al más antiguo. */
export function listBackups(dir: string): BackupFile[] {
  if (!existsSync(dir)) return []
  const out: BackupFile[] = []
  for (const file of readdirSync(dir)) {
    const m = FILE_RE.exec(file)
    if (!m) continue
    const at = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.000Z`) - LIMA_OFFSET_MS
    const path = join(dir, file)
    out.push({ file, path, at, reason: m[5] as BackupReason, sizeBytes: statSync(path).size })
  }
  return out.sort((a, b) => b.at - a.at)
}

/**
 * Último respaldo que sirve de referencia para el calendario. Los fechados en el futuro (reloj de Windows corregido
 * hacia atrás) se conservan pero no cuentan: si contaran, el calendario pediría un respaldo cada minuto.
 */
export function lastBackupAt(dir: string, now = Date.now()): number | null {
  return listBackups(dir).find((b) => b.at <= now + 60_000)?.at ?? null
}

/**
 * Copia consistente de la base (VACUUM INTO, con una conexión de solo lectura: no bloquea las ventas en curso),
 * verificada con quick_check antes de darla por buena. Escribe a un temporal y lo renombra: un corte de luz nunca
 * deja un respaldo a medias con nombre válido.
 */
export function copyDatabase(dbFile: string, target: string): { sizeBytes: number } {
  const tmp = `${target}.tmp`
  rmSync(tmp, { force: true })
  const src = new Database(dbFile, { readonly: true, fileMustExist: true })
  try {
    src.pragma('busy_timeout = 10000')
    src.prepare('VACUUM INTO ?').run(tmp)
  } finally {
    src.close()
  }
  const check = new Database(tmp, { readonly: true, fileMustExist: true })
  let ok: boolean
  try {
    const rows = check.pragma('quick_check') as { quick_check: string }[]
    ok = rows.length === 1 && rows[0]?.quick_check === 'ok'
  } finally {
    check.close()
  }
  if (!ok) {
    rmSync(tmp, { force: true })
    throw new Error('La copia de respaldo no pasó la verificación de integridad.')
  }
  renameSync(tmp, target)
  return { sizeBytes: statSync(target).size }
}

// ---------- Comprobantes electrónicos (XML firmados y CDR) ----------

/** Carpeta de XML/CDR dentro de la carpeta de datos, y su espejo dentro de la carpeta de respaldos automáticos. */
export const EINVOICE_FOLDER = 'comprobantes'
/** Respaldo copiado pero aún sin publicar (falta el espejo de comprobantes). */
const PENDING_SUFFIX = '.pendiente'
/** Espejo de comprobantes junto a una copia manual (USB): <carpeta elegida>/FarmaSys-comprobantes. */
export const USB_EINVOICE_FOLDER = 'FarmaSys-comprobantes'
const MAX_DEPTH = 4

export interface MirrorResult {
  copied: number
  files: number
}

/**
 * Copia los archivos de `src` a `dst` (recursivo) SIN BORRAR NUNCA nada en el destino: los XML y CDR deben
 * conservarse por ley aunque la base se restaure a una fecha anterior.
 *  - `update`: copia los que faltan o cambiaron (tamaño o fecha más nueva). Para respaldar.
 *  - `missing`: solo los que faltan; jamás sobrescribe. Para recuperar tras restaurar.
 * Cada archivo se escribe a un temporal y se renombra: un corte no deja un XML a medias con nombre válido.
 * Se ignoran enlaces simbólicos y temporales.
 */
export function mirrorFolder(src: string, dst: string, mode: 'update' | 'missing', depth = 0): MirrorResult {
  const result: MirrorResult = { copied: 0, files: 0 }
  if (depth > MAX_DEPTH || !existsSync(src)) return result
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.name.endsWith('.tmp') || entry.isSymbolicLink()) continue
    const from = join(src, entry.name)
    const to = join(dst, entry.name)
    if (entry.isDirectory()) {
      const sub = mirrorFolder(from, to, mode, depth + 1)
      result.copied += sub.copied
      result.files += sub.files
      continue
    }
    if (!entry.isFile()) continue
    result.files++
    const a = statSync(from)
    let b: ReturnType<typeof lstatSync> | null = null
    try {
      b = lstatSync(to)
    } catch {
      // No existe en el destino.
    }
    if (b && (mode === 'missing' || (b.size === a.size && b.mtimeMs >= a.mtimeMs))) continue
    if (b && !b.isFile()) continue
    mkdirSync(dst, { recursive: true })
    const tmp = `${to}.tmp`
    copyFileSync(from, tmp)
    utimesSync(tmp, a.atime, a.mtime)
    renameSync(tmp, to)
    result.copied++
  }
  return result
}

/** Crea un respaldo automático en `dir` (base + espejo de comprobantes) y borra los vencidos. */
export function createBackup(dbFile: string, dir: string, reason: BackupReason, now = Date.now(), einvoiceDir: string | null = null): BackupFile & { einvoice: MirrorResult | null } {
  mkdirSync(dir, { recursive: true })
  const file = backupFileName(now, reason)
  const path = join(dir, file)
  // La copia queda con un nombre "pendiente" (invisible para la lista y el calendario) hasta que también se copiaron
  // los comprobantes: si eso falla, no hay respaldo publicado y el calendario lo reintenta al minuto siguiente.
  const staged = `${path}${PENDING_SUFFIX}`
  let sizeBytes: number
  let einvoice: MirrorResult | null
  try {
    sizeBytes = copyDatabase(dbFile, staged).sizeBytes
    // El espejo es acumulativo (no se poda con los 30 días): los comprobantes se conservan siempre.
    einvoice = einvoiceDir ? mirrorFolder(einvoiceDir, join(dir, EINVOICE_FOLDER), 'update') : null
    renameSync(staged, path)
  } catch (e) {
    rmSync(staged, { force: true })
    throw e
  }
  pruneBackups(dir, now)
  return { file, path, at: now, reason, sizeBytes, einvoice }
}

/**
 * Borra los respaldos AUTOMÁTICOS de más de 30 días, conservando siempre los 10 más recientes.
 * Los manuales ("Respaldar ahora"), los de migración y cualquier otro archivo de la carpeta no se tocan.
 */
export function pruneBackups(dir: string, now = Date.now()): number {
  const limit = now - BACKUP_KEEP_DAYS * 86_400_000
  let removed = 0
  listBackups(dir)
    .filter((b) => b.reason !== 'manual')
    .forEach((b, i) => {
      if (i >= BACKUP_KEEP_MIN && b.at < limit) {
        rmSync(b.path, { force: true })
        removed++
      }
    })
  // Temporales propios que dejó un corte de luz (mismo patrón de nombre + .tmp).
  for (const f of readdirSync(dir)) {
    if (f.endsWith('.db.tmp') && FILE_RE.test(f.slice(0, -4))) rmSync(join(dir, f), { force: true })
    if (f.endsWith(`.db${PENDING_SUFFIX}`) && FILE_RE.test(f.slice(0, -PENDING_SUFFIX.length))) rmSync(join(dir, f), { force: true })
    if (f.endsWith(`.db${PENDING_SUFFIX}.tmp`) && FILE_RE.test(f.slice(0, -PENDING_SUFFIX.length - 4))) rmSync(join(dir, f), { force: true })
  }
  return removed
}

/** ¿La ruta apunta a la base viva o a sus archivos auxiliares (o a su carpeta)? Sobrescribirla destruiría los datos. */
export function isLiveDatabasePath(target: string, dbFile: string): boolean {
  const norm = (p: string) => {
    let r = resolve(p)
    try {
      r = realpathSync.native(r)
    } catch {
      // El destino todavía no existe: se compara su carpeta real.
      try {
        r = join(realpathSync.native(dirname(r)), basename(r))
      } catch {
        // Carpeta inexistente: se compara la ruta tal cual.
      }
    }
    return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r
  }
  // Un enlace duro a la base (otro nombre, mismo archivo) también es la base viva.
  try {
    const a = statSync(target)
    const b = statSync(dbFile)
    if (a.ino !== 0 && a.ino === b.ino && a.dev === b.dev) return true
  } catch {
    // El destino no existe todavía.
  }
  const t = norm(target)
  const db = norm(dbFile)
  const dataFolder = norm(dirname(dbFile))
  return t === db || t === `${db}-wal` || t === `${db}-shm` || t === `${db}-journal` || t === dataFolder || t.startsWith(dataFolder + sep)
}

// ---------- Restauración ----------

/**
 * Antes de reemplazar la base: nadie más debe tenerla abierta y el WAL debe quedar volcado en el archivo principal.
 * Se toma un bloqueo EXCLUSIVO (falla si otra conexión la usa) y se hace checkpoint TRUNCATE comprobado; así borrar los
 * archivos auxiliares no pierde transacciones aunque se corte la luz después.
 */
function consolidate(dbFile: string): void {
  const db = new Database(dbFile, { fileMustExist: true, timeout: 2000 })
  try {
    db.pragma('locking_mode = EXCLUSIVE')
    db.exec('BEGIN EXCLUSIVE; COMMIT')
    const [r] = db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number; log: number; checkpointed: number }[]
    if (r && r.busy !== 0) throw new Error('La base de datos todavía está en uso. Cierre otras ventanas de FarmaSys e intente de nuevo.')
  } catch (e) {
    if (e instanceof Error && e.message.includes('en uso')) throw e
    throw new Error('La base de datos todavía está en uso. Cierre otras ventanas de FarmaSys e intente de nuevo.')
  } finally {
    db.close()
  }
}

/** Al arrancar: si un reemplazo se cortó, borra el archivo preparado a medias (la base original sigue intacta). */
export function cleanupInterruptedRestore(dbFile: string): void {
  rmSync(`${dbFile}.restaurando`, { force: true })
}

/** Tablas que debe tener un respaldo de FarmaSys (evita restaurar cualquier archivo .db). */
const REQUIRED_TABLES = ['local_meta', 'profiles', 'products', 'sales', 'inventory_movements']

/**
 * Verifica que el archivo sea un respaldo íntegro de FarmaSys y de una versión que esta app puede abrir
 * (`maxMigrations` = migraciones que conoce la app; un respaldo de una versión más nueva se rechaza).
 */
export function validateBackupFile(file: string, maxMigrations = Number.MAX_SAFE_INTEGER): { ok: true; sizeBytes: number } | { ok: false; reason: string } {
  if (!existsSync(file)) return { ok: false, reason: 'El archivo no existe.' }
  let db: Database.Database | null = null
  try {
    db = new Database(file, { readonly: true, fileMustExist: true })
    const rows = db.pragma('quick_check') as { quick_check: string }[]
    if (rows.length !== 1 || rows[0]?.quick_check !== 'ok') return { ok: false, reason: 'El respaldo está dañado.' }
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name))
    if (!REQUIRED_TABLES.every((t) => tables.has(t)) || !tables.has('__drizzle_migrations')) return { ok: false, reason: 'El archivo no es un respaldo de FarmaSys.' }
    const applied = (db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n
    if (applied > maxMigrations) return { ok: false, reason: 'El respaldo es de una versión más nueva de FarmaSys. Actualice el programa antes de restaurarlo.' }
    return { ok: true, sizeBytes: statSync(file).size }
  } catch {
    return { ok: false, reason: 'El archivo no es un respaldo de FarmaSys o está dañado.' }
  } finally {
    db?.close()
  }
}

/**
 * Reemplaza la base por el respaldo. La base DEBE estar cerrada. Antes guarda una copia de la base actual
 * ("antes de restaurar") para poder deshacer. El reemplazo es por renombrado: un corte no deja una base a medias.
 */
export function swapDatabase(
  dbFile: string,
  backupFile: string,
  safetyDir: string,
  now = Date.now(),
  maxMigrations = Number.MAX_SAFE_INTEGER
): { safetyCopy: string | null } {
  const check = validateBackupFile(backupFile, maxMigrations)
  if (!check.ok) throw new Error(check.reason)
  if (isLiveDatabasePath(backupFile, dbFile)) throw new Error('El respaldo es la propia base de datos.')
  if (existsSync(dbFile)) consolidate(dbFile)
  mkdirSync(safetyDir, { recursive: true })
  let safetyCopy: string | null = null
  if (existsSync(dbFile)) {
    const d = new Date(now + LIMA_OFFSET_MS).toISOString()
    safetyCopy = join(safetyDir, `antes-de-restaurar-${d.slice(0, 10)}_${d.slice(11, 13)}-${d.slice(14, 16)}-${d.slice(17, 19)}.db`)
    copyDatabase(dbFile, safetyCopy)
  }
  const staged = `${dbFile}.restaurando`
  rmSync(staged, { force: true })
  copyDatabase(backupFile, staged)
  for (const ext of ['-wal', '-shm', '-journal']) rmSync(`${dbFile}${ext}`, { force: true })
  renameSync(staged, dbFile)
  const restored = new Database(dbFile)
  try {
    restored.prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('series.verificar', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at").run(new Date(now).toISOString())
  } finally {
    restored.close()
  }
  return { safetyCopy }
}
