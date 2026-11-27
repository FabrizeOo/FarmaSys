import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertAdminRemains, capLocalOnlyCredentials, createUser, ensureDefaultRoles, LOCAL_ONLY_VALID_UNTIL, resetUserPassword,
  setUserPin, unlockUser, updateRole, updateUser
} from '../../src/main/domains/users/service'
import { completeSetup, needsSetup } from '../../src/main/domains/setup/service'
import { login, verifyPin } from '../../src/main/domains/auth/service'
import { seedDemoData } from '../../src/main/db/seed/seed'
import { wipeDemoData } from '../../src/main/db/seed/wipe'
import { getMeta, getSetting, setMeta, setSetting } from '../../src/main/services/settings'
import type { Permission } from '../../src/shared/permissions'
import { ADMIN_PERMISSIONS, AT, authDb, credential, NOW, PASSWORD, PIN, session, setupData, temporaryDb } from './helpers/auth-db'

describe('usuarios y roles: mantener acceso administrativo', () => {
  let fixture: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { fixture = await authDb() })
  afterEach(() => fixture.close())
  const db = () => fixture.db
  const owner = () => db().$client.prepare("SELECT * FROM profiles WHERE id = 'owner'").get()
  const auditCount = () => db().$client.prepare('SELECT COUNT(*) n FROM audit_log').get()
  const editOwner = (patch: Partial<Parameters<typeof updateUser>[2]> = {}) => ({
    id: 'owner', fullName: 'Nombre owner', roleId: 'role-admin', active: true, cqfp: null, ...patch
  })

  it('ensureDefaultRoles crea los faltantes y deja intactos roles, permisos y borrados existentes', () => {
    db().$client.prepare("UPDATE roles SET name = 'Cajero personalizado', max_discount_bp = 123, synced_at = ? WHERE id = 'role-cashier'").run(AT)
    db().$client.prepare("UPDATE role_permissions SET deleted_at = ?, synced_at = ? WHERE role_id = 'role-cashier' AND permission = 'ventas.registrar'").run(AT, AT)
    const beforeRoles = db().$client.prepare('SELECT * FROM roles ORDER BY id').all()
    const beforePermissions = db().$client.prepare('SELECT * FROM role_permissions ORDER BY id').all()
    const result = ensureDefaultRoles(db(), '2030-01-01T00:00:00.000Z')
    expect([...result.keys()].sort()).toEqual(['admin', 'almacenero', 'cajero', 'quimico'])
    for (const row of beforeRoles) expect(db().$client.prepare('SELECT * FROM roles WHERE id = ?').get((row as { id: string }).id)).toEqual(row)
    for (const row of beforePermissions) expect(db().$client.prepare('SELECT * FROM role_permissions WHERE id = ?').get((row as { id: string }).id)).toEqual(row)
    expect(db().$client.prepare("SELECT COUNT(*) n FROM role_permissions WHERE role_id IN ('role-admin', 'role-supervisor', 'role-cashier')").get())
      .toEqual({ n: beforePermissions.length })
    const all = db().$client.prepare('SELECT * FROM roles ORDER BY id').all()
    ensureDefaultRoles(db())
    expect(db().$client.prepare('SELECT * FROM roles ORDER BY id').all()).toEqual(all)
  })

  it('assertAdminRemains acepta al administrador activo con PIN y credencial local', () => {
    expect(() => assertAdminRemains(db())).not.toThrow()
  })

  it.each([
    "UPDATE profiles SET active = 0 WHERE id = 'owner'",
    "UPDATE profiles SET deleted_at = '2026-11-13' WHERE id = 'owner'",
    "UPDATE profiles SET pin_hash = NULL WHERE id = 'owner'",
    "DELETE FROM local_credentials WHERE profile_id = 'owner'"
  ])('assertAdminRemains rechaza administrador inaccesible: %s', (mutation) => {
    db().$client.prepare(mutation).run()
    expect(() => assertAdminRemains(db())).toThrow(/administrador activo con PIN/)
  })

  it('no permite desactivar al último administrador y revierte el cambio', () => {
    const before = owner()
    const audits = auditCount()
    // Otro actor evita que el guard de autodesactivación oculte el de último admin.
    expect(() => updateUser(db(), session('supervisor'), editOwner({ active: false }))).toThrow(/administrador activo con PIN/)
    expect(owner()).toEqual(before)
    expect(auditCount()).toEqual(audits)
  })

  it('no permite cambiar de rol al último administrador y revierte perfil y credencial', () => {
    const before = owner()
    const beforeCredential = credential(db())
    expect(() => updateUser(db(), session(), editOwner({ roleId: 'role-cashier' }))).toThrow(/administrador activo con PIN/)
    expect(owner()).toEqual(before)
    expect(credential(db())).toEqual(beforeCredential)
  })

  it('no permite quitar el último PIN administrativo y conserva el hash', async () => {
    const before = owner()
    await expect(setUserPin(db(), session(), 'owner', null)).rejects.toMatchObject({ code: 'REGLA_NEGOCIO', message: expect.stringContaining('administrador activo con PIN') })
    expect(owner()).toEqual(before)
    await expect(verifyPin(db(), 'owner', PIN, NOW)).resolves.toBeUndefined()
  })

  it.each<Permission>(['config.ver', 'config.editar', 'usuarios.gestionar'])('no permite quitar %s al último rol administrativo', (removed) => {
    const before = db().$client.prepare("SELECT * FROM role_permissions WHERE role_id = 'role-admin' ORDER BY id").all()
    expect(() => updateRole(db(), session(), { id: 'role-admin', permissions: ADMIN_PERMISSIONS.filter((p) => p !== removed), maxDiscountBp: 999 }))
      .toThrow(/administrador activo con PIN/)
    expect(db().$client.prepare("SELECT * FROM role_permissions WHERE role_id = 'role-admin' ORDER BY id").all()).toEqual(before)
    expect(db().$client.prepare("SELECT max_discount_bp FROM roles WHERE id = 'role-admin'").get()).toEqual({ max_discount_bp: 500 })
  })

  it('permite retirar el PIN si queda otro administrador capaz de entrar', async () => {
    db().$client.prepare("UPDATE profiles SET role_id = 'role-admin' WHERE id = 'supervisor'").run()
    await expect(setUserPin(db(), session(), 'owner', null)).resolves.toBeUndefined()
    expect(owner()).toMatchObject({ pin_hash: null })
    expect(() => assertAdminRemains(db())).not.toThrow()
  })

  // BUG: CRÍTICO. Debe contar solo roles vigentes; permite degradar al último admin y deja la instalación sin acceso administrativo.
  it('un rol borrado no cuenta como administrador de reserva', () => {
    for (const permission of ['config.ver', 'config.editar', 'usuarios.gestionar']) {
      db().$client.prepare('INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(`ghost:${permission}`, 'role-supervisor', permission, AT, AT)
    }
    db().$client.prepare("UPDATE roles SET deleted_at = ? WHERE id = 'role-supervisor'").run(AT)
    expect(() => updateUser(db(), session(), editOwner({ roleId: 'role-cashier' }))).toThrow(/administrador activo con PIN/)
  })

  it('needsSetup ignora perfiles inactivos o borrados y reconoce un perfil activo', () => {
    expect(needsSetup(db())).toBe(false)
    db().$client.prepare('UPDATE profiles SET active = 0').run()
    expect(needsSetup(db())).toBe(true)
    db().$client.prepare("UPDATE profiles SET active = 1, deleted_at = ? WHERE id = 'owner'").run(AT)
    expect(needsSetup(db())).toBe(true)
    db().$client.prepare("UPDATE profiles SET deleted_at = NULL WHERE id = 'owner'").run()
    expect(needsSetup(db())).toBe(false)
  })

  it('createUser persiste contraseña/PIN reales y obliga a cambiar la contraseña temporal', async () => {
    const id = await createUser(db(), session(), { fullName: 'Nueva Persona', username: 'persona', roleId: 'role-cashier', password: PASSWORD, pin: PIN, cqfp: null })
    expect(credential(db(), id)).toMatchObject({ valid_until: LOCAL_ONLY_VALID_UNTIL, failed_attempts: 0 })
    expect(credential(db(), id).password_hash).not.toBe(PASSWORD)
    await expect(login(db(), 'persona', PASSWORD, NOW)).resolves.toMatchObject({ userId: id, mustChangePassword: true })
    await expect(verifyPin(db(), id, PIN, NOW)).resolves.toBeUndefined()
  })

  it('al pasar a modo nube, los usuarios previos vencen a los 30 días y luego no entran sin internet', async () => {
    const id = await createUser(db(), session(), { fullName: 'Previo Nube', username: 'previo', roleId: 'role-cashier', password: PASSWORD, pin: null, cqfp: null })
    expect(capLocalOnlyCredentials(db(), NOW)).toBe(0) // sin nube no se toca nada
    expect(credential(db(), id).valid_until).toBe(LOCAL_ONLY_VALID_UNTIL)
    setMeta(db(), 'cloud_mode', '1')
    const changed = capLocalOnlyCredentials(db(), NOW)
    expect(changed).toBeGreaterThanOrEqual(1)
    expect(credential(db(), id).valid_until).toBe(new Date(NOW + 30 * 86_400_000).toISOString())
    expect(capLocalOnlyCredentials(db(), NOW + 86_400_000)).toBe(0) // idempotente: no reinicia el plazo
    await expect(login(db(), 'previo', PASSWORD, NOW + 29 * 86_400_000)).resolves.toMatchObject({ userId: id })
    await expect(login(db(), 'previo', PASSWORD, NOW + 31 * 86_400_000)).rejects.toMatchObject({ code: 'VENCIDO', message: expect.stringMatching(/restablezca su contraseña/) })
  })

  it('createUser rechaza nombre de usuario duplicado con CONFLICTO sin insertar nada', async () => {
    const before = db().$client.prepare('SELECT COUNT(*) n FROM profiles').get()
    await expect(createUser(db(), session(), { fullName: 'Otro Dueño', username: 'owner', roleId: 'role-cashier', password: PASSWORD, pin: null, cqfp: null }))
      .rejects.toMatchObject({ code: 'CONFLICTO', fields: { username: expect.any(String) } })
    expect(db().$client.prepare('SELECT COUNT(*) n FROM profiles').get()).toEqual(before)
  })

  it('dos creaciones concurrentes con el mismo nombre dejan exactamente un usuario', async () => {
    const data = { fullName: 'Persona Concurrente', username: 'concurrente', roleId: 'role-cashier', password: PASSWORD, pin: null, cqfp: null }
    const results = await Promise.allSettled([createUser(db(), session(), data), createUser(db(), session(), data)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r.reason as { code: string }).code)).toEqual(['CONFLICTO'])
    expect(db().$client.prepare("SELECT COUNT(*) n FROM profiles WHERE username = 'concurrente'").get()).toEqual({ n: 1 })
  })

  it.each(['cashier', 'owner'] as const)('resetUserPassword de %s marca must_change_password salvo al propio actor', async (id) => {
    db().$client.prepare('UPDATE local_credentials SET failed_attempts = 4, locked_until = ? WHERE profile_id = ?').run('2030-01-01T00:00:00.000Z', id)
    await resetUserPassword(db(), session(), id, 'ReinicioSeguro77')
    expect(credential(db(), id)).toMatchObject({ failed_attempts: 0, locked_until: null })
    await expect(login(db(), id, 'ReinicioSeguro77', NOW)).resolves.toMatchObject({ mustChangePassword: id !== 'owner' })
    await expect(login(db(), id, PASSWORD, NOW)).rejects.toMatchObject({ code: 'CREDENCIALES' })
  })

  it('unlockUser elimina bloqueos de contraseña y PIN y permite ambos accesos', async () => {
    db().$client.prepare("UPDATE local_credentials SET failed_attempts = 3, locked_until = '2030-01-01T00:00:00.000Z' WHERE profile_id = 'supervisor'").run()
    db().$client.prepare('INSERT INTO pin_attempts VALUES (?, 0, ?, ?)').run('supervisor', '2030-01-01T00:00:00.000Z', AT)
    unlockUser(db(), session(), 'supervisor')
    expect(credential(db(), 'supervisor')).toMatchObject({ failed_attempts: 0, locked_until: null })
    expect(db().$client.prepare("SELECT * FROM pin_attempts WHERE profile_id = 'supervisor'").get()).toBeUndefined()
    await expect(login(db(), 'supervisor', PASSWORD, NOW)).resolves.toMatchObject({ userId: 'supervisor' })
    await expect(verifyPin(db(), 'supervisor', PIN, NOW)).resolves.toBeUndefined()
  })

  it('updateRole reactiva el mismo permiso borrado lógicamente sin duplicarlo', () => {
    const previous = db().$client.prepare("SELECT id FROM role_permissions WHERE role_id = 'role-cashier' AND permission = 'productos.ver'").get() as { id: string }
    updateRole(db(), session(), { id: 'role-cashier', permissions: [], maxDiscountBp: 0 })
    expect(db().$client.prepare("SELECT deleted_at FROM role_permissions WHERE role_id = 'role-cashier' AND permission = 'productos.ver'").get())
      .toMatchObject({ deleted_at: expect.any(String) })
    updateRole(db(), session(), { id: 'role-cashier', permissions: ['productos.ver'], maxDiscountBp: 125 })
    expect(db().$client.prepare("SELECT id, deleted_at, synced_at FROM role_permissions WHERE role_id = 'role-cashier' AND permission = 'productos.ver'").all())
      .toEqual([{ ...previous, deleted_at: null, synced_at: null }])
    expect(db().$client.prepare("SELECT max_discount_bp FROM roles WHERE id = 'role-cashier'").get()).toEqual({ max_discount_bp: 125 })
  })
})

describe('asistente de instalación sobre base migrada', () => {
  let fixture: ReturnType<typeof temporaryDb>
  beforeEach(() => { fixture = temporaryDb() })
  afterEach(() => fixture.close())
  const db = () => fixture.db

  it('needsSetup es true en base vacía y completeSetup crea sucursal, terminal, cinco series, settings y admin local', async () => {
    expect(needsSetup(db())).toBe(true)
    const { adminId } = await completeSetup(db(), setupData)
    expect(needsSetup(db())).toBe(false)
    const branchId = getMeta(db(), 'branch_id')
    const terminalId = getMeta(db(), 'terminal_id')
    expect(branchId).toBeTruthy()
    expect(terminalId).toBeTruthy()
    expect(db().$client.prepare('SELECT name, address, active, is_main FROM branches').all()).toEqual([
      { name: setupData.pharmacy.nombreComercial, address: setupData.pharmacy.direccion, active: 1, is_main: 1 }
    ])
    expect(db().$client.prepare('SELECT id, branch_id, name, status FROM terminals').all()).toEqual([
      { id: terminalId, branch_id: branchId, name: setupData.terminal.name, status: 'activa' }
    ])
    expect(db().$client.prepare('SELECT doc_type, series, next_number, active, terminal_id FROM document_series ORDER BY doc_type').all())
      .toEqual([
        ['boleta', 'B001'], ['factura', 'F001'], ['nota_credito_boleta', 'BC01'], ['nota_credito_factura', 'FC01'], ['nota_venta', 'NV01']
      ].map(([doc_type, series]) => ({ doc_type, series, next_number: 1, active: 1, terminal_id: terminalId })))
    for (const [key, value] of Object.entries({
      ruc: setupData.pharmacy.ruc, razon_social: setupData.pharmacy.razonSocial, nombre_comercial: setupData.pharmacy.nombreComercial,
      direccion_fiscal: setupData.pharmacy.direccion, director_tecnico: setupData.pharmacy.directorTecnico,
      igv_rate_bp: 1800, 'auth.inactivity_minutes': 15, 'auth.lockout_minutes': 15, expiry_alert_days: [30, 60, 90]
    })) expect(getSetting(db(), key, null), key).toEqual(value)
    expect(credential(db(), adminId)).toMatchObject({ valid_until: LOCAL_ONLY_VALID_UNTIL, failed_attempts: 0 })
    expect(credential(db(), adminId).password_hash).toMatch(/^\$argon2id\$/)
    const logged = await login(db(), setupData.admin.username, PASSWORD, NOW)
    expect(logged).toMatchObject({ userId: adminId, role: 'admin', branchId, terminalId, offline: false, mustChangePassword: false })
    for (const p of ['config.ver', 'config.editar', 'usuarios.gestionar'] as const) expect(logged.permissions.has(p)).toBe(true)
    await expect(verifyPin(db(), adminId, PIN, NOW)).resolves.toBeUndefined()
    expect(getMeta(db(), 'setup_completed_at')).toBeTruthy()
  })

  it('no permite repetir completeSetup ni agrega filas al rechazarlo', async () => {
    await completeSetup(db(), setupData)
    const before = db().$client.prepare('SELECT * FROM profiles').all()
    await expect(completeSetup(db(), { ...setupData, admin: { ...setupData.admin, username: 'otro.admin' } })).rejects.toMatchObject({ code: 'CONFLICTO' })
    expect(db().$client.prepare('SELECT * FROM profiles').all()).toEqual(before)
    expect(db().$client.prepare('SELECT COUNT(*) n FROM branches').get()).toEqual({ n: 1 })
  })

  it('dos setups concurrentes solo crean un administrador y una instalación', async () => {
    const results = await Promise.allSettled([completeSetup(db(), setupData), completeSetup(db(), setupData)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r.reason as { code: string }).code)).toEqual(['CONFLICTO'])
    for (const table of ['profiles', 'branches', 'terminals']) expect(db().$client.prepare(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({ n: 1 })
  })

  it('reutiliza sucursal y terminal existentes y conserva settings de seguridad configurados', async () => {
    db().$client.prepare("INSERT INTO branches (id, code, name, active, created_at, updated_at) VALUES ('existing-branch', 'PRINCIPAL', 'Antigua', 0, ?, ?)").run(AT, AT)
    db().$client.prepare("INSERT INTO terminals (id, branch_id, name, status, enrolled_at, created_at, updated_at) VALUES ('existing-terminal', 'existing-branch', 'PC antigua', 'requiere_reprovision', ?, ?, ?)").run(AT, AT, AT)
    setSetting(db(), 'auth.inactivity_minutes', 0)
    await completeSetup(db(), setupData)
    expect(getMeta(db(), 'branch_id')).toBe('existing-branch')
    expect(getMeta(db(), 'terminal_id')).toBe('existing-terminal')
    expect(db().$client.prepare('SELECT id, name, active FROM branches').all()).toEqual([{ id: 'existing-branch', name: setupData.pharmacy.nombreComercial, active: 1 }])
    expect(db().$client.prepare('SELECT id, status FROM terminals').all()).toEqual([{ id: 'existing-terminal', status: 'activa' }])
    expect(getSetting(db(), 'auth.inactivity_minutes', -1)).toBe(0)
  })

  it('seedDemoData + wipeDemoData requiere setup otra vez y permite instalar sin duplicar sucursal ni terminal', async () => {
    seedDemoData(db(), { today: '2026-11-13', randomSeed: 37 })
    expect(needsSetup(db())).toBe(false)
    const branches = db().$client.prepare('SELECT id FROM branches ORDER BY id').all()
    const terminals = db().$client.prepare('SELECT id FROM terminals ORDER BY id').all()
    wipeDemoData(db())
    expect(needsSetup(db())).toBe(true)
    const { adminId } = await completeSetup(db(), setupData)
    expect(needsSetup(db())).toBe(false)
    expect(db().$client.prepare('SELECT id FROM branches ORDER BY id').all()).toEqual(branches)
    expect(db().$client.prepare('SELECT id FROM terminals ORDER BY id').all()).toEqual(terminals)
    expect(db().$client.prepare('SELECT COUNT(*) n FROM document_series WHERE active = 1').get()).toEqual({ n: 5 })
    await expect(login(db(), setupData.admin.username, PASSWORD, NOW)).resolves.toMatchObject({ userId: adminId, offline: false })
  })

  it('regresión: si durante la prueba se quitaron permisos al rol admin, el asistente los restablece', async () => {
    seedDemoData(db(), { today: '2026-11-13', randomSeed: 37 })
    db().$client.prepare("UPDATE role_permissions SET deleted_at = ? WHERE role_id = (SELECT id FROM roles WHERE key = 'admin') AND permission IN ('config.editar', 'usuarios.gestionar')").run(AT)
    wipeDemoData(db())
    await completeSetup(db(), setupData)
    const s = await login(db(), setupData.admin.username, PASSWORD, NOW)
    expect(s.permissions.has('config.editar')).toBe(true)
    expect(s.permissions.has('usuarios.gestionar')).toBe(true)
    expect(s.permissions.has('config.ver')).toBe(true)
  })
})
