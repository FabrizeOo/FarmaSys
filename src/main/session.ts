import type { Permission, RoleKey } from '@shared/permissions'

/** Sesión del usuario actual. Vive solo en el proceso main; el renderer nunca la puede alterar. */
export interface Session {
  userId: string
  displayName: string
  role: RoleKey
  branchId: string
  permissions: ReadonlySet<Permission>
  startedAt: string
  offline: boolean
}

let current: Session | null = null

export function getSession(): Session | null {
  return current
}

export function setSession(session: Session | null): void {
  current = session
}
