import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js'
import type { Db } from '../db/client'
import { newId } from '@shared/ids'
import { SYNC_TABLE_BY_NAME, SYNC_TABLES_IN_ORDER, toCloudRow, toLocalRow, type SyncTable } from './manifest'
import { LOCAL_SETTING_KEYS, LOCAL_SETTING_PREFIXES } from './ops'
import { recoverOrphans, withoutCapture, type OutboxPayload } from './capture'

/**
 * Motor de sincronización (docs/SYNC_FASE10.md §3–§5). Corre en el proceso main con llamadas de red asíncronas
 * y transacciones SQLite cortas: nunca bloquea la venta. Recibe base y credenciales por parámetro (testeable sin Electron).
 */

export interface CloudCredentials {
  url: string
  publishableKey: string
  terminalEmail: string
  terminalPassword: string
}

export type PullScope = 'general' | 'compras' | 'auditoria' | 'costos'
/** Orden de descarga: los costos y compras referencian filas generales. */
export const PULL_ORDER: readonly PullScope[] = ['general', 'compras', 'auditoria', 'costos']

const PUSH_BATCH = 50
const PULL_PAGE = 500
const IMPORT_CHUNK = 300

export interface PushResult {
  sent: number
  applied: number
  rejected: number
  pending: number
}

/** Espera creciente entre reintentos: 30 s, 1, 2, 4… hasta 1 h. */
function backoffMs(attempts: number): number {
  return Math.min(3_600_000, 30_000 * 2 ** Math.max(0, attempts - 1))
}

export class SyncEngine {
  private client: SupabaseClient | null = null
  private signedIn = false
  private channel: RealtimeChannel | null = null

  constructor(
    private readonly db: Db,
    private readonly creds: () => CloudCredentials | null,
    private readonly now: () => number = Date.now
  ) {}

  /** Cliente con la cuenta de máquina de esta PC (sin persistir la sesión en disco). */
  async ensureClient(): Promise<SupabaseClient> {
    const c = this.creds()
    if (!c) throw new Error('La nube no está configurada en esta PC.')
    if (!this.client) {
      this.client = createClient(c.url, c.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false }
      })
    }
    if (!this.signedIn) {
      const { error } = await this.client.auth.signInWithPassword({ email: c.terminalEmail, password: c.terminalPassword })
      if (error) throw new Error(`No se pudo conectar con la nube: ${error.message}`)
      this.signedIn = true
    }
    return this.client
  }

  async close(): Promise<void> {
    if (this.channel) await this.client?.removeChannel(this.channel)
    this.channel = null
    if (this.client && this.signedIn) await this.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
    this.signedIn = false
    this.client = null
  }

  // ---------- Subida ----------

  pendingCount(): number {
    return (this.db.$client.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status IN ('pendiente', 'enviando')").get() as { n: number }).n
  }

  /** Sube un lote del outbox. Devuelve cuántas se aplicaron, rechazaron o quedaron pendientes. */
  async pushOnce(): Promise<PushResult> {
    recoverOrphans(this.db)
    const sql = this.db.$client
    const nowIso = new Date(this.now()).toISOString()
    const batch = sql
      .prepare(
        `SELECT id, payload, attempts FROM outbox WHERE status = 'pendiente' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY created_at, id LIMIT ?`
      )
      .all(nowIso, PUSH_BATCH) as { id: string; payload: string; attempts: number }[]
    const result: PushResult = { sent: batch.length, applied: 0, rejected: 0, pending: 0 }
    if (batch.length === 0) return result
    const client = await this.ensureClient()
    const ops = batch.map((b) => {
      const p = JSON.parse(b.payload) as OutboxPayload
      return { op_id: p.op_id, op_type: p.op_type, author_id: p.author_id, rows: p.rows }
    })
    const attempts = new Map(batch.map((b) => [b.id, b.attempts]))
    const { data, error } = await client.rpc('sync_push', { p_ops: ops })
    if (error) {
      // Sin respuesta confiable: se reintenta todo el lote más tarde (la idempotencia evita duplicados).
      const mark = sql.prepare('UPDATE outbox SET attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?')
      sql.transaction(() => {
        for (const b of batch) mark.run(new Date(this.now() + backoffMs(b.attempts + 1)).toISOString(), error.message, b.id)
      })()
      throw new Error(`No se pudo subir a la nube: ${error.message}`)
    }
    const confirm = sql.prepare("UPDATE outbox SET status = 'confirmada', confirmed_at = ?, last_error = NULL WHERE id = ?")
    const reject = sql.prepare("UPDATE outbox SET status = 'rechazada', last_error = ?, attempts = attempts + 1 WHERE id = ?")
    const later = sql.prepare("UPDATE outbox SET status = 'pendiente', last_error = ?, attempts = attempts + 1, next_attempt_at = ? WHERE id = ?")
    sql.transaction(() => {
      for (const r of data as { op_id: string; status: string; error?: string }[]) {
        if (r.status === 'aplicada') {
          confirm.run(nowIso, r.op_id)
          result.applied++
        } else if (r.status === 'pendiente') {
          const n = (attempts.get(r.op_id) ?? 0) + 1
          later.run(r.error ?? null, new Date(this.now() + backoffMs(n)).toISOString(), r.op_id)
          result.pending++
        } else {
          reject.run(r.error ?? 'Rechazada por la nube', r.op_id)
          result.rejected++
        }
      }
    })()
    return result
  }

  /** Sube todo lo que esté listo (varios lotes). */
  async pushAll(): Promise<PushResult> {
    const total: PushResult = { sent: 0, applied: 0, rejected: 0, pending: 0 }
    for (;;) {
      const r = await this.pushOnce()
      total.sent += r.sent
      total.applied += r.applied
      total.rejected += r.rejected
      total.pending += r.pending
      if (r.sent < PUSH_BATCH || r.applied + r.rejected === 0) return total
    }
  }

  // ---------- Descarga ----------

  private cursor(scope: string): number {
    const row = this.db.$client.prepare('SELECT cursor FROM sync_cursors WHERE scope = ?').get(scope) as { cursor: number } | undefined
    return row?.cursor ?? 0
  }

  setCursor(scope: string, seq: number): void {
    this.db.$client
      .prepare('INSERT INTO sync_cursors (scope, cursor, updated_at) VALUES (?, ?, ?) ON CONFLICT(scope) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at')
      .run(scope, seq, new Date(this.now()).toISOString())
  }

  /** Descarga y aplica todas las páginas nuevas de un alcance. Devuelve cuántas filas aplicó. */
  async pullScope(scope: PullScope): Promise<number> {
    const client = await this.ensureClient()
    let applied = 0
    for (;;) {
      const from = this.cursor(scope)
      const { data, error } = await client.rpc('sync_pull', { p_scope: scope, p_cursor: from, p_limit: PULL_PAGE })
      if (error) throw new Error(`No se pudo descargar de la nube: ${error.message}`)
      const rows = (data ?? []) as { seq: number; tbl: string; row_id: string; data: Record<string, unknown> }[]
      if (rows.length === 0) return applied
      applied += this.applyPage(scope, rows)
      if (rows.length < PULL_PAGE) return applied
    }
  }

  async pullAll(scopes: readonly PullScope[]): Promise<number> {
    let n = 0
    for (const s of PULL_ORDER) if (scopes.includes(s)) n += await this.pullScope(s)
    return n
  }

  /**
   * Aplica una página en UNA transacción (con el cursor), sin capturar y con las claves foráneas diferidas
   * (el orden dentro de la página no importa). Si la página entera falla (p. ej. una fila cuyo padre todavía no bajó),
   * se aplica fila por fila y las que no entran se guardan COMPLETAS en sync_inbox para reintentarlas después:
   * el cursor avanza y no se pierde nada.
   */
  applyPage(scope: string, rows: { seq: number; tbl: string; row_id: string; data: Record<string, unknown> }[]): number {
    const sql = this.db.$client
    const last = rows[rows.length - 1]!.seq
    const at = new Date(this.now()).toISOString()
    const touched = { lots: new Map<string, { branch: string; lot: string; product: string }>(), products: new Set<string>(), series: new Set<string>() }
    let applied = 0
    try {
      withoutCapture(() =>
        sql.transaction(() => {
          sql.pragma('defer_foreign_keys = ON')
          for (const r of rows) this.applyRow(r, touched)
          this.rebuildBalances([...touched.lots.values()], at)
          this.fixSeries(touched.series)
          this.setCursor(scope, last)
        })()
      )
      applied = rows.length
    } catch {
      touched.lots.clear()
      touched.products.clear()
      touched.series.clear()
      withoutCapture(() =>
        sql.transaction(() => {
          const park = sql.prepare('INSERT INTO sync_inbox (scope, seq, tbl, row_id, data, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          for (const r of rows) {
            try {
              sql.transaction(() => this.applyRow(r, touched))()
              applied++
            } catch (e) {
              park.run(scope, r.seq, r.tbl, r.row_id, JSON.stringify(r.data), e instanceof Error ? e.message : String(e), at)
            }
          }
          this.rebuildBalances([...touched.lots.values()], at)
          this.fixSeries(touched.series)
          this.setCursor(scope, last)
        })()
      )
    }
    applied += this.retryInbox(touched)
    if (touched.products.size > 0) this.onProductsChanged?.([...touched.products])
    if (this.securityTouched) {
      this.securityTouched = false
      this.onSecurityChanged?.()
    }
    return applied
  }

  /** Reintenta las filas en espera (en orden de llegada); las que entran salen de la bandeja. */
  retryInbox(touched = { lots: new Map<string, { branch: string; lot: string; product: string }>(), products: new Set<string>(), series: new Set<string>() }): number {
    const sql = this.db.$client
    let applied = 0
    for (let pass = 0; pass < 5; pass++) {
      // Las que fallaron muchas veces (p. ej. choque de clave natural con un registro local) dejan de reintentarse en
      // cada página; quedan a la vista en la bandeja para revisión.
      const pending = sql.prepare('SELECT id, seq, tbl, row_id, data FROM sync_inbox WHERE attempts < 20 ORDER BY seq, id').all() as {
        id: number; seq: number; tbl: string; row_id: string; data: string
      }[]
      if (pending.length === 0) break
      let progress = 0
      withoutCapture(() =>
        sql.transaction(() => {
          for (const p of pending) {
            try {
              sql.transaction(() => this.applyRow({ seq: p.seq, tbl: p.tbl, row_id: p.row_id, data: JSON.parse(p.data) as Record<string, unknown> }, touched))()
              sql.prepare('DELETE FROM sync_inbox WHERE id = ?').run(p.id)
              progress++
            } catch (e) {
              sql.prepare('UPDATE sync_inbox SET attempts = attempts + 1, error = ? WHERE id = ?').run(e instanceof Error ? e.message : String(e), p.id)
            }
          }
          this.rebuildBalances([...touched.lots.values()], new Date(this.now()).toISOString())
          this.fixSeries(touched.series)
        })()
      )
      applied += progress
      if (progress === 0) break
    }
    return applied
  }

  inboxCount(): number {
    return (this.db.$client.prepare('SELECT COUNT(*) AS n FROM sync_inbox').get() as { n: number }).n
  }

  private applyRow(
    r: { seq: number; tbl: string; row_id: string; data: Record<string, unknown> },
    touched: { lots: Map<string, { branch: string; lot: string; product: string }>; products: Set<string>; series: Set<string> }
  ): void {
    const table = SYNC_TABLE_BY_NAME.get(r.tbl)
    if (!table) return
    // Una foto más vieja (p. ej. reintentada desde la bandeja) nunca pisa una más nueva ya aplicada.
    const sql = this.db.$client
    const version = sql.prepare('SELECT seq FROM sync_row_versions WHERE tbl = ? AND row_id = ?').get(r.tbl, r.row_id) as { seq: number } | undefined
    if (version && version.seq >= r.seq) return
    this.writeLocal(table, toLocalRow(table, r.data))
    sql
      .prepare('INSERT INTO sync_row_versions (tbl, row_id, seq) VALUES (?, ?, ?) ON CONFLICT(tbl, row_id) DO UPDATE SET seq = excluded.seq')
      .run(r.tbl, r.row_id, r.seq)
    if (r.tbl === 'inventory_movements') {
      const d = r.data as { branch_id: string; lot_id: string; product_id: string }
      touched.lots.set(`${d.branch_id}|${d.lot_id}`, { branch: d.branch_id, lot: d.lot_id, product: d.product_id })
    }
    if (r.tbl === 'sales' || r.tbl === 'document_series') touched.series.add(String((r.data as { series: string }).series))
    if (r.tbl === 'profiles' || r.tbl === 'roles' || r.tbl === 'role_permissions') this.securityTouched = true
    if (r.tbl === 'products' || r.tbl === 'product_barcodes') {
      touched.products.add(r.tbl === 'product_barcodes' ? String((r.data as { product_id: string }).product_id) : r.row_id)
    }
  }

  /** Para reindexar la búsqueda de productos (lo conecta el proceso main). */
  onProductsChanged?: (ids: string[]) => void

  /** Llegaron usuarios, roles o permisos: la sesión abierta debe refrescarse (o cerrarse si la desactivaron). */
  onSecurityChanged?: () => void
  private securityTouched = false

  /** Escribe una fila descargada: solo inserción → se ignora si ya existe; mutable → upsert completo. */
  private writeLocal(table: SyncTable, input: Record<string, unknown>): void {
    let row = input
    if (table.name === 'settings') {
      const key = String(row['key'] ?? '')
      if (LOCAL_SETTING_KEYS.includes(key) || LOCAL_SETTING_PREFIXES.some((p) => key.startsWith(p))) return
    }
    if (table.name === 'document_series') row = this.monotonicSeries(row)
    const cols = Object.keys(row)
    const names = cols.map((c) => `"${c}"`).join(', ')
    const params = cols.map(() => '?').join(', ')
    const values = cols.map((c) => row[c])
    if (table.appendOnly) {
      this.db.$client.prepare(`INSERT OR IGNORE INTO ${table.name} (${names}) VALUES (${params})`).run(...values)
      return
    }
    const updates = cols.filter((c) => c !== 'id').map((c) => `"${c}" = excluded."${c}"`).join(', ')
    this.db.$client
      .prepare(`INSERT INTO ${table.name} (${names}) VALUES (${params}) ON CONFLICT(id) DO UPDATE SET ${updates}`)
      .run(...values)
  }

  /**
   * El correlativo local nunca retrocede: máximo entre el local, el descargado y el siguiente a las ventas que esta PC
   * ya tiene en esa serie (aunque aún no hayan subido). Evita reutilizar un número tras una descarga antigua.
   */
  private monotonicSeries(row: Record<string, unknown>): Record<string, unknown> {
    const sql = this.db.$client
    const local = sql.prepare('SELECT next_number FROM document_series WHERE id = ?').get(row['id']) as { next_number: number } | undefined
    const used = sql.prepare('SELECT MAX(number) AS n FROM sales WHERE series = ?').get(row['series']) as { n: number | null }
    const next = Math.max(Number(row['next_number'] ?? 1), local?.next_number ?? 1, (used.n ?? 0) + 1)
    return { ...row, next_number: next }
  }

  /**
   * Tras aplicar una página: el correlativo de cada serie tocada queda en MAX(actual, última venta + 1), aunque la serie
   * haya llegado ANTES que sus ventas en la misma página.
   */
  private fixSeries(series: Set<string>): void {
    if (series.size === 0) return
    const stmt = this.db.$client.prepare(
      `UPDATE document_series SET next_number = MAX(next_number, COALESCE((SELECT MAX(number) FROM sales WHERE sales.series = document_series.series), 0) + 1)
       WHERE series = ?`
    )
    for (const s of series) stmt.run(s)
  }

  /** Recalcula el saldo cacheado de los lotes tocados desde el kardex (nunca se edita stock a mano). */
  private rebuildBalances(lots: { branch: string; lot: string; product: string }[], at: string): void {
    const stmt = this.db.$client.prepare(
      `INSERT INTO stock_balances (branch_id, lot_id, product_id, qty_base, updated_at)
       VALUES (@branch, @lot, @product, (SELECT COALESCE(SUM(qty_base), 0) FROM inventory_movements WHERE branch_id = @branch AND lot_id = @lot AND deleted_at IS NULL), @at)
       ON CONFLICT(branch_id, lot_id) DO UPDATE SET qty_base = excluded.qty_base, updated_at = excluded.updated_at`
    )
    for (const l of lots) stmt.run({ ...l, at })
  }

  // ---------- Carga inicial (al crear la organización) ----------

  /**
   * Sube TODAS las filas locales como operaciones 'nube.importar', tabla por tabla en orden de dependencias.
   * Reanudable: el avance (tabla e id) se guarda en local_meta y las filas se reenvían sin duplicar.
   */
  async importAll(onProgress?: (done: number, table: string) => void): Promise<number> {
    const client = await this.ensureClient()
    const sql = this.db.$client
    const progress = this.importProgress()
    let started = progress === null
    let done = 0
    for (const table of SYNC_TABLES_IN_ORDER) {
      if (!started && progress && table.name !== progress.table) continue
      let lastId = started || !progress ? '' : progress.lastId
      started = true
      for (;;) {
        const rows = sql.prepare(`SELECT * FROM ${table.name} WHERE id > ? ORDER BY id LIMIT ?`).all(lastId, IMPORT_CHUNK) as Record<string, unknown>[]
        if (rows.length === 0) break
        const cloud = rows
          .filter((r) => table.name !== 'settings' || !isLocalSetting(String(r['key'])))
          .map((r) => ({ t: table.name, r: toCloudRow(table, r) }))
        if (cloud.length > 0) {
          const op = { op_id: newId(), op_type: 'nube.importar', author_id: null, rows: cloud }
          const { data, error } = await client.rpc('sync_push', { p_ops: [op] })
          if (error) throw new Error(`Falló la carga inicial (${table.name}): ${error.message}`)
          const res = (data as { status: string; error?: string }[])[0]
          if (res?.status !== 'aplicada') throw new Error(`Falló la carga inicial (${table.name}): ${res?.error ?? 'sin respuesta'}`)
        }
        lastId = String(rows[rows.length - 1]!['id'])
        this.saveImportProgress(table.name, lastId)
        done += rows.length
        onProgress?.(done, table.name)
        if (rows.length < IMPORT_CHUNK) break
      }
    }
    this.saveImportProgress('__fin__', '')
    return done
  }

  importProgress(): { table: string; lastId: string } | null {
    const row = this.db.$client.prepare("SELECT value FROM local_meta WHERE key = 'nube.importacion'").get() as { value: string } | undefined
    return row ? (JSON.parse(row.value) as { table: string; lastId: string }) : null
  }

  private saveImportProgress(table: string, lastId: string): void {
    this.db.$client
      .prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('nube.importacion', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(JSON.stringify({ table, lastId }), new Date(this.now()).toISOString())
  }

  /**
   * Activa la organización. Los cursores NO se saltan: el servidor pudo corregir filas al importar (p. ej. vincular
   * al dueño con su cuenta), así que la PC descarga su versión autoritativa con un pull normal.
   */
  async finishBootstrap(): Promise<void> {
    const client = await this.ensureClient()
    const { error } = await client.rpc('finish_bootstrap')
    if (error) throw new Error(`No se pudo activar la organización: ${error.message}`)
  }

  // ---------- Realtime ----------

  /** Despertador: cuando cambia una cabeza de secuencia, llama a `onWake` (que dispara un pull). */
  async listen(onWake: () => void): Promise<void> {
    const client = await this.ensureClient()
    if (this.channel) return
    this.channel = client
      .channel('sync-heads')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_heads' }, () => onWake())
      .subscribe()
  }
}

function isLocalSetting(key: string): boolean {
  return LOCAL_SETTING_KEYS.includes(key) || LOCAL_SETTING_PREFIXES.some((p) => key.startsWith(p))
}
