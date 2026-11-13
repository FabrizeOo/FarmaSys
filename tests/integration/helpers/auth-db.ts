import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type Db } from '../../../src/main/db/client'
import { runMigrations } from '../../../src/main/db/migrate'
import { hashSecret } from '../../../src/main/domains/auth/passwords'
import type { Session } from '../../../src/main/session'
import { PERMISSIONS, type Permission } from '../../../src/shared/permissions'
import type { SetupData } from '../../../src/shared/setup'

export const NOW = Date.parse('2026-11-13T17:00:00.000Z')
export const AT = new Date(NOW).toISOString()
export const PASSWORD = 'PruebaSegura42'
export const PIN = '5839'
export const ADMIN_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[]

export function temporaryDb() {
  const dir = mkdtempSync(join(tmpdir(), 'farmasys-auth-'))
  const db = openDatabase(join(dir, 'test.db'))
  try {
    runMigrations(db, join(import.meta.dirname, '../../../src/main/db/migrations'), (tag) => join(dir, `${tag}.bak`))
  } catch (error) {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  return { db, close: () => { db.$client.close(); rmSync(dir, { recursive: true, force: true }) } }
}

// Dos hashes reales reutilizados en los fixtures; no se simula argon2 ni los servicios.
let hashes: Promise<[string, string]> | undefined
export async function authDb() {
  hashes ??= Promise.all([hashSecret(PASSWORD), hashSecret(PIN)])
  const [passwordHash, pinHash] = await hashes
  const fixture = temporaryDb()
  const sql = fixture.db.$client
  sql.prepare("INSERT INTO branches (id, code, name, is_main, created_at, updated_at) VALUES ('branch', 'PRINCIPAL', 'Sucursal de prueba', 1, ?, ?)").run(AT, AT)
  sql.prepare("INSERT INTO terminals (id, branch_id, name, enrolled_at, created_at, updated_at) VALUES ('terminal', 'branch', 'PC prueba', ?, ?, ?)").run(AT, AT, AT)
  const roles: [string, string, Permission[]][] = [
    ['role-admin', 'admin', ADMIN_PERMISSIONS],
    ['role-supervisor', 'quimico', ['ventas.anular', 'revision.supervisar']],
    ['role-cashier', 'cajero', ['productos.ver', 'ventas.registrar']]
  ]
  for (const [id, key, permissions] of roles) {
    sql.prepare('INSERT INTO roles (id, key, name, max_discount_bp, created_at, updated_at) VALUES (?, ?, ?, 500, ?, ?)').run(id, key, key, AT, AT)
    for (const permission of permissions) {
      sql.prepare('INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(`${id}:${permission}`, id, permission, AT, AT)
    }
  }
  for (const [id, roleId, key] of [
    ['owner', 'role-admin', 'admin'], ['supervisor', 'role-supervisor', 'quimico'], ['cashier', 'role-cashier', 'cajero']
  ]) {
    sql.prepare(`INSERT INTO profiles (id, branch_id, username, full_name, role_id, pin_hash, created_at, updated_at)
      VALUES (?, 'branch', ?, ?, ?, ?, ?, ?)`).run(id, id, `Nombre ${id}`, roleId, id === 'cashier' ? null : pinHash, AT, AT)
    sql.prepare(`INSERT INTO local_credentials (profile_id, password_hash, permissions_snapshot, role_key, valid_until, updated_at)
      VALUES (?, ?, '[]', ?, '9999-12-31T23:59:59.999Z', ?)`).run(id, passwordHash, key, AT)
  }
  return fixture
}

export function session(user: 'owner' | 'supervisor' | 'cashier' = 'owner', patch: Partial<Session> = {}): Session {
  const role = user === 'owner' ? 'admin' : user === 'supervisor' ? 'quimico' : 'cajero'
  return {
    userId: user, username: user, displayName: `Nombre ${user}`,
    roleId: `role-${user === 'owner' ? 'admin' : user}`, role, roleLabel: role,
    branchId: 'branch', terminalId: 'terminal',
    permissions: new Set<Permission>(user === 'owner' ? ADMIN_PERMISSIONS : user === 'supervisor'
      ? ['ventas.anular', 'revision.supervisar'] : ['productos.ver', 'ventas.registrar']),
    maxDiscountBp: 500, startedAt: AT, offline: false, mustChangePassword: false,
    lastActivityAt: NOW, configModeUntil: null, ...patch
  }
}

export const setupData: SetupData = {
  pharmacy: {
    ruc: '20100070970', razonSocial: 'Farmacia Independiente SAC', nombreComercial: 'Botica Pruebas',
    direccion: 'Av. Las Pruebas 123', distrito: 'Lima', telefono: '019876543', autorizacionSanitaria: 'AS-42',
    directorTecnico: { nombre: 'Ana Farmaceutica', cqfp: '12345' }
  },
  billing: { igvRateBp: 1800, boletaSeries: 'B001', facturaSeries: 'F001' },
  terminal: { name: 'Caja principal' },
  admin: { username: 'admin.local', fullName: 'Administradora Local', password: PASSWORD, pin: PIN }
}

export function credential(db: Db, id = 'owner') {
  return db.$client.prepare('SELECT * FROM local_credentials WHERE profile_id = ?').get(id) as {
    password_hash: string; failed_attempts: number; locked_until: string | null; valid_until: string
  }
}
