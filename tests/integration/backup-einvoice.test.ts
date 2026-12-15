import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { backupFileName, createBackup, EINVOICE_FOLDER, listBackups, mirrorFolder, pruneBackups, USB_EINVOICE_FOLDER } from '../../src/main/services/backup'

const XML = '20123456789-01-F001-1.xml'
const CDR = 'R-20123456789-01-F001-1.zip'
const MTIME = new Date('2026-11-01T12:00:00.000Z')
const NOW = Date.parse('2026-11-26T12:00:00.000-05:00')

describe('respaldo de comprobantes electrónicos', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const tmp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'farmasys-backup-einvoice-'))
    dirs.push(dir)
    return dir
  }
  const put = (path: string, content: string | Buffer, mtime = MTIME) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    utimesSync(path, mtime, mtime)
  }
  const tree = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name)
    return entry.isDirectory() ? tree(path) : [path]
  })
  const database = (root: string) => {
    const path = join(root, 'farmasys.db')
    const db = new Database(path)
    try {
      db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
      db.prepare('INSERT INTO t (v) VALUES (?)').run('venta 1')
    } finally {
      db.close()
    }
    return path
  }

  it('expone los nombres de los espejos local y USB', () => {
    expect(EINVOICE_FOLDER).toBe('comprobantes')
    expect(USB_EINVOICE_FOLDER).toBe('FarmaSys-comprobantes')
  })

  it('update copia XML y CDR de beta/produccion, conserva mtime y no repite copias', () => {
    const root = tmp()
    const src = join(root, 'datos', EINVOICE_FOLDER)
    const dst = join(root, 'espejo')
    const files = ['beta', 'produccion'].flatMap((env) => [join(env, XML), join(env, CDR)])
    for (const file of files) put(join(src, file), file.endsWith('.zip') ? Buffer.from([0x50, 0x4b, 0, 0xff]) : '<firmado/>')

    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 4, files: 4 })
    for (const file of files) {
      expect(readFileSync(join(dst, file))).toEqual(readFileSync(join(src, file)))
      expect(Math.abs(statSync(join(dst, file)).mtimeMs - statSync(join(src, file)).mtimeMs)).toBeLessThan(1)
    }
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 0, files: 4 })
  })

  it.each([
    { change: 'tamaño distinto aunque el origen sea más antiguo', content: '<firmado actualizado/>', mtime: new Date(MTIME.getTime() - 60_000) },
    { change: 'mismo tamaño con mtime más nuevo', content: '<nuevo/>', mtime: new Date(MTIME.getTime() + 60_000) }
  ])('update vuelve a copiar por $change', ({ content, mtime }) => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    const file = join('produccion', XML)
    put(join(src, file), '<antes/>')
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 1, files: 1 })

    put(join(src, file), content, mtime)
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 1, files: 1 })
    expect(readFileSync(join(dst, file), 'utf8')).toBe(content)
    expect(Math.abs(statSync(join(dst, file)).mtimeMs - statSync(join(src, file)).mtimeMs)).toBeLessThan(1)
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 0, files: 1 })
  })

  it('update no reemplaza un archivo del mismo tamaño si el destino es más nuevo', () => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    put(join(src, XML), '<antes/>')
    put(join(dst, XML), '<nuevo/>', new Date(MTIME.getTime() + 60_000))
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 0, files: 1 })
    expect(readFileSync(join(dst, XML), 'utf8')).toBe('<nuevo/>')
  })

  it('no borra del destino los archivos ni subcarpetas eliminados del origen', () => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    put(join(src, 'beta', XML), '<beta/>')
    put(join(src, 'produccion', CDR), 'CDR')
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 2, files: 2 })
    rmSync(join(src, 'beta'), { recursive: true })
    rmSync(join(src, 'produccion', CDR))

    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 0, files: 0 })
    expect(readFileSync(join(dst, 'beta', XML), 'utf8')).toBe('<beta/>')
    expect(readFileSync(join(dst, 'produccion', CDR), 'utf8')).toBe('CDR')
  })

  it('missing solo copia faltantes, sin sobrescribir contenido distinto ni cambiar su mtime', () => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    put(join(src, 'beta', XML), '<origen más nuevo/>', new Date(MTIME.getTime() + 60_000))
    put(join(src, 'produccion', CDR), 'CDR faltante')
    put(join(dst, 'beta', XML), '<existente/>')
    const before = statSync(join(dst, 'beta', XML)).mtimeMs

    expect(mirrorFolder(src, dst, 'missing')).toEqual({ copied: 1, files: 2 })
    expect(readFileSync(join(dst, 'beta', XML), 'utf8')).toBe('<existente/>')
    expect(statSync(join(dst, 'beta', XML)).mtimeMs).toBe(before)
    expect(readFileSync(join(dst, 'produccion', CDR), 'utf8')).toBe('CDR faltante')
    expect(mirrorFolder(src, dst, 'missing')).toEqual({ copied: 0, files: 2 })
  })

  it.each(['update', 'missing'] as const)('%s ignora archivos y carpetas .tmp y no deja temporales en el destino', (mode) => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    put(join(src, `${XML}.tmp`), 'incompleto')
    put(join(src, 'beta', `${CDR}.tmp`), 'incompleto')
    put(join(src, 'pendientes.tmp', XML), 'carpeta temporal')
    put(join(src, 'produccion', XML), '<firmado/>')
    put(join(src, 'produccion', CDR), 'CDR')

    expect(mirrorFolder(src, dst, mode)).toEqual({ copied: 2, files: 2 })
    expect(tree(dst).sort()).toEqual([join(dst, 'produccion', XML), join(dst, 'produccion', CDR)].sort())
    expect(tree(dst).some((path) => path.endsWith('.tmp'))).toBe(false)
    expect(existsSync(join(dst, 'pendientes.tmp'))).toBe(false)
    expect(readFileSync(join(src, `${XML}.tmp`), 'utf8')).toBe('incompleto')
  })

  it.each(['update', 'missing'] as const)('%s devuelve cero para origen inexistente sin crear el destino', (mode) => {
    const root = tmp()
    const dst = join(root, 'espejo')
    expect(mirrorFolder(join(root, 'inexistente'), dst, mode)).toEqual({ copied: 0, files: 0 })
    expect(existsSync(dst)).toBe(false)
  })

  it('createBackup crea una base legible y el espejo; las siguientes copias actualizan comprobantes', () => {
    const root = tmp()
    const dbFile = database(root)
    const src = join(root, 'datos', EINVOICE_FOLDER)
    const backups = join(root, 'respaldos')
    put(join(src, 'beta', XML), '<firmado/>')
    put(join(src, 'produccion', CDR), 'CDR')

    const backup = createBackup(dbFile, backups, 'inicio_dia', NOW, src)
    expect(backup.einvoice).toEqual({ copied: 2, files: 2 })
    expect(readFileSync(join(backups, 'comprobantes', 'beta', XML), 'utf8')).toBe('<firmado/>')
    expect(readFileSync(join(backups, 'comprobantes', 'produccion', CDR), 'utf8')).toBe('CDR')
    const copy = new Database(backup.path, { readonly: true })
    try {
      expect(copy.prepare('SELECT v FROM t').all()).toEqual([{ v: 'venta 1' }])
    } finally {
      copy.close()
    }
    expect(createBackup(dbFile, backups, 'periodico', NOW + 60_000, src).einvoice).toEqual({ copied: 0, files: 2 })
    put(join(src, 'beta', XML), '<firmado actualizado/>')
    expect(createBackup(dbFile, backups, 'periodico', NOW + 120_000, src).einvoice).toEqual({ copied: 1, files: 2 })
    expect(readFileSync(join(backups, 'comprobantes', 'beta', XML), 'utf8')).toBe('<firmado actualizado/>')
  })

  it('createBackup con null devuelve einvoice null y no crea el espejo', () => {
    const root = tmp()
    const backups = join(root, 'respaldos')
    const backup = createBackup(database(root), backups, 'manual', NOW, null)
    expect(backup.einvoice).toBeNull()
    expect(existsSync(backup.path)).toBe(true)
    expect(existsSync(join(backups, EINVOICE_FOLDER))).toBe(false)
  })

  it('pruneBackups elimina respaldos vencidos sin podar el espejo antiguo de comprobantes', () => {
    const root = tmp()
    const backups = join(root, 'respaldos')
    const src = join(root, 'datos', EINVOICE_FOLDER)
    const old = new Date(NOW - 100 * 86_400_000)
    put(join(src, 'produccion', XML), '<conservar por ley/>', old)
    put(join(src, 'produccion', CDR), 'CDR antiguo', old)
    createBackup(database(root), backups, 'inicio_dia', NOW, src)
    for (let d = 1; d < 45; d++) put(join(backups, backupFileName(NOW - d * 86_400_000, 'inicio_dia')), 'respaldo viejo')
    // Incluso nombres que parecen respaldos vencidos dentro del espejo no se podan.
    const nested = join(backups, EINVOICE_FOLDER, backupFileName(old.getTime(), 'inicio_dia'))
    put(nested, 'conservar también', old)

    expect(pruneBackups(backups, NOW)).toBe(14)
    expect(listBackups(backups)).toHaveLength(31)
    expect(existsSync(join(backups, backupFileName(NOW - 44 * 86_400_000, 'inicio_dia')))).toBe(false)
    expect(readFileSync(join(backups, EINVOICE_FOLDER, 'produccion', XML), 'utf8')).toBe('<conservar por ley/>')
    expect(readFileSync(join(backups, EINVOICE_FOLDER, 'produccion', CDR), 'utf8')).toBe('CDR antiguo')
    expect(statSync(join(backups, EINVOICE_FOLDER, 'produccion', XML)).mtimeMs).toBe(old.getTime())
    expect(readFileSync(nested, 'utf8')).toBe('conservar también')
  })

  it('restauración recupera un XML perdido desde el espejo sin tocar los demás comprobantes', () => {
    const root = tmp()
    const data = join(root, 'datos', EINVOICE_FOLDER)
    const mirror = join(root, 'respaldos', EINVOICE_FOLDER)
    put(join(data, 'produccion', XML), '<firmado original/>')
    put(join(data, 'produccion', CDR), 'CDR original')
    expect(mirrorFolder(data, mirror, 'update')).toEqual({ copied: 2, files: 2 })
    rmSync(join(data, 'produccion', XML))
    // El espejo tiene contenido distinto y más reciente: missing debe conservar los datos vivos.
    put(join(mirror, 'produccion', CDR), 'CDR diferente del espejo', new Date(MTIME.getTime() + 60_000))
    put(join(data, 'beta', XML), '<solo en datos/>')
    const cdrMtime = statSync(join(data, 'produccion', CDR)).mtimeMs
    const betaMtime = statSync(join(data, 'beta', XML)).mtimeMs

    expect(mirrorFolder(mirror, data, 'missing')).toEqual({ copied: 1, files: 2 })
    expect(readFileSync(join(data, 'produccion', XML), 'utf8')).toBe('<firmado original/>')
    expect(readFileSync(join(data, 'produccion', CDR), 'utf8')).toBe('CDR original')
    expect(statSync(join(data, 'produccion', CDR)).mtimeMs).toBe(cdrMtime)
    expect(readFileSync(join(data, 'beta', XML), 'utf8')).toBe('<solo en datos/>')
    expect(statSync(join(data, 'beta', XML)).mtimeMs).toBe(betaMtime)
  })

  it('copia hasta profundidad 4 inclusive y omite archivos y carpetas a profundidad 5', () => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    // La raíz es profundidad 0; cuatro subcarpetas todavía están dentro del límite.
    const levels = ['nivel1', 'nivel2', 'nivel3', 'nivel4', 'nivel5']
    for (let depth = 0; depth <= 5; depth++) put(join(src, ...levels.slice(0, depth), XML), `nivel ${depth}`)

    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 5, files: 5 })
    for (let depth = 0; depth <= 4; depth++) {
      expect(readFileSync(join(dst, ...levels.slice(0, depth), XML), 'utf8')).toBe(`nivel ${depth}`)
    }
    expect(existsSync(join(dst, ...levels))).toBe(false)
    expect(tree(dst)).toHaveLength(5)
    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 0, files: 5 })
  })

  it.for(['file', 'dir'] as const)('ignora enlaces simbólicos de tipo %s en el origen', (type, context) => {
    const root = tmp()
    const src = join(root, 'origen')
    const dst = join(root, 'espejo')
    const external = join(root, 'externo')
    put(join(src, 'produccion', XML), '<normal/>')
    put(join(external, CDR), 'no copiar por enlace')
    try {
      symlinkSync(type === 'file' ? join(external, CDR) : external, join(src, 'enlace'), type)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(code ?? '')) {
        context.skip(`No se pueden crear symlinks en este entorno: ${code}`)
        return
      }
      throw error
    }

    expect(mirrorFolder(src, dst, 'update')).toEqual({ copied: 1, files: 1 })
    expect(existsSync(join(dst, 'enlace'))).toBe(false)
    expect(readFileSync(join(dst, 'produccion', XML), 'utf8')).toBe('<normal/>')
    expect(tree(dst)).toEqual([join(dst, 'produccion', XML)])
  })
})
