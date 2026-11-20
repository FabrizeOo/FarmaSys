import type { Db } from '../db/client'
import { AppError } from '@shared/errors'
import { isCaptureEnabled } from './capture'
import type { SyncEngine } from './engine'

/** Motor de sincronización activo (lo arranca el proceso main cuando la nube está conectada). */
let engine: SyncEngine | null = null

export function setActiveEngine(e: SyncEngine | null): void {
  engine = e
}

export function activeEngine(): SyncEngine | null {
  return engine
}

/**
 * Autoridad de reversión (docs/SYNC_FASE10.md §6): con la nube conectada, una venta solo se anula en la PC que la emitió
 * (con o sin internet). Así dos PCs nunca anulan la misma venta ni devuelven el stock o el dinero dos veces.
 * El servidor aplica la misma regla. Sin nube (una sola PC) no aplica.
 */
export async function ensureReversalAuthority(db: Db, saleId: string, localTerminalId: string | null): Promise<void> {
  if (!isCaptureEnabled(db)) return
  const sale = db.$client
    .prepare('SELECT s.terminal_id, t.name FROM sales s LEFT JOIN terminals t ON t.id = s.terminal_id WHERE s.id = ?')
    .get(saleId) as { terminal_id: string; name: string | null } | undefined
  if (!sale || sale.terminal_id === localTerminalId) return
  throw new AppError('REGLA_NEGOCIO', `Esta venta se emitió en ${sale.name ? `la PC "${sale.name}"` : 'otra PC'}: anúlela desde esa PC.`)
}
