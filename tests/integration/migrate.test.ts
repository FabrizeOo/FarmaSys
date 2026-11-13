import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../../src/main/db/client'
import { runMigrations } from '../../src/main/db/migrate'

const migrationsFolder = fileURLToPath(new URL('../../src/main/db/migrations/', import.meta.url))
const journal = JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as {
  entries: { tag: string }[]
}

describe('SQLite real: openDatabase y runMigrations', () => {
  let directory: string
  let filename: string
  let db: Db | undefined

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'farmasys-migrate-test-'))
    filename = join(directory, 'database.sqlite')
    db = openDatabase(filename)
  })

  afterEach(() => {
    try {
      if (db?.$client.open) db.$client.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function database(): Db {
    if (!db) throw new Error('La prueba no abrio su base temporal')
    return db
  }

  it('aplica todas las migraciones reales y la segunda ejecucion aplica cero sin perder datos', () => {
    const backupFileFor = vi.fn((tag: string) => join(directory, `${tag}.sqlite`))
    const first = runMigrations(database(), migrationsFolder, backupFileFor)
    expect(journal.entries.length).toBeGreaterThan(0)
    expect(first).toEqual({
      applied: journal.entries.length, total: journal.entries.length,
      backupFile: null, schemaVersion: journal.entries.at(-1)!.tag
    })
    const sqlite = database().$client
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get()).toEqual({ n: journal.entries.length })
    sqlite.prepare('INSERT INTO local_meta (key, value, updated_at) VALUES (?, ?, ?)')
      .run('persistencia', 'conservar', '2026-11-13T12:00:00.000Z')
    const ledger = sqlite.prepare('SELECT * FROM __drizzle_migrations ORDER BY id').all()
    expect(runMigrations(database(), migrationsFolder, backupFileFor)).toEqual({ ...first, applied: 0 })
    expect(sqlite.prepare('SELECT * FROM __drizzle_migrations ORDER BY id').all()).toEqual(ledger)
    expect(sqlite.prepare('SELECT value FROM local_meta WHERE key = ?').get('persistencia')).toEqual({ value: 'conservar' })
    expect(backupFileFor).not.toHaveBeenCalled()
  })

  it('persiste el esquema y el registro al cerrar y reabrir el archivo', () => {
    const backupFileFor = vi.fn((tag: string) => join(directory, `${tag}.sqlite`))
    runMigrations(database(), migrationsFolder, backupFileFor)
    database().$client.close()
    db = openDatabase(filename)
    expect(runMigrations(database(), migrationsFolder, backupFileFor).applied).toBe(0)
    expect(database().$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
      .toEqual(expect.arrayContaining([{ name: 'settings' }, { name: 'local_meta' }]))
    expect(backupFileFor).not.toHaveBeenCalled()
  })

  it('activa WAL y foreign_keys en cada conexion y hace cumplir las referencias', () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        database().$client.close()
        db = openDatabase(filename)
      }
      const sqlite = database().$client
      expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal')
      expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
      expect(sqlite.pragma('busy_timeout', { simple: true })).toBe(5000)
      sqlite.exec('CREATE TEMP TABLE parent (id INTEGER PRIMARY KEY); CREATE TEMP TABLE child (parent_id INTEGER REFERENCES parent(id))')
      expect(() => sqlite.prepare('INSERT INTO child VALUES (?)').run(999)).toThrow(/FOREIGN KEY/)
      sqlite.prepare('INSERT INTO parent VALUES (?)').run(1)
      expect(() => sqlite.prepare('INSERT INTO child VALUES (?)').run(1)).not.toThrow()
    }
  })

  it('no marca migraciones como aplicadas si falta la carpeta', () => {
    const backupFileFor = vi.fn((tag: string) => join(directory, `${tag}.sqlite`))
    expect(() => runMigrations(database(), join(directory, 'inexistente'), backupFileFor)).toThrow()
    expect(database().$client.prepare("SELECT name FROM sqlite_master WHERE name = '__drizzle_migrations'").get()).toBeUndefined()
    expect(runMigrations(database(), migrationsFolder, backupFileFor).applied).toBe(journal.entries.length)
  })

  it('permite leer la base existente en modo readonly y rechaza escrituras o archivos inexistentes', () => {
    runMigrations(database(), migrationsFolder, (tag) => join(directory, `${tag}.sqlite`))
    database().$client.close()
    db = openDatabase(filename, { readonly: true })
    expect(database().$client.prepare('SELECT COUNT(*) AS n FROM local_meta').get()).toEqual({ n: 0 })
    expect(() => database().$client.prepare('INSERT INTO local_meta VALUES (?, ?, ?)').run('key', 'value', '2026-11-13')).toThrow(/readonly/i)
    expect(() => openDatabase(join(directory, 'no-existe.sqlite'), { readonly: true })).toThrow()
  })
})
