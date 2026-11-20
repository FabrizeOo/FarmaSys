import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import * as schema from './schema'
import { registerCaptureFunctions } from '../sync/capture'

export type Sqlite = Database.Database
export type Db = BetterSQLite3Database<typeof schema> & { $client: Sqlite }

/** Ajustes de SQLite pensados para una PC de caja: WAL, integridad referencial y espera ante bloqueos. */
export function applyPragmas(sqlite: Sqlite): void {
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('synchronous = NORMAL')
  sqlite.pragma('foreign_keys = ON')
  // Sin esto, INSERT OR REPLACE borraría filas sin disparar los triggers de solo inserción.
  sqlite.pragma('recursive_triggers = ON')
  sqlite.pragma('busy_timeout = 5000')
  // Caché moderada (~16 MB) para no castigar PCs con poca memoria.
  sqlite.pragma('cache_size = -16000')
  sqlite.pragma('temp_store = MEMORY')
}

export function openDatabase(file: string, options: { readonly?: boolean } = {}): Db {
  const sqlite = new Database(file, { readonly: options.readonly ?? false, fileMustExist: options.readonly ?? false })
  if (!options.readonly) {
    applyPragmas(sqlite)
    // Los triggers de captura (sincronización) llaman a estas funciones: deben existir en toda conexión que escribe.
    registerCaptureFunctions(sqlite)
  } else sqlite.pragma('busy_timeout = 5000')
  return drizzle({ client: sqlite, schema, casing: 'snake_case' }) as Db
}

let current: Db | null = null

export function setDb(db: Db): void {
  current = db
}

/** La base abierta, o null (p. ej. en tests del despachador sin base). */
export function tryGetDb(): Db | null {
  return current
}

export function getDb(): Db {
  if (!current) throw new Error('La base de datos todavía no está abierta')
  return current
}

export function closeDb(): void {
  if (current) {
    current.$client.close()
    current = null
  }
}
