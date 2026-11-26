import { AppError } from '@shared/errors'
import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { log } from '../../logger'
import { getMeta } from '../../services/settings'
import { demoStatus, seedIfEmpty } from '../demo/handlers'
import { completeSetup, discardAbandonedJoin, needsSetup, withSetupLock } from './service'

export function registerSetupHandlers(): void {
  handle('setup.status', () => {
    const db = getDb()
    return { needsSetup: needsSetup(db), demo: demoStatus(db).hasDemoData, joining: getMeta(db, 'nube.estado') === 'descargando' }
  })

  handle('setup.complete', (input) =>
    withSetupLock(async () => {
      const db = getDb()
      discardAbandonedJoin(db)
      if (getMeta(db, 'nube.estado')) throw new AppError('CONFLICTO', 'Esta PC se está uniendo a una farmacia en la nube: termine ese paso.')
      await completeSetup(db, input)
      log.info('Instalación configurada')
    })
  )

  // Probar la app sin configurar nada: solo en una instalación sin usuarios ni datos.
  handle('setup.loadDemo', () =>
    withSetupLock(() => {
      const db = getDb()
      discardAbandonedJoin(db)
      if (!needsSetup(db) || getMeta(db, 'nube.estado')) throw new AppError('CONFLICTO', 'Esta instalación ya está configurada.')
      return seedIfEmpty(db)
    })
  )
}
