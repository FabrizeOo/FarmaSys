import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { Db, Sqlite } from '../db/client'
import { newId } from '@shared/ids'
import { SYNC_TABLE_BY_NAME, toCloudRow } from './manifest'
import { SYNC_OPS } from './ops'
import { installCaptureTriggers, removeCaptureTriggers } from './triggers'

/**
 * Captura de operaciones (docs/SYNC_FASE10.md §1).
 * Los triggers de 0008_triggers_captura.sql llaman a fs_capture_on()/fs_current_op(), que leen este AsyncLocalStorage:
 * better-sqlite3 es síncrono, así que el trigger corre en la misma pila que el código que escribe y ve SU operación,
 * aunque haya otras llamadas IPC en curso esperando (p. ej. argon2).
 */
interface OpContext {
  opId: string | null
  capture: boolean
}

const als = new AsyncLocalStorage<OpContext>()
/** Captura activa por conexión: solo con la nube conectada (una sola PC sin nube no paga ningún costo). */
const enabled = new WeakMap<Sqlite, boolean>()
/** Operaciones en curso (el barrido de huérfanas no las toca). */
const active = new Set<string>()

const META_KEY = 'sync.captura'

export function registerCaptureFunctions(sqlite: Sqlite): void {
  sqlite.function('fs_current_op', { deterministic: false }, () => als.getStore()?.opId ?? null)
  sqlite.function('fs_capture_on', { deterministic: false }, () =>
    enabled.get(sqlite) === true && als.getStore()?.capture !== false ? 1 : 0
  )
}

/** Lee el estado guardado (al abrir la base, después de migrar). */
export function loadCaptureState(db: Db): void {
  const exists = db.$client.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_meta'").get()
  const row = exists ? (db.$client.prepare('SELECT value FROM local_meta WHERE key = ?').get(META_KEY) as { value: string } | undefined) : undefined
  const on = row?.value === '1'
  // Tras una actualización de la app el esquema puede cambiar: reinstala los triggers si hace falta.
  if (on) installCaptureTriggers(db)
  enabled.set(db.$client, on)
}

export function isCaptureEnabled(db: Db): boolean {
  return enabled.get(db.$client) === true
}

export function setCaptureEnabled(db: Db, on: boolean, at = new Date().toISOString()): void {
  if (on) installCaptureTriggers(db, at)
  else removeCaptureTriggers(db)
  db.$client
    .prepare('INSERT INTO local_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(META_KEY, on ? '1' : '0', at)
  enabled.set(db.$client, on)
}

/** Ejecuta sin capturar (aplicar datos descargados, sembrar datos de prueba). */
export function withoutCapture<T>(fn: () => T): T {
  return als.run({ opId: null, capture: false }, fn)
}

export interface OpMeta {
  opType: string
  authorId: string | null
  terminalId: string | null
}

/**
 * Ejecuta una operación de negocio: registra el sobre ANTES (recuperable tras un corte), corre `fn` con su op_id en
 * contexto y, al terminar (con éxito o con error: lo ya confirmado en SQLite debe subir igual), la empaqueta en el outbox.
 * `authorAfter` permite fijar el autor al final (p. ej. el ingreso, cuando la sesión nace dentro de la operación).
 */
export async function runOp<T>(db: Db, meta: OpMeta, fn: () => T | Promise<T>, authorAfter?: () => string | null): Promise<T> {
  if (!isCaptureEnabled(db)) return fn()
  const opId = newId()
  active.add(opId)
  if (meta.opType in SYNC_OPS) {
    db.$client
      .prepare('INSERT INTO sync_envelope (op_id, op_type, author_id, terminal_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(opId, meta.opType, meta.authorId, meta.terminalId, new Date().toISOString())
  }
  try {
    return await als.run({ opId, capture: true }, fn)
  } finally {
    active.delete(opId)
    const author = authorAfter?.() ?? meta.authorId
    try {
      finalizeOp(db, opId, { ...meta, authorId: author })
    } catch {
      // Queda en sync_capture: el barrido la empaqueta después.
    }
  }
}

export interface OutboxPayload {
  op_id: string
  op_type: string
  author_id: string | null
  terminal_id: string | null
  created_at: string
  rows: { t: string; r: Record<string, unknown> }[]
}

/** Arma el payload con la ÚLTIMA foto de cada fila (tabla + id), en el orden en que aparecieron. */
function buildRows(captures: { tbl: string; row_id: string; data: string }[]): OutboxPayload['rows'] {
  const latest = new Map<string, { t: string; data: string }>()
  for (const c of captures) {
    const key = `${c.tbl}|${c.row_id}`
    if (latest.has(key)) latest.delete(key)
    latest.set(key, { t: c.tbl, data: c.data })
  }
  const rows: OutboxPayload['rows'] = []
  for (const { t, data } of latest.values()) {
    const table = SYNC_TABLE_BY_NAME.get(t)
    if (!table) continue
    rows.push({ t, r: toCloudRow(table, JSON.parse(data) as Record<string, unknown>) })
  }
  return rows
}

export function payloadHash(rows: OutboxPayload['rows']): string {
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex')
}

/** Empaqueta las capturas de una operación en el outbox (una transacción). Sin capturas: descarta el sobre. */
export function finalizeOp(db: Db, opId: string, fallback: OpMeta): void {
  const sql = db.$client
  sql.transaction(() => {
    const captures = sql.prepare('SELECT tbl, row_id, data FROM sync_capture WHERE op_id = ? ORDER BY seq').all(opId) as {
      tbl: string
      row_id: string
      data: string
    }[]
    const env = sql.prepare('SELECT op_type, author_id, terminal_id, created_at FROM sync_envelope WHERE op_id = ?').get(opId) as
      | { op_type: string; author_id: string | null; terminal_id: string | null; created_at: string }
      | undefined
    if (captures.length > 0) {
      // Escrituras tardías de una operación ya empaquetada (trabajo que heredó el contexto): van en una operación nueva
      // del mismo tipo; reutilizar el id chocaría con el outbox (y el servidor rechazaría el contenido distinto).
      const already = sql.prepare('SELECT op_type, payload FROM outbox WHERE id = ?').get(opId) as { op_type: string; payload: string } | undefined
      if (already) {
        const prev = JSON.parse(already.payload) as OutboxPayload
        const fresh = newId()
        sql.prepare('UPDATE sync_capture SET op_id = ? WHERE op_id = ?').run(fresh, opId)
        sql.prepare('INSERT INTO sync_envelope (op_id, op_type, author_id, terminal_id, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(fresh, already.op_type, prev.author_id, prev.terminal_id, new Date().toISOString())
        finalizeOp(db, fresh, fallback)
        return
      }
      const payload: OutboxPayload = {
        op_id: opId,
        op_type: env?.op_type ?? fallback.opType,
        author_id: fallback.authorId ?? env?.author_id ?? null,
        terminal_id: env?.terminal_id ?? fallback.terminalId,
        created_at: env?.created_at ?? new Date().toISOString(),
        rows: buildRows(captures)
      }
      sql
        .prepare(
          `INSERT INTO outbox (id, op_type, payload, payload_hash, status, attempts, created_at)
           VALUES (?, ?, ?, ?, 'pendiente', 0, ?) ON CONFLICT(id) DO NOTHING`
        )
        .run(opId, payload.op_type, JSON.stringify(payload), payloadHash(payload.rows), payload.created_at)
      sql.prepare('DELETE FROM sync_capture WHERE op_id = ?').run(opId)
    }
    sql.prepare('DELETE FROM sync_envelope WHERE op_id = ?').run(opId)
  })()
}

/**
 * Empaqueta lo que quedó sin empaquetar (corte de luz, error al finalizar) con su sobre original.
 * Capturas sin operación (escrituras fuera de una llamada IPC no previstas) se publican como 'sistema.huerfana':
 * el servidor las rechaza y quedan visibles en la lista de rechazadas, en vez de perderse en silencio.
 */
export function recoverOrphans(db: Db): number {
  const sql = db.$client
  const ops = sql.prepare('SELECT DISTINCT op_id FROM sync_capture WHERE op_id IS NOT NULL').all() as { op_id: string }[]
  let n = 0
  for (const { op_id } of ops) {
    if (active.has(op_id)) continue
    finalizeOp(db, op_id, { opType: 'desconocida', authorId: null, terminalId: null })
    n++
  }
  const stale = sql.prepare('SELECT op_id FROM sync_envelope').all() as { op_id: string }[]
  for (const { op_id } of stale) if (!active.has(op_id)) sql.prepare('DELETE FROM sync_envelope WHERE op_id = ?').run(op_id)
  const loose = sql.prepare('SELECT COUNT(*) AS n FROM sync_capture WHERE op_id IS NULL').get() as { n: number }
  if (loose.n > 0) {
    const opId = newId()
    sql.prepare('UPDATE sync_capture SET op_id = ? WHERE op_id IS NULL').run(opId)
    finalizeOp(db, opId, { opType: 'sistema.huerfana', authorId: null, terminalId: null })
    n++
  }
  return n
}

/** Para tests: operaciones en curso. */
export function activeOps(): number {
  return active.size
}
