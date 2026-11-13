import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import type { Db } from './client'

interface Journal {
  entries: { idx: number; tag: string; when: number }[]
}

export interface MigrationResult {
  applied: number
  total: number
  backupFile: string | null
  schemaVersion: string
}

function readJournal(folder: string): Journal {
  return JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as Journal
}

function appliedCount(db: Db): number {
  const exists = db.$client
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'")
    .get()
  if (!exists) return 0
  const row = db.$client.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }
  return row.n
}

/**
 * Aplica las migraciones pendientes. Si la base ya tenía datos y hay migraciones nuevas,
 * primero guarda una copia exacta (VACUUM INTO) para poder volver atrás si algo falla.
 */
export function runMigrations(db: Db, folder: string, backupFileFor: (tag: string) => string): MigrationResult {
  const journal = readJournal(folder)
  const total = journal.entries.length
  const before = appliedCount(db)
  let backupFile: string | null = null

  if (before > 0 && before < total) {
    backupFile = backupFileFor(`antes-de-migrar-${before}-a-${total}`)
    if (!existsSync(backupFile)) {
      db.$client.prepare('VACUUM INTO ?').run(backupFile)
    }
  }

  migrate(db, { migrationsFolder: folder })
  const after = appliedCount(db)
  const last = journal.entries.at(-1)
  return { applied: after - before, total, backupFile, schemaVersion: last ? last.tag : 'vacio' }
}
