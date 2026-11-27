import {
  CONFIG_MODE_MINUTES,
  DEFAULT_INACTIVITY_MINUTES,
  DEFAULT_LOCKOUT_MINUTES,
  MAX_FAILED_ATTEMPTS
} from '@shared/auth'
import { AppError } from '@shared/errors'
import { formatLimaDateTime } from '@shared/dates'
import { PERMISSIONS, type Permission } from '@shared/permissions'
import type { PublicSession } from '@shared/ipc/contract'
import type { Db } from '../../db/client'
import { writeAudit } from '../../services/audit'
import { getInstallation } from '../../services/installation'
import { getMeta, getSetting } from '../../services/settings'
import type { Session } from '../../session'
import { hashSecret, verifySecret } from './passwords'

const BAD_CREDENTIALS = 'Usuario o contraseña incorrectos.'

/**
 * Serializa las verificaciones de contraseña/PIN: evita que intentos en paralelo
 * esquiven el contador de bloqueo.
 */
let chain: Promise<unknown> = Promise.resolve()
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}

/** true cuando esta PC está conectada a Supabase (fase 10). Sin nube, la base local es la autoridad. */
export function isCloudMode(db: Db): boolean {
  return getMeta(db, 'cloud_mode') === '1'
}

export function lockoutMinutes(db: Db): number {
  return getSetting(db, 'auth.lockout_minutes', DEFAULT_LOCKOUT_MINUTES)
}

export function inactivityMinutes(db: Db): number {
  return getSetting(db, 'auth.inactivity_minutes', DEFAULT_INACTIVITY_MINUTES)
}

function untilText(iso: string): string {
  return formatLimaDateTime(iso).split(' ').pop() ?? iso
}

interface ProfileRow {
  id: string
  username: string
  full_name: string
  branch_id: string | null
  role_id: string
  active: number
  pin_hash: string | null
  cqfp: string | null
  must_change_password: number
  role_key: string
  role_name: string
  max_discount_bp: number
}

const PROFILE_SQL = `SELECT p.id, p.username, p.full_name, p.branch_id, p.role_id, p.active, p.pin_hash, p.cqfp, p.must_change_password,
  r.key AS role_key, r.name AS role_name, r.max_discount_bp
  FROM profiles p JOIN roles r ON r.id = p.role_id
  WHERE p.deleted_at IS NULL AND r.deleted_at IS NULL`

function findProfileByUsername(db: Db, username: string): ProfileRow | undefined {
  return db.$client.prepare(`${PROFILE_SQL} AND p.username = ?`).get(username) as ProfileRow | undefined
}

export function findProfile(db: Db, id: string): ProfileRow | undefined {
  return db.$client.prepare(`${PROFILE_SQL} AND p.id = ?`).get(id) as ProfileRow | undefined
}

export function rolePermissions(db: Db, roleId: string): Permission[] {
  const rows = db.$client
    .prepare('SELECT permission FROM role_permissions WHERE role_id = ? AND deleted_at IS NULL ORDER BY permission')
    .all(roleId) as { permission: string }[]
  return rows.map((r) => r.permission).filter((p): p is Permission => Object.hasOwn(PERMISSIONS, p))
}

function buildSession(db: Db, profile: ProfileRow, now: number, offline: boolean): Session {
  const install = getInstallation(db)
  const branchId = profile.branch_id ?? install.branchId
  if (!branchId) throw new AppError('SIN_CONFIGURAR', 'Esta computadora todavía no está configurada.')
  return {
    userId: profile.id,
    username: profile.username,
    displayName: profile.full_name,
    roleId: profile.role_id,
    role: profile.role_key,
    roleLabel: profile.role_name,
    branchId,
    terminalId: install.terminalId,
    permissions: new Set(rolePermissions(db, profile.role_id)),
    maxDiscountBp: profile.max_discount_bp,
    startedAt: new Date(now).toISOString(),
    offline,
    mustChangePassword: profile.must_change_password === 1,
    lastActivityAt: now,
    configModeUntil: null
  }
}

/** Vuelve a leer rol y permisos del usuario (p. ej. después de que el admin los cambie). */
export function refreshSession(db: Db, session: Session): Session | null {
  const profile = findProfile(db, session.userId)
  if (!profile || profile.active !== 1) return null
  const fresh = buildSession(db, profile, Date.parse(session.startedAt), session.offline)
  return { ...fresh, lastActivityAt: session.lastActivityAt, configModeUntil: session.configModeUntil }
}

export function toPublicSession(session: Session, db: Db): PublicSession {
  return {
    userId: session.userId,
    username: session.username,
    displayName: session.displayName,
    role: session.role,
    roleLabel: session.roleLabel,
    permissions: [...session.permissions],
    maxDiscountBp: session.maxDiscountBp,
    offline: session.offline,
    mustChangePassword: session.mustChangePassword,
    configModeUntil: session.configModeUntil ? new Date(session.configModeUntil).toISOString() : null,
    inactivityMinutes: inactivityMinutes(db)
  }
}

interface CredentialRow {
  password_hash: string
  valid_until: string
  failed_attempts: number
  locked_until: string | null
}

/**
 * Verifica la contraseña aplicando el contador de bloqueo (5 fallos). Se usa en el ingreso y
 * al reautenticarse dentro de una sesión (cambiar contraseña o PIN): así una sesión desatendida
 * no permite adivinar la contraseña sin límite. Llamar dentro de serialized().
 */
async function checkPasswordWithLockout(db: Db, profileId: string, cred: CredentialRow, password: string, now: number, badMessage: string): Promise<void> {
  const sql = db.$client
  const nowIso = new Date(now).toISOString()
  if (cred.locked_until && cred.locked_until > nowIso) {
    throw new AppError(
      'BLOQUEADO',
      `Usuario bloqueado por ${MAX_FAILED_ATTEMPTS} intentos fallidos. Intente después de las ${untilText(cred.locked_until)} o pida al administrador que lo desbloquee.`
    )
  }
  if (await verifySecret(cred.password_hash, password)) return
  const row = sql
    .prepare(
      `UPDATE local_credentials SET failed_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= ? THEN 1 ELSE failed_attempts + 1 END,
         locked_until = CASE WHEN locked_until IS NOT NULL AND locked_until <= ? THEN NULL ELSE locked_until END, updated_at = ?
       WHERE profile_id = ? RETURNING failed_attempts`
    )
    .get(nowIso, nowIso, nowIso, profileId) as { failed_attempts: number }
  writeAudit(db, { userId: profileId, action: 'auth.login_fallido', entity: 'profiles', entityId: profileId, at: nowIso })
  if (row.failed_attempts >= MAX_FAILED_ATTEMPTS) {
    const until = new Date(now + lockoutMinutes(db) * 60_000).toISOString()
    sql
      .prepare('UPDATE local_credentials SET failed_attempts = 0, locked_until = ?, updated_at = ? WHERE profile_id = ?')
      .run(until, nowIso, profileId)
    writeAudit(db, { userId: profileId, action: 'auth.bloqueo', entity: 'profiles', entityId: profileId, after: { lockedUntil: until }, at: nowIso })
    throw new AppError(
      'BLOQUEADO',
      `Usuario bloqueado por ${MAX_FAILED_ATTEMPTS} intentos fallidos. Intente después de las ${untilText(until)} o pida al administrador que lo desbloquee.`
    )
  }
  const left = MAX_FAILED_ATTEMPTS - row.failed_attempts
  throw new AppError('CREDENCIALES', left <= 2 ? `${badMessage} Le quedan ${left} intento(s).` : badMessage)
}

/** Reautenticación dentro de la sesión, con el mismo bloqueo que el ingreso. */
function reauthenticate(db: Db, profileId: string, password: string, field: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const cred = db.$client
      .prepare('SELECT password_hash, valid_until, failed_attempts, locked_until FROM local_credentials WHERE profile_id = ?')
      .get(profileId) as CredentialRow | undefined
    if (!cred) {
      await verifySecret(null, password)
      throw new AppError('CREDENCIALES', 'La contraseña no es correcta.', { [field]: 'Contraseña incorrecta' })
    }
    try {
      await checkPasswordWithLockout(db, profileId, cred, password, now, 'La contraseña no es correcta.')
    } catch (err) {
      if (err instanceof AppError && err.code === 'CREDENCIALES') throw new AppError('CREDENCIALES', err.message, { [field]: err.message })
      throw err
    }
    db.$client.prepare('UPDATE local_credentials SET failed_attempts = 0 WHERE profile_id = ?').run(profileId)
  })
}

export function login(db: Db, username: string, password: string, now = Date.now()): Promise<Session> {
  return serialized(async () => {
    const sql = db.$client
    const profile = findProfileByUsername(db, username)
    const cred = profile
      ? (sql
          .prepare('SELECT password_hash, valid_until, failed_attempts, locked_until FROM local_credentials WHERE profile_id = ?')
          .get(profile.id) as CredentialRow | undefined)
      : undefined

    if (!profile || !cred) {
      await verifySecret(null, password)
      throw new AppError('CREDENCIALES', BAD_CREDENTIALS)
    }
    const nowIso = new Date(now).toISOString()
    await checkPasswordWithLockout(db, profile.id, cred, password, now, BAD_CREDENTIALS)

    if (profile.active !== 1) throw new AppError('DESACTIVADO', 'Su usuario está desactivado. Consulte al administrador.')
    const cloud = isCloudMode(db)
    if (cloud && cred.valid_until < nowIso) {
      throw new AppError(
        'VENCIDO',
        'Su acceso sin internet venció. Conéctese a internet para ingresar. Si ya tiene internet y no puede entrar, pida al administrador que restablezca su contraseña.'
      )
    }

    const session = buildSession(db, profile, now, cloud)
    sql
      .prepare(
        'UPDATE local_credentials SET failed_attempts = 0, locked_until = NULL, permissions_snapshot = ?, role_key = ?, updated_at = ? WHERE profile_id = ?'
      )
      .run(JSON.stringify([...session.permissions]), profile.role_key, nowIso, profile.id)
    writeAudit(db, { userId: profile.id, action: 'auth.login', entity: 'profiles', entityId: profile.id, after: { offline: cloud }, at: nowIso })
    return session
  })
}

/** Verifica el PIN de supervisor de un usuario, con bloqueo propio tras 5 fallos. */
export function verifyPin(db: Db, profileId: string, pin: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const sql = db.$client
    const profile = findProfile(db, profileId)
    if (!profile || profile.active !== 1) throw new AppError('CREDENCIALES', 'El supervisor elegido no está disponible.')
    if (!profile.pin_hash) throw new AppError('SIN_PIN', `${profile.full_name} todavía no tiene PIN de supervisor.`)
    const nowIso = new Date(now).toISOString()
    const state = sql.prepare('SELECT failed_attempts, locked_until FROM pin_attempts WHERE profile_id = ?').get(profileId) as
      | { failed_attempts: number; locked_until: string | null }
      | undefined
    if (state?.locked_until && state.locked_until > nowIso) {
      throw new AppError('BLOQUEADO', `El PIN de ${profile.full_name} está bloqueado hasta las ${untilText(state.locked_until)}.`)
    }
    if (await verifySecret(profile.pin_hash, pin)) {
      sql.prepare('DELETE FROM pin_attempts WHERE profile_id = ?').run(profileId)
      return
    }
    const row = sql
      .prepare(
        `INSERT INTO pin_attempts (profile_id, failed_attempts, locked_until, updated_at) VALUES (?, 1, NULL, ?)
         ON CONFLICT(profile_id) DO UPDATE SET
           failed_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= excluded.updated_at THEN 1 ELSE failed_attempts + 1 END,
           locked_until = CASE WHEN locked_until IS NOT NULL AND locked_until <= excluded.updated_at THEN NULL ELSE locked_until END,
           updated_at = excluded.updated_at
         RETURNING failed_attempts`
      )
      .get(profileId, nowIso) as { failed_attempts: number }
    if (row.failed_attempts >= MAX_FAILED_ATTEMPTS) {
      const until = new Date(now + lockoutMinutes(db) * 60_000).toISOString()
      sql.prepare('UPDATE pin_attempts SET failed_attempts = 0, locked_until = ?, updated_at = ? WHERE profile_id = ?').run(until, nowIso, profileId)
      writeAudit(db, { userId: profileId, action: 'pin.bloqueo', entity: 'profiles', entityId: profileId, after: { lockedUntil: until }, at: nowIso })
      throw new AppError('BLOQUEADO', `PIN incorrecto. El PIN de ${profile.full_name} quedó bloqueado hasta las ${untilText(until)}.`)
    }
    const left = MAX_FAILED_ATTEMPTS - row.failed_attempts
    throw new AppError('PIN_INCORRECTO', `PIN incorrecto. Le quedan ${left} intento(s).`)
  })
}

/** Desbloquea el modo configuración con el PIN del propio administrador. */
export async function unlockConfigMode(db: Db, session: Session, pin: string, now = Date.now()): Promise<number> {
  if (!session.permissions.has('config.ver')) throw new AppError('SIN_PERMISO', 'Su usuario no puede entrar al modo configuración.')
  await verifyPin(db, session.userId, pin, now)
  writeAudit(db, { userId: session.userId, action: 'config.desbloquear', entity: 'profiles', entityId: session.userId })
  return now + CONFIG_MODE_MINUTES * 60_000
}

/** Verifica la contraseña del usuario conectado (con el mismo bloqueo que el ingreso). */
export function verifyOwnPassword(db: Db, session: Session, password: string): Promise<void> {
  return reauthenticate(db, session.userId, password, 'password')
}

export async function changeOwnPassword(db: Db, session: Session, current: string, next: string): Promise<void> {
  const sql = db.$client
  await reauthenticate(db, session.userId, current, 'current')
  if (current === next) throw new AppError('VALIDACION', 'La nueva contraseña debe ser distinta a la actual.', { next: 'Use una contraseña distinta' })
  const hashed = await hashSecret(next)
  const at = new Date().toISOString()
  db.$client.transaction(() => {
    sql.prepare('UPDATE local_credentials SET password_hash = ?, updated_at = ? WHERE profile_id = ?').run(hashed, at, session.userId)
    sql
      .prepare('UPDATE profiles SET must_change_password = 0, updated_at = ?, synced_at = NULL WHERE id = ?')
      .run(at, session.userId)
    writeAudit(db, { userId: session.userId, action: 'auth.cambiar_contrasena', entity: 'profiles', entityId: session.userId, at })
  })()
}

export async function changeOwnPin(db: Db, session: Session, password: string, pin: string): Promise<void> {
  const sql = db.$client
  await reauthenticate(db, session.userId, password, 'password')
  const hashed = await hashSecret(pin)
  const at = new Date().toISOString()
  db.$client.transaction(() => {
    sql.prepare('UPDATE profiles SET pin_hash = ?, updated_at = ?, synced_at = NULL WHERE id = ?').run(hashed, at, session.userId)
    sql.prepare('DELETE FROM pin_attempts WHERE profile_id = ?').run(session.userId)
    writeAudit(db, { userId: session.userId, action: 'auth.cambiar_pin', entity: 'profiles', entityId: session.userId, at })
  })()
}

/** true si la sesión superó el tiempo de inactividad configurado (0 = nunca expira). */
export function isSessionExpired(db: Db, session: Session, now = Date.now()): boolean {
  const minutes = inactivityMinutes(db)
  return minutes > 0 && now - session.lastActivityAt > minutes * 60_000
}
