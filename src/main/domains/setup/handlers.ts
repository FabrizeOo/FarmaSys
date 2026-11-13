import { AppError } from '@shared/errors'
import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { log } from '../../logger'
import { demoStatus, seedIfEmpty } from '../demo/handlers'
import { completeSetup, needsSetup } from './service'

export function registerSetupHandlers(): void {
  handle('setup.status', () => {
    const db = getDb()
    return { needsSetup: needsSetup(db), demo: demoStatus(db).hasDemoData }
  })

  handle('setup.complete', async (input) => {
    const db = getDb()
    await completeSetup(db, input)
    log.info('Instalación configurada')
  })

  // Probar la app sin configurar nada: solo en una instalación sin usuarios ni datos.
  handle('setup.loadDemo', () => {
    const db = getDb()
    if (!needsSetup(db)) throw new AppError('CONFLICTO', 'Esta instalación ya está configurada.')
    return seedIfEmpty(db)
  })
}
