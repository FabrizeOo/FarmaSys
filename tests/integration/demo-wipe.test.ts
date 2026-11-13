/** Regresión (revisión Codex fase 3, P1): borrar datos de prueba no puede dejar la instalación sin administrador. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedDemoData } from '../../src/main/db/seed/seed'
import { createUser } from '../../src/main/domains/users/service'
import { needsSetup } from '../../src/main/domains/setup/service'
import { session, temporaryDb } from './helpers/auth-db'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../src/main/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

const { safeWipeDemo } = await import('../../src/main/domains/demo/handlers')

describe('borrado seguro de datos de prueba', () => {
  let fixture: ReturnType<typeof temporaryDb>
  beforeEach(() => {
    fixture = temporaryDb()
    seedDemoData(fixture.db, { today: '2026-11-13', randomSeed: 7 })
  })
  afterEach(() => fixture.close())
  const db = () => fixture.db
  const one = <T>(sql: string, ...p: unknown[]) => db().$client.prepare(sql).get(...p) as T
  const demoAdmin = () => one<{ id: string }>("SELECT id FROM profiles WHERE username = 'demo.admin'").id
  const roleId = (key: string) => one<{ id: string }>('SELECT id FROM roles WHERE key = ?', key).id
  const asDemoAdmin = () => session('owner', { userId: demoAdmin(), branchId: one<{ id: string }>('SELECT id FROM branches LIMIT 1').id })

  it('sin usuarios reales: borra todo y vuelve el asistente', () => {
    safeWipeDemo(db())
    expect(needsSetup(db())).toBe(true)
  })

  it('con solo un cajero real: rechaza el borrado y no cambia nada', async () => {
    await createUser(db(), asDemoAdmin(), { fullName: 'Cajera Real', username: 'cajera', roleId: roleId('cajero'), password: 'Clave12345', pin: null, cqfp: null })
    expect(() => safeWipeDemo(db())).toThrow(/ningún administrador/)
    expect(one<{ n: number }>('SELECT COUNT(*) n FROM products').n).toBeGreaterThan(0)
    expect(one<{ id: string } | undefined>("SELECT id FROM profiles WHERE username = 'demo.admin'")).toBeDefined()
  })

  it('con un administrador real con PIN: borra y conserva al administrador', async () => {
    await createUser(db(), asDemoAdmin(), { fullName: 'Dueña Real', username: 'duena', roleId: roleId('admin'), password: 'Clave12345', pin: '5839', cqfp: null })
    safeWipeDemo(db())
    expect(needsSetup(db())).toBe(false)
    expect(one<{ n: number }>("SELECT COUNT(*) n FROM profiles WHERE username = 'duena'").n).toBe(1)
    expect(one<{ n: number }>('SELECT COUNT(*) n FROM products').n).toBe(0)
  })
})
