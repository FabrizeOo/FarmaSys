import type { DocLookupConfig } from '@shared/doclookup'
import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { writeAudit } from '../../services/audit'
import { getSecret, hasSecret, setSecret } from '../../services/secrets'
import { withoutCapture } from '../../sync/capture'
import { sessionOf } from '../products/handlers'
import { lookupDocument } from './service'

const TOKEN_KEY = 'apiperu_token'

const config = (): DocLookupConfig => ({ hasToken: hasSecret(getDb(), TOKEN_KEY) })

export function registerDocLookupHandlers(): void {
  handle('doclookup.query', (input) => lookupDocument(input, getSecret(getDb(), TOKEN_KEY)))
  handle('doclookup.config', () => config())
  handle('doclookup.saveConfig', (input, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    // El token es un secreto de esta PC (no se sincroniza): su auditoría también queda local, sin operación de nube.
    withoutCapture(() =>
      db.$client.transaction(() => {
        setSecret(db, TOKEN_KEY, input.token)
        // El token nunca se audita: solo si se cambió o se borró.
        writeAudit(db, { userId: s.userId, action: 'consulta_documentos.configurar', entity: 'settings', entityId: 'doclookup', after: { tokenSet: input.token !== null } })
      })()
    )
    return config()
  })
}
