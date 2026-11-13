import type { DemoStatus } from '@shared/ipc/contract'
import { AppError } from '@shared/errors'
import { limaDate } from '@shared/dates'
import { getDb, type Db } from '../../db/client'
import { seedDemoData } from '../../db/seed/seed'
import { wipeDemoData } from '../../db/seed/wipe'
import { handle } from '../../ipc/registry'
import { log } from '../../logger'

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
  log.info(`Datos de prueba cargados en ${Date.now() - started} ms`)
  return demoStatus(db)
}

export function registerDemoHandlers(): void {
  handle('demo.status', () => demoStatus(getDb()))
  handle('demo.seed', () => seedIfEmpty(getDb()))
  handle('demo.wipe', () => {
    const db = getDb()
    if (!demoStatus(db).hasDemoData) {
      throw new AppError('REGLA_NEGOCIO', 'No hay datos de prueba que borrar.')
    }
    const summary = wipeDemoData(db)
    log.warn('Datos de prueba borrados', summary)
    return demoStatus(db)
  })
}
