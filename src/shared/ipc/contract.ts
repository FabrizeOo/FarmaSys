import { z } from 'zod'
import { PERMISSIONS, type Permission } from '../permissions'
import {
  approvalActionSchema,
  fullNameSchema,
  passwordSchema,
  pinSchema,
  usernameSchema
} from '../auth'
import { setupInputSchema } from '../setup'

/**
 * Contrato IPC único entre renderer y main. Cada canal declara:
 *  - el esquema Zod de su entrada (se valida en main, nunca se confía en el renderer),
 *  - el permiso requerido ('public' = sin sesión; 'session' = cualquier usuario logueado),
 *  - el tipo de salida (solo a nivel de tipos).
 */
export type Access = 'public' | 'session' | Permission

export interface ChannelSpec<I extends z.ZodType, O> {
  readonly input: I
  readonly access: Access
  /** Exige el modo configuración desbloqueado con PIN (además del permiso). */
  readonly configMode?: boolean
  /** Solo para inferencia de tipos; nunca tiene valor. */
  readonly __output?: O
}

function channel<O>() {
  return <I extends z.ZodType>(
    input: I,
    access: Access,
    opts: { configMode?: boolean } = {}
  ): ChannelSpec<I, O> => ({ input, access, ...opts })
}

const CFG = { configMode: true } as const

// ---------- Tipos de dominio expuestos ----------

export const themeSchema = z.enum(['light', 'dark', 'system'])
export const textSizeSchema = z.enum(['normal', 'grande'])

/** Preferencias de esta PC (no viajan a la nube). */
export const prefsSchema = z.object({
  theme: themeSchema,
  /** Modo liviano para PCs antiguas: sin animaciones, sombras ni gráficos en vivo. */
  lightMode: z.boolean(),
  /** Desactiva la aceleración por GPU (requiere reiniciar). Útil en equipos con drivers viejos. */
  disableGpu: z.boolean(),
  textSize: textSizeSchema
})
export type Prefs = z.infer<typeof prefsSchema>
export const prefsPatchSchema = prefsSchema.partial().strict()

export interface SystemInfo {
  appVersion: string
  electronVersion: string
  platform: string
  arch: string
  osRelease: string
  totalMemoryMb: number
  cpuCount: number
  dataDir: string
  isPackaged: boolean
  /** true si la PC luce de bajos recursos (sugiere activar modo liviano). */
  lowSpecHint: boolean
}

export interface HealthReport {
  database: { ok: boolean; journalMode: string; schemaVersion: string; sizeKb: number }
  worker: { ok: boolean; roundTripMs: number }
}

export type SyncState = 'solo_local' | 'sincronizado' | 'pendiente' | 'sin_conexion' | 'sincronizando'
export interface SyncStatus {
  state: SyncState
  pending: number
  lastSyncAt: string | null
}

export interface DemoStatus {
  hasDemoData: boolean
  products: number
  sales: number
}

/** Lo que el renderer sabe de la sesión (nunca hashes ni secretos). */
export interface PublicSession {
  userId: string
  username: string
  displayName: string
  role: string
  roleLabel: string
  permissions: Permission[]
  maxDiscountBp: number
  offline: boolean
  mustChangePassword: boolean
  /** ISO hasta el que el modo configuración está desbloqueado; null = bloqueado. */
  configModeUntil: string | null
  /** 0 = sin cierre automático. */
  inactivityMinutes: number
}

export type SessionEndReason = 'logout' | 'inactividad' | 'desactivado' | 'bloqueado'
export interface SessionChanged {
  session: PublicSession | null
  reason?: SessionEndReason
}

export interface SetupStatus {
  needsSetup: boolean
  /** Hay datos de prueba cargados (el login muestra los usuarios demo). */
  demo: boolean
}

export interface Approver {
  id: string
  fullName: string
  roleLabel: string
}

export interface ApprovalGranted {
  approvalId: string
  status: 'verificada' | 'offline_sin_verificar'
  approverName: string
}

export interface PendingApproval {
  id: string
  action: string
  actionLabel: string
  approvedAt: string
  approverName: string
  requesterName: string
  consumedRef: string | null
}

export interface UserInfo {
  id: string
  username: string
  fullName: string
  roleId: string
  roleLabel: string
  active: boolean
  hasPin: boolean
  cqfp: string | null
  mustChangePassword: boolean
  locked: boolean
}

export interface RoleInfo {
  id: string
  key: string
  name: string
  isSystem: boolean
  maxDiscountBp: number
  activeUsers: number
  permissions: Permission[]
}

export interface AuditRow {
  id: string
  occurredAt: string
  userName: string | null
  action: string
  entity: string
  entityId: string | null
  before: unknown
  after: unknown
  machineName: string | null
}

export interface AuditPage {
  rows: AuditRow[]
  total: number
}

export const securitySettingsSchema = z.object({
  /** 0 = nunca cerrar sesión por inactividad. */
  inactivityMinutes: z.number().int().min(0).max(480),
  lockoutMinutes: z.number().int().min(1).max(1440)
})
export type SecuritySettings = z.infer<typeof securitySettingsSchema>

const idSchema = z.string().min(1).max(64)
const permissionSchema = z.enum(Object.keys(PERMISSIONS) as [Permission, ...Permission[]])
const cqfpSchema = z
  .string()
  .trim()
  .max(20)
  .transform((v) => (v === '' ? null : v))
  .nullable()

export const createUserSchema = z.object({
  fullName: fullNameSchema,
  username: usernameSchema,
  roleId: idSchema,
  password: passwordSchema,
  pin: pinSchema.nullable(),
  cqfp: cqfpSchema
})

export const updateUserSchema = z.object({
  id: idSchema,
  fullName: fullNameSchema,
  roleId: idSchema,
  active: z.boolean(),
  cqfp: cqfpSchema
})

export const auditQuerySchema = z.object({
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
  search: z.string().trim().max(80).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional()
})

// ---------- Canales ----------

export const ipcContract = {
  'system.info': channel<SystemInfo>()(z.undefined(), 'public'),
  'system.health': channel<HealthReport>()(z.undefined(), 'public'),
  'prefs.get': channel<Prefs>()(z.undefined(), 'public'),
  'prefs.update': channel<Prefs>()(prefsPatchSchema, 'public'),
  'sync.status': channel<SyncStatus>()(z.undefined(), 'public'),
  'app.relaunch': channel<void>()(z.undefined(), 'public'),
  'demo.status': channel<DemoStatus>()(z.undefined(), 'public'),
  'demo.seed': channel<DemoStatus>()(z.undefined(), 'config.editar', CFG),
  /** Exige escribir la frase de confirmación: es irreversible. */
  'demo.wipe': channel<DemoStatus>()(
    z.object({ confirmation: z.literal('BORRAR DATOS DE PRUEBA') }),
    'config.editar',
    CFG
  ),

  // Primer arranque (solo funcionan mientras no exista ningún usuario)
  'setup.status': channel<SetupStatus>()(z.undefined(), 'public'),
  'setup.complete': channel<void>()(setupInputSchema, 'public'),
  'setup.loadDemo': channel<DemoStatus>()(z.undefined(), 'public'),

  // Sesión
  'auth.session': channel<PublicSession | null>()(z.undefined(), 'public'),
  'auth.login': channel<PublicSession>()(
    z.object({ username: z.string().trim().toLowerCase().min(1).max(40), password: z.string().min(1).max(128) }),
    'public'
  ),
  'auth.logout': channel<void>()(z.undefined(), 'session'),
  /** El renderer avisa que hubo interacción (teclado/mouse); reinicia el contador de inactividad. */
  'auth.activity': channel<void>()(z.undefined(), 'session'),
  'auth.changePassword': channel<PublicSession>()(
    z.object({ current: z.string().min(1).max(128), next: passwordSchema }),
    'session'
  ),
  'auth.changePin': channel<void>()(z.object({ password: z.string().min(1).max(128), pin: pinSchema }), 'session'),

  // Modo configuración
  'config.unlock': channel<PublicSession>()(z.object({ pin: z.string().regex(/^\d{4,6}$/) }), 'config.ver'),
  'config.lock': channel<PublicSession>()(z.undefined(), 'session'),
  'security.get': channel<SecuritySettings>()(z.undefined(), 'config.ver', CFG),
  'security.update': channel<SecuritySettings>()(securitySettingsSchema, 'config.editar', CFG),

  // Aprobaciones con PIN
  'approvals.approvers': channel<Approver[]>()(z.object({ action: approvalActionSchema }), 'session'),
  'approvals.request': channel<ApprovalGranted>()(
    z.object({
      action: approvalActionSchema,
      // Solo JSON: el contenido aprobado se sella con un hash de su forma canónica.
      payload: z.json(),
      approverId: idSchema,
      pin: z.string().regex(/^\d{4,6}$/, 'PIN de 4 a 6 dígitos')
    }),
    'session'
  ),
  'approvals.pending': channel<PendingApproval[]>()(z.undefined(), 'revision.supervisar'),
  'approvals.review': channel<void>()(
    z.object({ id: idSchema, decision: z.enum(['revisada', 'rechazada']), notes: z.string().trim().min(3).max(500) }),
    'revision.supervisar'
  ),

  // Usuarios y roles (modo configuración)
  'users.list': channel<UserInfo[]>()(z.undefined(), 'usuarios.gestionar', CFG),
  'users.create': channel<UserInfo[]>()(createUserSchema, 'usuarios.gestionar', CFG),
  'users.update': channel<UserInfo[]>()(updateUserSchema, 'usuarios.gestionar', CFG),
  'users.resetPassword': channel<UserInfo[]>()(z.object({ id: idSchema, password: passwordSchema }), 'usuarios.gestionar', CFG),
  'users.setPin': channel<UserInfo[]>()(z.object({ id: idSchema, pin: pinSchema.nullable() }), 'usuarios.gestionar', CFG),
  'users.unlock': channel<UserInfo[]>()(z.object({ id: idSchema }), 'usuarios.gestionar', CFG),
  'roles.list': channel<RoleInfo[]>()(z.undefined(), 'usuarios.gestionar', CFG),
  'roles.update': channel<RoleInfo[]>()(
    z.object({
      id: idSchema,
      permissions: z.array(permissionSchema).max(100),
      maxDiscountBp: z.number().int().min(0).max(10_000)
    }),
    'usuarios.gestionar',
    CFG
  ),

  // Auditoría
  'audit.list': channel<AuditPage>()(auditQuerySchema, 'auditoria.ver')
} as const

export type IpcContract = typeof ipcContract
export type Channel = keyof IpcContract
export type InputOf<C extends Channel> = z.input<IpcContract[C]['input']>
export type ParsedInputOf<C extends Channel> = z.output<IpcContract[C]['input']>
export type OutputOf<C extends Channel> = IpcContract[C] extends ChannelSpec<z.ZodType, infer O> ? O : never

// ---------- Eventos main → renderer ----------

export interface IpcEvents {
  'sync.status': SyncStatus
  'prefs.changed': Prefs
  'session.changed': SessionChanged
}
export type EventName = keyof IpcEvents

export { IPC_INVOKE, IPC_EVENT_PREFIX } from "./constants"
