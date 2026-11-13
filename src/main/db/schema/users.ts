import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { bool, commonColumns, json } from './common'
import { terminals } from './org'

export const roles = sqliteTable(
  'roles',
  {
    ...commonColumns(),
    /** admin | quimico | cajero | almacenero (o personalizados) */
    key: text().notNull(),
    name: text().notNull(),
    isSystem: bool(),
    /** Descuento máximo permitido sin autorización, en puntos básicos (1000 = 10 %). */
    maxDiscountBp: integer().notNull().default(0)
  },
  (t) => [uniqueIndex('roles_key_uq').on(t.key)]
)

export const rolePermissions = sqliteTable(
  'role_permissions',
  {
    ...commonColumns(),
    roleId: text()
      .notNull()
      .references(() => roles.id),
    permission: text().notNull()
  },
  (t) => [uniqueIndex('role_permissions_uq').on(t.roleId, t.permission)]
)

/** Usuarios del sistema (espejo de Supabase Auth + datos de negocio). */
export const profiles = sqliteTable(
  'profiles',
  {
    ...commonColumns(),
    /** id del usuario en Supabase Auth (nulo en modo una sola PC). */
    authUserId: text(),
    username: text().notNull(),
    fullName: text().notNull(),
    email: text(),
    roleId: text()
      .notNull()
      .references(() => roles.id),
    /** Hash argon2 del PIN de supervisor (nulo si no tiene). */
    pinHash: text(),
    /** Colegiatura del Químico Farmacéutico (CQFP). */
    cqfp: text(),
    active: bool().default(true),
    /** El administrador reinició la contraseña: debe cambiarla al ingresar. */
    mustChangePassword: bool()
  },
  (t) => [uniqueIndex('profiles_username_uq').on(t.username), index('profiles_branch_idx').on(t.branchId)]
)

/**
 * Credenciales para ingresar sin internet (solo local, nunca se sincroniza).
 * Vence si no se revalida en línea dentro del plazo configurado.
 */
export const localCredentials = sqliteTable('local_credentials', {
  profileId: text()
    .primaryKey()
    .references(() => profiles.id),
  passwordHash: text().notNull(),
  permissionsSnapshot: json().$type<string[]>().notNull(),
  roleKey: text().notNull(),
  validUntil: text().notNull(),
  failedAttempts: integer().notNull().default(0),
  lockedUntil: text(),
  lastOnlineAuthAt: text(),
  updatedAt: text().notNull()
})

/** Aprobaciones con PIN (supervisor o Químico Farmacéutico). */
export const approvals = sqliteTable(
  'approvals',
  {
    ...commonColumns(),
    /** Acción aprobada: venta.anular, inventario.ajustar, caja.reabrir, venta.controlado, descuento.extra… */
    action: text().notNull(),
    /** SHA-256 del contenido exacto aprobado. */
    payloadHash: text().notNull(),
    approverId: text()
      .notNull()
      .references(() => profiles.id),
    requestedBy: text()
      .notNull()
      .references(() => profiles.id),
    terminalId: text().references(() => terminals.id),
    /** pin_online | pin_offline | pin_local (modo una sola PC: la base local es la autoridad) */
    method: text().notNull(),
    /** verificada | offline_sin_verificar | revisada | rechazada */
    status: text().notNull(),
    approvedAt: text().notNull(),
    reviewedBy: text().references(() => profiles.id),
    reviewedAt: text(),
    reviewNotes: text(),
    /** Momento en que la operación aprobada la usó (una aprobación sirve una sola vez). */
    consumedAt: text(),
    /** Entidad que consumió la aprobación (p. ej. id de la venta anulada). */
    consumedRef: text()
  },
  (t) => [index('approvals_status_idx').on(t.status)]
)

/** Intentos fallidos de PIN por usuario en esta PC (solo local). */
export const pinAttempts = sqliteTable('pin_attempts', {
  profileId: text()
    .primaryKey()
    .references(() => profiles.id),
  failedAttempts: integer().notNull().default(0),
  lockedUntil: text(),
  updatedAt: text().notNull()
})

/** Auditoría: append-only. Nunca se edita ni se borra. */
export const auditLog = sqliteTable(
  'audit_log',
  {
    ...commonColumns(),
    userId: text().references(() => profiles.id),
    action: text().notNull(),
    entity: text().notNull(),
    entityId: text(),
    before: json(),
    after: json(),
    terminalId: text(),
    machineName: text(),
    occurredAt: text().notNull()
  },
  (t) => [
    index('audit_log_entity_idx').on(t.entity, t.entityId),
    index('audit_log_occurred_idx').on(t.occurredAt)
  ]
)

