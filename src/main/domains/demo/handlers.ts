import type { DemoStatus } from '@shared/ipc/contract'
import { AppError } from '@shared/errors'
import { limaDate } from '@shared/dates'
import { getDb, type Db } from '../../db/client'
import { seedDemoData } from '../../db/seed/seed'
import { rebuildSearchIndex } from '../products/service'
import { wipeDemoData, type WipeSummary } from '../../db/seed/wipe'
import { handle } from '../../ipc/registry'
import { log } from '../../logger'
import { writeAudit } from '../../services/audit'
import { getSession } from '../../session'
import { endSession } from '../auth/handlers'
import { assertAdminRemains } from '../users/service'

export function demoStatus(db: Db): DemoStatus {
  const flag = db.$client.prepare("SELECT value FROM local_meta WHERE key = 'demo_data'").get() as
    | { value: string }
    | undefined
  const count = (table: string) =>
    (db.$client.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  return { hasDemoData: flag?.value === '1', products: count('products'), sales: count('sales') }
}

/** Siembra datos de prueba solo si la base no tiene datos de negocio reales. */
export function seedIfEmpty(db: Db): DemoStatus {
  const status = demoStatus(db)
  if (status.hasDemoData) throw new AppError('CONFLICTO', 'Los datos de prueba ya están cargados.')
  if (status.products > 0 || status.sales > 0) {
    throw new AppError(
      'REGLA_NEGOCIO',
      'La base ya tiene productos o ventas propios. Los datos de prueba solo se cargan en una instalación vacía.'
    )
  }
  const started = Date.now()
  seedDemoData(db, { today: limaDate() })
  rebuildSearchIndex(db)
  log.info(`Datos de prueba cargados en ${Date.now() - started} ms`)
  return demoStatus(db)
}

/**
 * Borra los datos de prueba. Si quedan usuarios reales, alguno debe poder administrar
 * (si no queda nadie, vuelve el asistente de primer arranque).
 */
export function safeWipeDemo(db: Db): WipeSummary {
  return db.$client.transaction(() => {
    const result = wipeDemoData(db)
    const remaining = db.$client.prepare('SELECT COUNT(*) AS n FROM profiles WHERE deleted_at IS NULL AND active = 1').get() as { n: number }
    if (remaining.n > 0) {
      try {
        assertAdminRemains(db)
      } catch {
        throw new AppError(
          'REGLA_NEGOCIO',
          'Después de borrar los usuarios de prueba no quedaría ningún administrador. Cree antes un usuario administrador real con PIN.'
        )
      }
    }
    return result
  })()
}

export function registerDemoHandlers(): void {
  handle('demo.status', () => demoStatus(getDb()))
  handle('demo.seed', (_input, ctx) => {
    const db = getDb()
    const status = seedIfEmpty(db)
    writeAudit(db, { userId: ctx.session?.userId ?? null, action: 'demo.cargar', entity: 'local_meta', after: status })
    return status
  })
  handle('demo.wipe', () => {
    const db = getDb()
    if (!demoStatus(db).hasDemoData) {
      throw new AppError('REGLA_NEGOCIO', 'No hay datos de prueba que borrar.')
    }
    const summary = safeWipeDemo(db)
    log.warn('Datos de prueba borrados', summary)
    const session = getSession()
    const stillExists = session
      ? db.$client.prepare('SELECT 1 FROM profiles WHERE id = ?').get(session.userId) !== undefined
      : false
    writeAudit(db, { userId: stillExists ? (session?.userId ?? null) : null, action: 'demo.borrar', entity: 'local_meta', after: summary.deleted })
    // Si quien borró era un usuario de prueba, su cuenta ya no existe: se cierra la sesión.
    if (session && !stillExists) endSession(db, 'desactivado')
    return demoStatus(db)
  })
}
