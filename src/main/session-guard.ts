import { AppError } from '@shared/errors'
import { getDb } from './db/client'
import { getSession, type Session } from './session'
import { isSessionExpired } from './domains/auth/service'

/**
 * Tras un diálogo o un trabajo largo: la sesión que pidió la acción debe seguir siendo la vigente (mismo usuario e
 * inicio, no vencida), con los permisos indicados y, si se pide, con el modo configuración abierto.
 * Así un "Guardar como" dejado abierto no entrega datos ni cambia configuración tras un cierre por inactividad.
 */
export function assertSessionStill(requester: Session, opts: { permissions?: string[]; configMode?: boolean } = {}): void {
  const live = getSession()
  if (!live || live.userId !== requester.userId || live.startedAt !== requester.startedAt || isSessionExpired(getDb(), live)) {
    throw new AppError('NO_AUTENTICADO', 'La sesión cambió mientras se completaba la acción. Ingrese de nuevo y repítala.')
  }
  for (const p of opts.permissions ?? []) {
    if (!live.permissions.has(p as never)) throw new AppError('SIN_PERMISO', 'Sus permisos cambiaron. Repita la acción.')
  }
  if (opts.configMode && (!live.configModeUntil || live.configModeUntil <= Date.now())) {
    throw new AppError('MODO_CONFIGURACION', 'El modo configuración se bloqueó. Desbloquéelo y repita la acción.')
  }
}
