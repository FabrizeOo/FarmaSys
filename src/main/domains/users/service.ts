import { AppError } from '@shared/errors'
import { newId } from '@shared/ids'
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, ROLE_KEYS, ROLE_LABELS, type Permission } from '@shared/permissions'
import type { RoleInfo, UserInfo } from '@shared/ipc/contract'
import type { Db } from '../../db/client'
import { writeAudit } from '../../services/audit'
import type { Session } from '../../session'
import { hashSecret } from '../auth/passwords'
import { getMeta, getSetting } from '../../services/settings'

/** Vigencia de la credencial local en modo una sola PC (no hay servidor que la revalide). */
export const LOCAL_ONLY_VALID_UNTIL = '9999-12-31T23:59:59.999Z'

/**
 * Vigencia del ingreso sin internet para una credencial creada en esta PC: sin nube no vence; con nube vence en
 * `auth.offline_dias` (30 por defecto) y se renueva en cada ingreso con internet.
 */
export function newCredentialValidUntil(db: Db, now = Date.now()): string {
  if (getMeta(db, 'cloud_mode') !== '1') return LOCAL_ONLY_VALID_UNTIL
  return new Date(now + getSetting<number>(db, 'auth.offline_dias', 30) * 86_400_000).toISOString()
}

/**
 * Al pasar a modo nube, las credenciales "solo local" (sin vencimiento) pasan a vencer en `auth.offline_dias` desde
 * ahora, igual que las demás (decisión del usuario, 2026-11-26). Idempotente: solo toca las que siguen sin vencimiento.
 * Devuelve cuántas cambió.
 */
export function capLocalOnlyCredentials(db: Db, now = Date.now()): number {
  if (getMeta(db, 'cloud_mode') !== '1') return 0
  const at = new Date(now).toISOString()
  return db.$client
    .prepare('UPDATE local_credentials SET valid_until = ?, updated_at = ? WHERE valid_until = ?')
    .run(newCredentialValidUntil(db, now), at, LOCAL_ONLY_VALID_UNTIL).changes
}

const DEFAULT_DISCOUNT_BP: Record<string, number> = { admin: 10_000, quimico: 2_000, cajero: 500, almacenero: 0 }

/** Permisos sin los cuales nadie podría volver a administrar el sistema. */
const ADMIN_CORE: Permission[] = ['config.ver', 'config.editar', 'usuarios.gestionar']

/** Crea los roles base que falten. Nunca toca roles existentes (los administra el dueño). */
export function ensureDefaultRoles(db: Db, at = new Date().toISOString()): Map<string, string> {
  const sql = db.$client
  const ids = new Map<string, string>()
  for (const key of ROLE_KEYS) {
    const existing = sql.prepare('SELECT id FROM roles WHERE key = ?').get(key) as { id: string } | undefined
    if (existing) {
      ids.set(key, existing.id)
      continue
    }
    const id = newId()
    sql
      .prepare('INSERT INTO roles (id, created_at, updated_at, key, name, is_system, max_discount_bp) VALUES (?, ?, ?, ?, ?, 1, ?)')
      .run(id, at, at, key, ROLE_LABELS[key], DEFAULT_DISCOUNT_BP[key] ?? 0)
    const insert = sql.prepare('INSERT INTO role_permissions (id, created_at, updated_at, role_id, permission) VALUES (?, ?, ?, ?, ?)')
    for (const p of DEFAULT_ROLE_PERMISSIONS[key]) insert.run(newId(), at, at, id, p)
    ids.set(key, id)
  }
  return ids
}

/**
 * Garantiza que el rol tenga los permisos administrativos básicos (reactiva los borrados).
 * Lo usa el asistente: el rol 'admin' pudo editarse durante la prueba con datos de ejemplo.
 */
export function ensureAdminCore(db: Db, roleId: string, at = new Date().toISOString()): void {
  const sql = db.$client
  for (const p of ADMIN_CORE) {
    const row = sql.prepare('SELECT id, deleted_at FROM role_permissions WHERE role_id = ? AND permission = ?').get(roleId, p) as
      | { id: string; deleted_at: string | null }
      | undefined
    if (!row) {
      sql.prepare('INSERT INTO role_permissions (id, created_at, updated_at, role_id, permission) VALUES (?, ?, ?, ?, ?)').run(newId(), at, at, roleId, p)
    } else if (row.deleted_at) {
      sql.prepare('UPDATE role_permissions SET deleted_at = NULL, updated_at = ?, synced_at = NULL WHERE id = ?').run(at, row.id)
    }
  }
  sql.prepare('UPDATE roles SET deleted_at = NULL, updated_at = ?, synced_at = NULL WHERE id = ? AND deleted_at IS NOT NULL').run(at, roleId)
}

/** Lanza si después del cambio no queda ningún usuario activo capaz de administrar (con PIN). */
export function assertAdminRemains(db: Db): void {
  const row = db.$client
    .prepare(
      `SELECT COUNT(*) AS n FROM profiles p
       JOIN local_credentials lc ON lc.profile_id = p.id
       JOIN roles r ON r.id = p.role_id AND r.deleted_at IS NULL
       WHERE p.active = 1 AND p.deleted_at IS NULL AND p.pin_hash IS NOT NULL
         AND (SELECT COUNT(*) FROM role_permissions rp WHERE rp.role_id = p.role_id AND rp.deleted_at IS NULL
              AND rp.permission IN (${ADMIN_CORE.map(() => '?').join(',')})) = ?`
    )
    .get(...ADMIN_CORE, ADMIN_CORE.length) as { n: number }
  if (row.n === 0) {
    throw new AppError(
      'REGLA_NEGOCIO',
      'Este cambio dejaría el sistema sin ningún administrador activo con PIN. Debe quedar al menos uno.'
    )
  }
}

export function listUsers(db: Db): UserInfo[] {
  const rows = db.$client
    .prepare(
      `SELECT p.id, p.username, p.full_name, p.role_id, r.name AS role_name, p.active, p.pin_hash IS NOT NULL AS has_pin,
              p.cqfp, p.must_change_password, lc.locked_until, pa.locked_until AS pin_locked_until,
              p.auth_user_id, lc.valid_until
       FROM profiles p JOIN roles r ON r.id = p.role_id
       LEFT JOIN local_credentials lc ON lc.profile_id = p.id
       LEFT JOIN pin_attempts pa ON pa.profile_id = p.id
       WHERE p.deleted_at IS NULL ORDER BY p.active DESC, p.full_name`
    )
    .all() as {
    id: string
    username: string
    full_name: string
    role_id: string
    role_name: string
    active: number
    has_pin: number
    cqfp: string | null
    must_change_password: number
    locked_until: string | null
    pin_locked_until: string | null
    auth_user_id: string | null
    valid_until: string | null
  }[]
  const now = new Date().toISOString()
  const cloud = getMeta(db, 'cloud_mode') === '1'
  return rows.map((r) => ({
    id: r.id,
    username: r.username,
    fullName: r.full_name,
    roleId: r.role_id,
    roleLabel: r.role_name,
    active: r.active === 1,
    hasPin: r.has_pin === 1,
    cqfp: r.cqfp,
    mustChangePassword: r.must_change_password === 1,
    locked: (r.locked_until !== null && r.locked_until > now) || (r.pin_locked_until !== null && r.pin_locked_until > now),
    cloudAccount: !cloud ? 'sin_nube' : r.auth_user_id ? 'activa' : 'pendiente',
    offlineUntil: r.valid_until && r.valid_until !== LOCAL_ONLY_VALID_UNTIL ? r.valid_until : null
  }))
}

function requireRole(db: Db, roleId: string): { id: string; key: string; name: string } {
  const role = db.$client.prepare('SELECT id, key, name FROM roles WHERE id = ? AND deleted_at IS NULL').get(roleId) as
    | { id: string; key: string; name: string }
    | undefined
  if (!role) throw new AppError('NO_ENCONTRADO', 'El rol elegido no existe.', { roleId: 'Elija un rol' })
  return role
}

function requireUser(db: Db, id: string): { id: string; username: string; full_name: string; role_id: string; active: number; cqfp: string | null; branch_id: string | null } {
  const user = db.$client
    .prepare('SELECT id, username, full_name, role_id, active, cqfp, branch_id FROM profiles WHERE id = ? AND deleted_at IS NULL')
    .get(id) as { id: string; username: string; full_name: string; role_id: string; active: number; cqfp: string | null; branch_id: string | null } | undefined
  if (!user) throw new AppError('NO_ENCONTRADO', 'El usuario no existe.')
  return user
}

export interface CreateUserInput {
  fullName: string
  username: string
  roleId: string
  password: string
  pin: string | null
  cqfp: string | null
}

/**
 * Crea un usuario local. La contraseña es temporal: debe cambiarla al primer ingreso.
 * Con nube (fase 10) la creación pasa por la Edge Function admin-users.
 */
export async function createUser(db: Db, session: Session, input: CreateUserInput): Promise<string> {
  const sql = db.$client
  requireRole(db, input.roleId)
  if (sql.prepare('SELECT 1 FROM profiles WHERE username = ?').get(input.username)) {
    throw new AppError('CONFLICTO', 'Ese nombre de usuario ya existe.', { username: 'Ya existe, elija otro' })
  }
  const passwordHash = await hashSecret(input.password)
  const pinHash = input.pin ? await hashSecret(input.pin) : null
  const id = newId()
  const at = new Date().toISOString()
  sql.transaction(() => {
    // Revalidar dentro de la transacción (el hash es asíncrono).
    if (sql.prepare('SELECT 1 FROM profiles WHERE username = ?').get(input.username)) {
      throw new AppError('CONFLICTO', 'Ese nombre de usuario ya existe.', { username: 'Ya existe, elija otro' })
    }
    sql
      .prepare(
        `INSERT INTO profiles (id, branch_id, created_at, updated_at, username, full_name, role_id, pin_hash, cqfp, active, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`
      )
      .run(id, session.branchId, at, at, input.username, input.fullName, input.roleId, pinHash, input.cqfp)
    const role = requireRole(db, input.roleId)
    sql
      .prepare(
        `INSERT INTO local_credentials (profile_id, password_hash, permissions_snapshot, role_key, valid_until, failed_attempts, updated_at)
         VALUES (?, ?, '[]', ?, ?, 0, ?)`
      )
      .run(id, passwordHash, role.key, newCredentialValidUntil(db), at)
    writeAudit(db, {
      userId: session.userId,
      action: 'usuario.crear',
      entity: 'profiles',
      entityId: id,
      after: { username: input.username, fullName: input.fullName, role: role.name, esSupervisor: pinHash !== null, cqfp: input.cqfp },
      at
    })
  })()
  return id
}

export interface UpdateUserInput {
  id: string
  fullName: string
  roleId: string
  active: boolean
  cqfp: string | null
}

export function updateUser(db: Db, session: Session, input: UpdateUserInput): void {
  const sql = db.$client
  const before = requireUser(db, input.id)
  const role = requireRole(db, input.roleId)
  if (input.id === session.userId && !input.active) {
    throw new AppError('REGLA_NEGOCIO', 'No puede desactivar su propio usuario.')
  }
  const at = new Date().toISOString()
  sql.transaction(() => {
    sql
      .prepare('UPDATE profiles SET full_name = ?, role_id = ?, active = ?, cqfp = ?, updated_at = ?, synced_at = NULL WHERE id = ?')
      .run(input.fullName, input.roleId, input.active ? 1 : 0, input.cqfp, at, input.id)
    sql.prepare('UPDATE local_credentials SET role_key = ?, updated_at = ? WHERE profile_id = ?').run(role.key, at, input.id)
    assertAdminRemains(db)
    writeAudit(db, {
      userId: session.userId,
      action: 'usuario.editar',
      entity: 'profiles',
      entityId: input.id,
      before: { fullName: before.full_name, roleId: before.role_id, active: before.active === 1, cqfp: before.cqfp },
      after: { fullName: input.fullName, roleId: input.roleId, active: input.active, cqfp: input.cqfp },
      at
    })
  })()
}

export async function resetUserPassword(db: Db, session: Session, id: string, password: string): Promise<void> {
  const user = requireUser(db, id)
  const hashed = await hashSecret(password)
  const at = new Date().toISOString()
  const sql = db.$client
  sql.transaction(() => {
    const updated = sql
      .prepare('UPDATE local_credentials SET password_hash = ?, failed_attempts = 0, locked_until = NULL, valid_until = MIN(valid_until, ?), updated_at = ? WHERE profile_id = ?')
      .run(hashed, newCredentialValidUntil(db), at, id)
    if (updated.changes === 0) {
      const role = sql.prepare('SELECT key FROM roles WHERE id = ?').get(user.role_id) as { key: string }
      sql
        .prepare(
          `INSERT INTO local_credentials (profile_id, password_hash, permissions_snapshot, role_key, valid_until, failed_attempts, updated_at)
           VALUES (?, ?, '[]', ?, ?, 0, ?)`
        )
        .run(id, hashed, role.key, newCredentialValidUntil(db), at)
    }
    // Si el admin se reinicia a sí mismo no se le obliga a cambiarla de nuevo.
    sql
      .prepare('UPDATE profiles SET must_change_password = ?, updated_at = ?, synced_at = NULL WHERE id = ?')
      .run(id === session.userId ? 0 : 1, at, id)
    writeAudit(db, { userId: session.userId, action: 'usuario.reiniciar_contrasena', entity: 'profiles', entityId: id, at })
  })()
}

export async function setUserPin(db: Db, session: Session, id: string, pin: string | null): Promise<void> {
  requireUser(db, id)
  const hashed = pin ? await hashSecret(pin) : null
  const at = new Date().toISOString()
  const sql = db.$client
  sql.transaction(() => {
    sql.prepare('UPDATE profiles SET pin_hash = ?, updated_at = ?, synced_at = NULL WHERE id = ?').run(hashed, at, id)
    sql.prepare('DELETE FROM pin_attempts WHERE profile_id = ?').run(id)
    assertAdminRemains(db)
    writeAudit(db, {
      userId: session.userId,
      action: pin ? 'usuario.asignar_pin' : 'usuario.quitar_pin',
      entity: 'profiles',
      entityId: id,
      at
    })
  })()
}

export function unlockUser(db: Db, session: Session, id: string): void {
  requireUser(db, id)
  const at = new Date().toISOString()
  const sql = db.$client
  sql.transaction(() => {
    sql.prepare('UPDATE local_credentials SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE profile_id = ?').run(at, id)
    sql.prepare('DELETE FROM pin_attempts WHERE profile_id = ?').run(id)
    writeAudit(db, { userId: session.userId, action: 'usuario.desbloquear', entity: 'profiles', entityId: id, at })
  })()
}

export function listRoles(db: Db): RoleInfo[] {
  const sql = db.$client
  const roles = sql
    .prepare(
      `SELECT r.id, r.key, r.name, r.is_system, r.max_discount_bp,
              (SELECT COUNT(*) FROM profiles p WHERE p.role_id = r.id AND p.deleted_at IS NULL AND p.active = 1) AS users
       FROM roles r WHERE r.deleted_at IS NULL ORDER BY r.is_system DESC, r.name`
    )
    .all() as { id: string; key: string; name: string; is_system: number; max_discount_bp: number; users: number }[]
  const perms = sql.prepare('SELECT permission FROM role_permissions WHERE role_id = ? AND deleted_at IS NULL')
  return roles.map((r) => ({
    id: r.id,
    key: r.key,
    name: r.name,
    isSystem: r.is_system === 1,
    maxDiscountBp: r.max_discount_bp,
    activeUsers: r.users,
    permissions: (perms.all(r.id) as { permission: string }[])
      .map((p) => p.permission)
      .filter((p): p is Permission => Object.hasOwn(PERMISSIONS, p))
      .sort()
  }))
}

export interface UpdateRoleInput {
  id: string
  permissions: Permission[]
  maxDiscountBp: number
}

export function updateRole(db: Db, session: Session, input: UpdateRoleInput): void {
  const sql = db.$client
  const role = requireRole(db, input.id)
  const before = listRoles(db).find((r) => r.id === input.id)
  const wanted = new Set(input.permissions)
  const at = new Date().toISOString()
  sql.transaction(() => {
    const current = sql.prepare('SELECT id, permission, deleted_at FROM role_permissions WHERE role_id = ?').all(input.id) as {
      id: string
      permission: string
      deleted_at: string | null
    }[]
    const known = new Set(current.map((c) => c.permission))
    for (const row of current) {
      const keep = wanted.has(row.permission as Permission)
      if (keep && row.deleted_at) {
        sql.prepare('UPDATE role_permissions SET deleted_at = NULL, updated_at = ?, synced_at = NULL WHERE id = ?').run(at, row.id)
      } else if (!keep && !row.deleted_at) {
        sql.prepare('UPDATE role_permissions SET deleted_at = ?, updated_at = ?, synced_at = NULL WHERE id = ?').run(at, at, row.id)
      }
    }
    const insert = sql.prepare('INSERT INTO role_permissions (id, created_at, updated_at, role_id, permission) VALUES (?, ?, ?, ?, ?)')
    for (const p of wanted) if (!known.has(p)) insert.run(newId(), at, at, input.id, p)
    sql
      .prepare('UPDATE roles SET max_discount_bp = ?, updated_at = ?, synced_at = NULL WHERE id = ?')
      .run(input.maxDiscountBp, at, input.id)
    assertAdminRemains(db)
    writeAudit(db, {
      userId: session.userId,
      action: 'rol.editar',
      entity: 'roles',
      entityId: input.id,
      before: { name: role.name, permissions: before?.permissions, maxDiscountBp: before?.maxDiscountBp },
      after: { name: role.name, permissions: [...wanted].sort(), maxDiscountBp: input.maxDiscountBp },
      at
    })
  })()
}
