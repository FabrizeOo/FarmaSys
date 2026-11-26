import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyDatabase, createBackup, dueBackup, isLiveDatabasePath, lastBackupAt, pruneBackups } from '../../src/main/services/backup'

const AHORA = Date.parse('2026-11-26T09:00:00-05:00')
const DIA = 86_400_000

describe('regresiones independientes de respaldos', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'farmasys-backup-fixes-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  function crearBase(): string {
    const file = join(dir, 'origen.db')
    const db = new Database(file)
    try {
      db.exec("CREATE TABLE datos (id INTEGER PRIMARY KEY, valor TEXT NOT NULL); INSERT INTO datos VALUES (1, 'confirmado')")
    } finally {
      db.close()
    }
    return file
  }

  it('elige el respaldo admisible más reciente aunque haya varios con fecha futura', () => {
    // Nombres literales: el resultado esperado no depende del generador de nombres de producción.
    for (const name of [
      'auto-2026-11-26_08-00-00-inicio_dia.db',
      'auto-2026-11-26_08-59-00-manual.db',
      'auto-2026-11-26_09-01-01-periodico.db',
      'auto-2026-11-27_12-00-00-mediodia.db'
    ]) writeFileSync(join(dir, name), 'respaldo')
    expect(lastBackupAt(dir, AHORA)).toBe(AHORA - 60_000)
  })

  it.each([0, 59, 60, 61])('aplica el límite inclusivo de 60 segundos: adelanto de %i segundos', (seconds) => {
    const name = seconds === 61 ? '09-01-01' : seconds === 60 ? '09-01-00' : `09-00-${String(seconds).padStart(2, '0')}`
    writeFileSync(join(dir, `auto-2026-11-26_${name}-periodico.db`), 'respaldo')
    expect(lastBackupAt(dir, AHORA)).toBe(seconds <= 60 ? AHORA + seconds * 1000 : null)
  })

  it('devuelve null para una carpeta vacía o inexistente', () => {
    expect(lastBackupAt(dir, AHORA)).toBeNull()
    expect(lastBackupAt(join(dir, 'inexistente'), AHORA)).toBeNull()
  })

  it('tras atrasar el reloj crea un solo respaldo en seis chequeos consecutivos por minuto', () => {
    const dbFile = crearBase()
    const backups = join(dir, 'respaldos')
    const future = createBackup(dbFile, backups, 'inicio_dia', AHORA + DIA)
    expect(lastBackupAt(backups, AHORA)).toBeNull()
    const requested: (string | null)[] = []
    for (let minute = 0; minute < 6; minute++) {
      const now = AHORA + minute * 60_000
      const reason = dueBackup(now, lastBackupAt(backups, now))
      requested.push(reason)
      if (reason) createBackup(dbFile, backups, reason, now)
      expect(lastBackupAt(backups, now)).toBe(AHORA)
    }
    expect(requested).toEqual(['inicio_dia', null, null, null, null, null])
    expect(readdirSync(backups).sort()).toEqual([
      'auto-2026-11-26_09-00-00-inicio_dia.db',
      'auto-2026-11-27_09-00-00-inicio_dia.db'
    ])
    expect(existsSync(future.path)).toBe(true)
  })

  it('conserva manuales y archivos ajenos, limpia solo temporales propios y retiene diez automáticos antiguos', () => {
    const automaticos = Array.from({ length: 15 }, (_, i) => `auto-2026-07-${String(i + 1).padStart(2, '0')}_09-00-00-periodico.db`)
    // Los manuales más recientes tampoco deben consumir el mínimo de diez automáticos.
    const manuales = Array.from({ length: 12 }, (_, i) => `auto-2026-08-${String(i + 1).padStart(2, '0')}_09-00-00-manual.db`)
    const ajenos = ['auto-trabajo-ajeno.tmp', 'antes-de-migrar-1-a-2.db', 'antes-de-migrar-2026-07-01.db', 'notas.txt', 'otro.db', 'auto-roto.db.tmp']
    const temporales = ['auto-2026-07-01_09-00-00-periodico.db.tmp', 'auto-2026-11-26_09-00-00-inicio_dia.db.tmp']
    for (const name of [...automaticos, ...manuales, ...ajenos, ...temporales]) writeFileSync(join(dir, name), name)

    expect(pruneBackups(dir, AHORA)).toBe(5)
    expect(readdirSync(dir).sort()).toEqual([...automaticos.slice(5), ...manuales, ...ajenos].sort())
    for (const name of [...manuales, ...ajenos]) expect(existsSync(join(dir, name))).toBe(true)
    for (const name of temporales) expect(existsSync(join(dir, name))).toBe(false)
    expect(pruneBackups(dir, AHORA)).toBe(0)
  })

  it('conserva todos los automáticos recientes aunque superen diez y todos los antiguos si son menos de diez', () => {
    const recientes = Array.from({ length: 12 }, (_, i) => `auto-2026-11-${String(i + 1).padStart(2, '0')}_09-00-00-periodico.db`)
    for (const name of recientes) writeFileSync(join(dir, name), 'respaldo')
    expect(pruneBackups(dir, AHORA)).toBe(0)
    expect(readdirSync(dir).sort()).toEqual(recientes.sort())
    const pocos = join(dir, 'pocos')
    mkdirSync(pocos)
    const antiguos = ['auto-2025-01-01_09-00-00-periodico.db', 'auto-2025-01-02_09-00-00-inicio_dia.db']
    for (const name of antiguos) writeFileSync(join(pocos, name), 'respaldo')
    expect(pruneBackups(pocos, AHORA)).toBe(0)
    expect(readdirSync(pocos).sort()).toEqual(antiguos)
  })

  it.each(['farmasys.db', 'farmasys.db-wal', 'farmasys.db-shm', 'farmasys.db-journal', 'otro.db', 'archivo.tmp'])('reconoce como ruta viva el archivo %s dentro de la carpeta de datos', (name) => {
    const datos = join(dir, 'datos')
    mkdirSync(datos)
    const dbFile = join(datos, 'farmasys.db')
    writeFileSync(dbFile, 'base')
    expect(isLiveDatabasePath(join(datos, name), dbFile)).toBe(true)
  })

  it('resuelve segmentos .. antes de comparar las rutas', () => {
    const dbFile = join(dir, 'farmasys.db')
    expect(isLiveDatabasePath(`${dir}/subcarpeta/../farmasys.db`, dbFile)).toBe(true)
    expect(isLiveDatabasePath(`${dir}/../${dir.split(/[\\/]/).at(-1)}/otro.db`, dbFile)).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('ignora diferencias de mayúsculas en Windows incluso si el destino no existe', () => {
    const dbFile = crearBase()
    expect(isLiveDatabasePath(dbFile.toUpperCase(), dbFile.toLowerCase())).toBe(true)
    expect(isLiveDatabasePath(join(dir, 'NUEVO.DB').toUpperCase(), dbFile.toLowerCase())).toBe(true)
  })

  it('permite otra carpeta aunque su nombre comparta el prefijo de la carpeta de datos', () => {
    const dbFile = join(dir, 'datos', 'farmasys.db')
    expect(isLiveDatabasePath(join(dir, 'respaldos', 'farmasys.db'), dbFile)).toBe(false)
    expect(isLiveDatabasePath(join(dir, 'datos-ajenos', 'farmasys.db-wal'), dbFile)).toBe(false)
    expect(isLiveDatabasePath(`${dir}/datos/../respaldos/copia.db`, dbFile)).toBe(false)
  })

  // Bug en src/main/services/backup.ts:178: solo compara la carpeta inmediata del destino.
  it('también protege archivos en subcarpetas de la carpeta de datos', () => {
    const subcarpeta = join(dir, 'datos', 'subcarpeta')
    mkdirSync(subcarpeta, { recursive: true })
    const target = join(subcarpeta, 'copia.db')
    writeFileSync(target, 'archivo dentro de datos')
    expect(isLiveDatabasePath(target, join(dir, 'datos', 'farmasys.db'))).toBe(true)
  })

  it('copia solo datos confirmados mientras otra conexión mantiene escrituras pendientes en WAL y pasa quick_check', () => {
    const dbFile = join(dir, 'viva.db')
    const target = join(dir, 'copia.db')
    const db = new Database(dbFile)
    let writer: Database.Database | undefined
    let copy: Database.Database | undefined
    try {
      expect(db.pragma('journal_mode = WAL', { simple: true })).toBe('wal')
      db.pragma('wal_autocheckpoint = 0')
      db.exec("CREATE TABLE datos (id INTEGER PRIMARY KEY, valor TEXT); INSERT INTO datos VALUES (1, 'confirmado')")
      expect(existsSync(`${dbFile}-wal`)).toBe(true)
      writer = new Database(dbFile)
      writer.exec("BEGIN IMMEDIATE; UPDATE datos SET valor = 'pendiente' WHERE id = 1; INSERT INTO datos VALUES (2, 'nueva pendiente')")
      expect(writer.inTransaction).toBe(true)
      expect(writer.prepare('SELECT * FROM datos ORDER BY id').all()).toEqual([
        { id: 1, valor: 'pendiente' }, { id: 2, valor: 'nueva pendiente' }
      ])

      const result = copyDatabase(dbFile, target)
      expect(result.sizeBytes).toBeGreaterThan(0)
      expect(writer.inTransaction).toBe(true)
      copy = new Database(target, { readonly: true, fileMustExist: true })
      expect(copy.prepare('SELECT * FROM datos ORDER BY id').all()).toEqual([{ id: 1, valor: 'confirmado' }])
      expect(copy.pragma('quick_check')).toEqual([{ quick_check: 'ok' }])
      expect(existsSync(`${target}.tmp`)).toBe(false)

      writer.exec('COMMIT')
      expect(db.prepare('SELECT COUNT(*) AS total FROM datos').get()).toEqual({ total: 2 })
      expect(copy.prepare('SELECT * FROM datos ORDER BY id').all()).toEqual([{ id: 1, valor: 'confirmado' }])
    } finally {
      copy?.close()
      if (writer?.inTransaction) writer.exec('ROLLBACK')
      writer?.close()
      db.close()
    }
  })
})
