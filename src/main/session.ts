import type { Permission } from '@shared/permissions'

/** Sesión del usuario actual. Vive solo en el proceso main; el renderer nunca la puede alterar. */
export interface Session {
  userId: string
  username: string
  displayName: string
  roleId: string
  /** Clave del rol (admin, quimico, cajero, almacenero o uno personalizado). */
  role: string
  roleLabel: string
  branchId: string
  terminalId: string | null
  permissions: ReadonlySet<Permission>
  maxDiscountBp: number
  startedAt: string
  offline: boolean
  mustChangePassword: boolean
  /** Epoch ms de la última interacción del usuario (para el cierre por inactividad). */
  lastActivityAt: number
  /** Epoch ms hasta el que el modo configuración está desbloqueado (null = bloqueado). */
  configModeUntil: number | null
}

let current: Session | null = null

export function getSession(): Session | null {
  return current
}

export function setSession(session: Session | null): void {
  current = session
}

/** Actualiza campos de la sesión activa (solo si sigue siendo la del mismo usuario). */
export function patchSession(userId: string, patch: Partial<Pick<Session, 'lastActivityAt' | 'configModeUntil' | 'mustChangePassword'>>): void {
  if (current && current.userId === userId) current = { ...current, ...patch }
}
