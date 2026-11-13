import type { SyncStatus } from '@shared/ipc/contract'

/**
 * Estado de sincronización mostrado en la barra superior.
 * Mientras no haya nube configurada (modo una sola PC), el estado es "solo_local".
 * El motor real de sincronización se implementa en la fase 10.
 */
let status: SyncStatus = { state: 'solo_local', pending: 0, lastSyncAt: null }

export function getSyncStatus(): SyncStatus {
  return status
}

export function setSyncStatus(next: SyncStatus): void {
  status = next
}
