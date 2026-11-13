import { AppError } from '@shared/errors'
import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import type { Session } from '../../session'
import { reloadCurrentSession } from '../auth/handlers'
import {
  createUser,
  listRoles,
  listUsers,
  resetUserPassword,
  setUserPin,
  unlockUser,
  updateRole,
  updateUser
} from './service'

function requireSession(session: Session | null): Session {
  if (!session) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
  return session
}

export function registerUserHandlers(): void {
  handle('users.list', () => listUsers(getDb()))
  handle('users.create', async (input, ctx) => {
    const db = getDb()
    await createUser(db, requireSession(ctx.session), input)
    return listUsers(db)
  })
  handle('users.update', (input, ctx) => {
    const db = getDb()
    updateUser(db, requireSession(ctx.session), input)
    reloadCurrentSession(db)
    return listUsers(db)
  })
  handle('users.resetPassword', async ({ id, password }, ctx) => {
    const db = getDb()
    await resetUserPassword(db, requireSession(ctx.session), id, password)
    return listUsers(db)
  })
  handle('users.setPin', async ({ id, pin }, ctx) => {
    const db = getDb()
    await setUserPin(db, requireSession(ctx.session), id, pin)
    return listUsers(db)
  })
  handle('users.unlock', ({ id }, ctx) => {
    const db = getDb()
    unlockUser(db, requireSession(ctx.session), id)
    return listUsers(db)
  })
  handle('roles.list', () => listRoles(getDb()))
  handle('roles.update', (input, ctx) => {
    const db = getDb()
    updateRole(db, requireSession(ctx.session), input)
    reloadCurrentSession(db)
    return listRoles(db)
  })
}
