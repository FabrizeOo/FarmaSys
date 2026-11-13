import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { writeAudit } from '../../services/audit'
import { setSetting } from '../../services/settings'
import { inactivityMinutes, lockoutMinutes } from '../auth/service'
import { listAudit } from './service'

export function registerAuditHandlers(): void {
  handle('audit.list', (q) => listAudit(getDb(), q))

  handle('security.get', () => {
    const db = getDb()
    return { inactivityMinutes: inactivityMinutes(db), lockoutMinutes: lockoutMinutes(db) }
  })

  handle('security.update', (input, ctx) => {
    const db = getDb()
    const before = { inactivityMinutes: inactivityMinutes(db), lockoutMinutes: lockoutMinutes(db) }
    db.$client.transaction(() => {
      setSetting(db, 'auth.inactivity_minutes', input.inactivityMinutes)
      setSetting(db, 'auth.lockout_minutes', input.lockoutMinutes)
      writeAudit(db, { userId: ctx.session?.userId ?? null, action: 'config.seguridad', entity: 'settings', before, after: input })
    })()
    return input
  })
}
