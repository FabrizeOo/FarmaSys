import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../src/main/db/client'
import { runMigrations } from '../../src/main/db/migrate'
import { createBackup, swapDatabase, validateBackupFile } from '../../src/main/services/backup'

const MIGRATIONS = join(import.meta.dirname, '../../src/main/db/migrations')

describe('restauración de respaldos', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'farmasys-restore-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'data'))
    const dbFile = join(dir, 'data', 'farmasys.db')
    const db = openDatabase(dbFile)
    runMigrations(db, MIGRATIONS, (tag) => join(dir, `${tag}.bak`))
    return { dir, dbFile, db }
  }
  const meta = (dbFile: string) => {
    const db = openDatabase(dbFile)
    try {
      return (db.$client.prepare("SELECT value FROM local_meta WHERE key = 'marca'").get() as { value: string } | undefined)?.value ?? null
    } finally {
      db.$client.close()
    }
  }

  it('vuelve al estado del respaldo y guarda una copia de los datos actuales para deshacer', () => {
    const { dir, dbFile, db } = setup()
    const put = (v: string) =>
      db.$client.prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('marca', ?, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(v)
    put('antes')
    const backup = createBackup(dbFile, join(dir, 'respaldos'), 'manual')
    put('despues')
    db.$client.close()

    const { safetyCopy } = swapDatabase(dbFile, backup.path, join(dir, 'respaldos', 'antes-de-restaurar'))
    expect(meta(dbFile)).toBe('antes')
    const restored = openDatabase(dbFile)
    expect(restored.$client.prepare("SELECT value FROM local_meta WHERE key = 'series.verificar'").get()).toEqual({ value: '1' })
    restored.$client.close()
    expect(safetyCopy).not.toBeNull()
    expect(meta(safetyCopy!)).toBe('despues')
    expect(existsSync(`${dbFile}.restaurando`)).toBe(false)
  })

  it('rechaza archivos que no son respaldos de FarmaSys o están dañados, sin tocar la base', () => {
    const { dir, dbFile, db } = setup()
    db.$client.close()
    const junk = join(dir, 'otro.db')
    writeFileSync(junk, 'no es una base')
    expect(validateBackupFile(junk).ok).toBe(false)
    expect(validateBackupFile(join(dir, 'no-existe.db')).ok).toBe(false)
    const foreign = join(dir, 'ajena.db')
    const other = openDatabase(foreign)
    other.$client.exec('CREATE TABLE cosas (id INTEGER)')
    other.$client.close()
    expect(validateBackupFile(foreign)).toEqual({ ok: false, reason: 'El archivo no es un respaldo de FarmaSys.' })
    expect(() => swapDatabase(dbFile, junk, join(dir, 'seguridad'))).toThrow()
    expect(existsSync(dbFile)).toBe(true)
    expect(existsSync(join(dir, 'seguridad')) ? readdirSync(join(dir, 'seguridad')) : []).toEqual([])
  })

  it('no reemplaza la base si otra conexión la está leyendo, y conserva lo que estaba en el WAL', () => {
    const { dir, dbFile, db } = setup()
    db.$client.pragma('journal_mode = WAL')
    db.$client.prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('marca', 'vieja', 'x')").run()
    const backup = createBackup(dbFile, join(dir, 'respaldos'), 'manual')
    db.$client.prepare("UPDATE local_meta SET value = 'en-wal' WHERE key = 'marca'").run()
    // Otra conexión con una lectura abierta: la base está en uso.
    const other = openDatabase(dbFile)
    other.$client.prepare('BEGIN').run()
    other.$client.prepare('SELECT * FROM local_meta').all()
    db.$client.close()
    expect(() => swapDatabase(dbFile, backup.path, join(dir, 'seguridad'))).toThrow(/en uso/)
    other.$client.prepare('COMMIT').run()
    other.$client.close()
    expect(meta(dbFile)).toBe('en-wal')
    // Ya libre: restaura y la copia de seguridad conserva el cambio que estaba en el WAL.
    const { safetyCopy } = swapDatabase(dbFile, backup.path, join(dir, 'seguridad'))
    expect(meta(dbFile)).toBe('vieja')
    expect(meta(safetyCopy!)).toBe('en-wal')
  })

  it('rechaza un respaldo de una versión más nueva y no acepta la propia base como respaldo', () => {
    const { dir, dbFile, db } = setup()
    const backup = createBackup(dbFile, join(dir, 'respaldos'), 'manual')
    db.$client.close()
    expect(validateBackupFile(backup.path, 3)).toEqual({ ok: false, reason: expect.stringMatching(/versión más nueva/) })
    expect(validateBackupFile(backup.path).ok).toBe(true)
    expect(() => swapDatabase(dbFile, dbFile, join(dir, 'seguridad'))).toThrow(/propia base/)
  })
})

