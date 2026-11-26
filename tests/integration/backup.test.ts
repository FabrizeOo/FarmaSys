import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupFileName, createBackup, dueBackup, lastBackupAt, listBackups, pruneBackups } from '../../src/main/services/backup'

/** Instante en Lima (UTC-5): lima('2026-11-26T08:00') */
const lima = (s: string) => Date.parse(`${s}:00.000-05:00`)

describe('calendario de respaldos', () => {
  it('primer respaldo del día al abrir la app', () => {
    expect(dueBackup(lima('2026-11-26T08:00'), null)).toBe('inicio_dia')
    expect(dueBackup(lima('2026-11-26T08:00'), lima('2026-11-25T21:00'))).toBe('inicio_dia')
  })

  it('mediodía y tarde, una sola vez cada uno', () => {
    expect(dueBackup(lima('2026-11-26T11:59'), lima('2026-11-26T08:00'))).toBeNull()
    expect(dueBackup(lima('2026-11-26T12:00'), lima('2026-11-26T08:00'))).toBe('mediodia')
    expect(dueBackup(lima('2026-11-26T12:30'), lima('2026-11-26T12:00'))).toBeNull()
    expect(dueBackup(lima('2026-11-26T18:01'), lima('2026-11-26T15:00'))).toBe('tarde')
    expect(dueBackup(lima('2026-11-26T19:00'), lima('2026-11-26T18:01'))).toBeNull()
  })

  it('cada 5 horas desde el último respaldo', () => {
    expect(dueBackup(lima('2026-11-26T04:59'), lima('2026-11-26T00:00'))).toBeNull()
    expect(dueBackup(lima('2026-11-26T05:00'), lima('2026-11-26T00:00'))).toBe('periodico')
    expect(dueBackup(lima('2026-11-26T23:30'), lima('2026-11-26T18:30'))).toBe('periodico')
  })

  it('al abrir tarde hace UN solo respaldo, no uno por cada horario perdido', () => {
    expect(dueBackup(lima('2026-11-26T19:00'), null)).toBe('inicio_dia')
    expect(dueBackup(lima('2026-11-26T19:01'), lima('2026-11-26T19:00'))).toBeNull()
  })

  it('un respaldo con fecha del futuro (reloj corregido) no bloquea los siguientes', () => {
    expect(dueBackup(lima('2026-11-26T09:00'), lima('2026-11-27T09:00'))).toBe('inicio_dia')
  })

  it('el nombre del archivo usa la hora de Lima y se puede leer de vuelta', () => {
    const at = lima('2026-11-26T18:00')
    expect(backupFileName(at, 'tarde')).toBe('auto-2026-11-26_18-00-00-tarde.db')
  })
})

describe('copia de la base', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), 'farmasys-backup-'))
    dirs.push(d)
    return d
  }

  it('crea una copia verificada y legible, incluso con la base abierta en modo WAL', () => {
    const dir = tmp()
    const dbFile = join(dir, 'farmasys.db')
    const db = new Database(dbFile)
    db.pragma('journal_mode = WAL')
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    db.prepare('INSERT INTO t (v) VALUES (?)').run('venta 1')
    const at = lima('2026-11-26T12:00')
    const b = createBackup(dbFile, join(dir, 'respaldos'), 'mediodia', at)
    db.prepare('INSERT INTO t (v) VALUES (?)').run('venta 2')
    db.close()
    const copy = new Database(b.path, { readonly: true })
    expect(copy.prepare('SELECT v FROM t').all()).toEqual([{ v: 'venta 1' }])
    copy.close()
    expect(lastBackupAt(join(dir, 'respaldos'))).toBe(at)
    expect(listBackups(join(dir, 'respaldos'))[0]).toMatchObject({ reason: 'mediodia', at })
    expect(readdirSync(join(dir, 'respaldos')).some((f) => f.endsWith('.tmp'))).toBe(false)
  })

  it('conserva 30 días (y siempre los 10 más recientes) e ignora otros archivos', () => {
    const dir = tmp()
    const now = lima('2026-11-26T12:00')
    for (let d = 0; d < 45; d++) writeFileSync(join(dir, backupFileName(now - d * 86_400_000, 'inicio_dia')), 'x')
    writeFileSync(join(dir, 'antes-de-migrar-1-a-2.db'), 'x')
    const ownTmp = `${backupFileName(now, 'periodico')}.tmp`
    writeFileSync(join(dir, ownTmp), 'x')
    writeFileSync(join(dir, 'auto-ajeno.db.tmp'), 'x')
    const removed = pruneBackups(dir, now)
    expect(removed).toBe(14)
    expect(listBackups(dir)).toHaveLength(31)
    expect(existsSync(join(dir, 'antes-de-migrar-1-a-2.db'))).toBe(true)
    expect(existsSync(join(dir, ownTmp))).toBe(false)
    expect(existsSync(join(dir, 'auto-ajeno.db.tmp'))).toBe(true)

    const few = tmp()
    for (let d = 0; d < 5; d++) writeFileSync(join(few, backupFileName(now - (100 + d) * 86_400_000, 'periodico')), 'x')
    expect(pruneBackups(few, now)).toBe(0)
  })

  it('una base dañada no deja un respaldo con nombre válido', () => {
    const dir = tmp()
    const bad = join(dir, 'roto.db')
    writeFileSync(bad, 'esto no es una base de datos')
    expect(() => createBackup(bad, join(dir, 'respaldos'), 'manual', Date.now())).toThrow()
    expect(listBackups(join(dir, 'respaldos'))).toHaveLength(0)
  })
})
