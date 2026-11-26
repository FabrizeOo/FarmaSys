import { AppError } from '@shared/errors'
import type { SessionEndReason } from '@shared/ipc/contract'
import { getDb, type Db } from '../../db/client'
import { broadcast, handle, setConfigRenewedHook, setSessionGuard } from '../../ipc/registry'
import { log } from '../../logger'
import { runOp } from '../../sync/capture'
import { writeAudit } from '../../services/audit'
import { getSession, patchSession, setSession, type Session } from '../../session'
import { cloudBeforeLogin, cloudOnLogout, cloudOwnPasswordChanged, cloudRetryLogin, setSecurityChangedHook } from '../cloud/handlers'
import { pendingReviews, listApprovers, requestApproval, reviewApproval } from './approvals'
import {
  changeOwnPassword,
  changeOwnPin,
  isSessionExpired,
  login,
  refreshSession,
  toPublicSession,
  unlockConfigMode
} from './service'

function requireSession(session: Session | null): Session {
  if (!session) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
  return session
}

/** Cierra la sesión activa, la audita y avisa a la interfaz. */
export function endSession(db: Db, reason: SessionEndReason): void {
  const session = getSession()
  if (!session) return
  setSession(null)
  cloudOnLogout()
  try {
    // La cuenta pudo dejar de existir (borrado de datos de prueba): sin ella, se audita sin usuario.
    const exists = db.$client.prepare('SELECT 1 FROM profiles WHERE id = ?').get(session.userId) !== undefined
    writeAudit(db, {
      userId: exists ? session.userId : null,
      action: `auth.logout_${reason}`,
      entity: 'profiles',
      entityId: session.userId
    })
  } catch (err) {
    log.error('No se pudo auditar el cierre de sesión', err)
  }
  broadcast('session.changed', { session: null, reason })
}

/** Publica la sesión actual (tras login, cambios de rol o del modo configuración). */
function publish(db: Db): void {
  const s = getSession()
  broadcast('session.changed', { session: s ? toPublicSession(s, db) : null })
}

/** Vuelve a leer rol/permisos del usuario conectado; si lo desactivaron, cierra su sesión. */
export function reloadCurrentSession(db: Db): void {
  const s = getSession()
  if (!s) return
  const fresh = refreshSession(db, s)
  if (!fresh) return endSession(db, 'desactivado')
  setSession(fresh)
  publish(db)
}

/** Si la reautenticación bloqueó al usuario, también se cierra su sesión. */
async function endIfLocked(db: Db, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
  } catch (err) {
    if (err instanceof AppError && err.code === 'BLOQUEADO') endSession(db, 'bloqueado')
    throw err
  }
}

let inactivityTimer: NodeJS.Timeout | null = null

export function registerAuthHandlers(): void {
  setSessionGuard((session) => {
    const db = getDb()
    if (isSessionExpired(db, session)) {
      endSession(db, 'inactividad')
      return null
    }
    return session
  })

  // La interfaz debe conocer el nuevo vencimiento del modo configuración (no bloquear formularios abiertos).
  setConfigRenewedHook(() => publish(getDb()))
  // Con nube: si desde otra PC desactivan al usuario o le cambian el rol, la sesión abierta se actualiza o se cierra.
  setSecurityChangedHook(() => reloadCurrentSession(getDb()))

  // Revisión periódica para cerrar la sesión aunque nadie toque la app.
  inactivityTimer ??= setInterval(() => {
    const s = getSession()
    if (s && isSessionExpired(getDb(), s)) {
      // Escribe auditoría fuera de una llamada IPC: operación de sistema explícita (sincronización).
      void runOp(getDb(), { opType: 'sistema.sesion', authorId: s.userId, terminalId: s.terminalId }, () => endSession(getDb(), 'inactividad'))
    }
  }, 30_000)
  inactivityTimer.unref()

  handle('auth.session', () => {
    const s = getSession()
    if (!s) return null
    const db = getDb()
    if (isSessionExpired(db, s)) {
      endSession(db, 'inactividad')
      return null
    }
    return toPublicSession(s, db)
  })

  handle('auth.login', async ({ username, password }) => {
    const db = getDb()
    const previous = getSession()
    if (previous) endSession(db, 'logout')
    // Con nube: valida en línea si hace falta (PC nueva, plazo sin internet vencido) y guarda el ingreso local.
    const afterLogin = await cloudBeforeLogin(db, username, password)
    let session: Session
    try {
      try {
        session = await login(db, username, password)
      } catch (err) {
        // Con nube: quizás cambió su contraseña en otra PC. Si la nube la acepta, se guarda y se reintenta.
        if (!(err instanceof AppError && err.code === 'CREDENCIALES') || !(await cloudRetryLogin(db, username, password))) throw err
        session = await login(db, username, password)
      }
    } catch (err) {
      afterLogin(null)
      throw err
    }
    setSession(session)
    afterLogin(session.userId)
    publish(db)
    return toPublicSession(session, db)
  })

  handle('auth.logout', () => endSession(getDb(), 'logout'))

  handle('auth.activity', (_input, ctx) => {
    const s = requireSession(ctx.session)
    patchSession(s.userId, { lastActivityAt: Date.now() })
  })

  handle('auth.changePassword', async ({ current, next }, ctx) => {
    const db = getDb()
    const s = requireSession(ctx.session)
    await endIfLocked(db, () => changeOwnPassword(db, s, current, next))
    const me = db.$client.prepare('SELECT username FROM profiles WHERE id = ?').get(s.userId) as { username: string } | undefined
    if (me) cloudOwnPasswordChanged(s.userId, me.username, current, next)
    patchSession(s.userId, { mustChangePassword: false })
    publish(db)
    return toPublicSession(requireSession(getSession()), db)
  })

  handle('auth.changePin', async ({ password, pin }, ctx) => {
    const db = getDb()
    const s = requireSession(ctx.session)
    await endIfLocked(db, () => changeOwnPin(db, s, password, pin))
  })

  handle('config.unlock', async ({ pin }, ctx) => {
    const db = getDb()
    const s = requireSession(ctx.session)
    const until = await unlockConfigMode(db, s, pin)
    patchSession(s.userId, { configModeUntil: until })
    publish(db)
    return toPublicSession(requireSession(getSession()), db)
  })

  handle('config.lock', (_input, ctx) => {
    const db = getDb()
    const s = requireSession(ctx.session)
    patchSession(s.userId, { configModeUntil: null })
    publish(db)
    return toPublicSession(requireSession(getSession()), db)
  })

  handle('approvals.approvers', ({ action }) => listApprovers(getDb(), action))
  handle('approvals.request', (input, ctx) =>
    requestApproval(getDb(), requireSession(ctx.session), {
      action: input.action,
      payload: input.payload,
      approverId: input.approverId,
      pin: input.pin
    })
  )
  handle('approvals.pending', (_input, ctx) => {
    const s = requireSession(ctx.session)
    return pendingReviews(getDb(), s.branchId, s.userId)
  })
  handle('approvals.review', ({ id, decision, notes }, ctx) => reviewApproval(getDb(), requireSession(ctx.session), id, decision, notes))
}
