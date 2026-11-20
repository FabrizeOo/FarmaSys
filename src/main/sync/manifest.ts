import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core'
import * as schema from '../db/schema'

/**
 * Manifiesto de tablas sincronizables, derivado del esquema Drizzle (una sola fuente de verdad):
 * lo usan el generador del esquema de Postgres, la captura local y la conversión de tipos al subir/bajar.
 * Sincronizable = tiene las columnas comunes (synced_at). Las demás son solo locales.
 */

export type ColumnKind = 'text' | 'int' | 'bool' | 'json'

export interface SyncColumn {
  /** Nombre en la base (snake_case). */
  name: string
  kind: ColumnKind
  notNull: boolean
  primary: boolean
  default: string | number | boolean | null
}

export interface SyncIndex {
  name: string
  unique: boolean
  columns: string[]
}

export interface SyncTable {
  name: string
  columns: SyncColumn[]
  indexes: SyncIndex[]
  /** Solo inserción: el servidor rechaza cualquier cambio posterior de sus columnas. */
  appendOnly: boolean
  /** Alcance de descarga: 'costos' solo baja a quien tiene costos.ver. */
  scope: 'general' | 'costos'
  /** Puede tener branch_id nulo (dato global de la organización). */
  global: boolean
  /** Tablas a las que referencia (claves foráneas locales), para ordenar la carga inicial. */
  dependsOn: string[]
}

/** Mismas tablas que protege la migración local 0002 (triggers de solo inserción). */
export const APPEND_ONLY_TABLES = new Set([
  'inventory_movements', 'audit_log', 'sales', 'sale_items', 'sale_item_lots', 'sale_payments',
  'sale_voids', 'sale_returns', 'sale_return_items', 'controlled_records'
])

export const COST_TABLES = new Set(['movement_costs', 'sale_item_costs', 'purchase_item_costs'])

/** Datos de la organización sin sucursal (catálogo, usuarios, configuración global). */
export const GLOBAL_TABLES = new Set([
  'branches', 'roles', 'role_permissions', 'profiles', 'categories', 'laboratories', 'products', 'product_units',
  'product_barcodes', 'price_history', 'lots', 'suppliers', 'customers', 'settings', 'audit_log'
])

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

function kindOf(columnType: string): ColumnKind {
  if (columnType === 'SQLiteBoolean') return 'bool'
  if (columnType === 'SQLiteTextJson') return 'json'
  if (columnType.startsWith('SQLiteInteger')) return 'int'
  return 'text'
}

function build(): SyncTable[] {
  const out: SyncTable[] = []
  for (const value of Object.values(schema)) {
    if (!(value instanceof SQLiteTable)) continue
    const cfg = getTableConfig(value)
    const columns: SyncColumn[] = cfg.columns.map((c) => ({
      name: snake(c.name),
      kind: kindOf(c.columnType),
      notNull: c.notNull,
      primary: c.primary,
      default: c.default === undefined ? null : (c.default as string | number | boolean)
    }))
    if (!columns.some((c) => c.name === 'synced_at')) continue
    out.push({
      name: cfg.name,
      columns,
      indexes: cfg.indexes.map((i) => ({
        name: i.config.name,
        unique: !!i.config.unique,
        columns: i.config.columns.map((c) => snake((c as { name: string }).name))
      })),
      appendOnly: APPEND_ONLY_TABLES.has(cfg.name),
      scope: COST_TABLES.has(cfg.name) ? 'costos' : 'general',
      global: GLOBAL_TABLES.has(cfg.name),
      dependsOn: [...new Set(cfg.foreignKeys.map((fk) => getTableConfig(fk.reference().foreignTable).name).filter((n) => n !== cfg.name))]
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export const SYNC_TABLES: readonly SyncTable[] = build()
export const SYNC_TABLE_BY_NAME: ReadonlyMap<string, SyncTable> = new Map(SYNC_TABLES.map((t) => [t.name, t]))

/** Tablas en orden de dependencias (padres primero): orden de la carga inicial. */
export const SYNC_TABLES_IN_ORDER: readonly SyncTable[] = (() => {
  const done = new Set<string>()
  const out: SyncTable[] = []
  const visit = (t: SyncTable, stack: Set<string>) => {
    if (done.has(t.name) || stack.has(t.name)) return
    stack.add(t.name)
    for (const d of t.dependsOn) {
      const dep = SYNC_TABLE_BY_NAME.get(d)
      if (dep) visit(dep, stack)
    }
    stack.delete(t.name)
    done.add(t.name)
    out.push(t)
  }
  for (const t of SYNC_TABLES) visit(t, new Set())
  return out
})()

/** Fila de SQLite → JSON para la nube (booleanos reales, JSON parseado). `synced_at` es solo local. */
export function toCloudRow(table: SyncTable, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of table.columns) {
    if (c.name === 'synced_at') continue
    const v = row[c.name]
    if (v === null || v === undefined) out[c.name] = null
    else if (c.kind === 'bool') out[c.name] = v === 1 || v === true
    else if (c.kind === 'json') out[c.name] = typeof v === 'string' ? JSON.parse(v) : v
    else out[c.name] = v
  }
  return out
}

/** Fila de la nube → valores para SQLite (0/1, JSON en texto). Ignora columnas desconocidas. */
export function toLocalRow(table: SyncTable, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of table.columns) {
    if (c.name === 'synced_at' || !(c.name in row)) continue
    const v = row[c.name]
    if (v === null || v === undefined) out[c.name] = null
    else if (c.kind === 'bool') out[c.name] = v ? 1 : 0
    else if (c.kind === 'json') out[c.name] = typeof v === 'string' ? v : JSON.stringify(v)
    else if (c.kind === 'int') out[c.name] = typeof v === 'string' ? Number(v) : v
    else out[c.name] = v
  }
  return out
}
