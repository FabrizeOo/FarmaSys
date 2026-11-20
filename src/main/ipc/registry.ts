import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  IPC_EVENT_PREFIX,
  IPC_INVOKE,
  ipcContract,
  type Channel,
  type Access,
  type EventName,
  type IpcEvents,
  type OutputOf,
  type ParsedInputOf
} from '@shared/ipc/contract'
import { AppError, GENERIC_ERROR_MESSAGE, type Result } from '@shared/errors'
import { MoneyError } from '@shared/money'
import { CONFIG_MODE_MINUTES } from '@shared/auth'
import { getSession, patchSession, type Session } from '../session'
import { log } from '../logger'
import { tryGetDb } from '../db/client'
import { runOp } from '../sync/capture'

export interface HandlerContext {
  session: Session | null
  sender: WebContents
}

type Handler<C extends Channel> = (
  input: ParsedInputOf<C>,
  ctx: HandlerContext
) => OutputOf<C> | Promise<OutputOf<C>>

const handlers = new Map<Channel, Handler<Channel>>()

export function handle<C extends Channel>(channel: C, fn: Handler<C>): void {
  if (handlers.has(channel)) throw new Error(`Canal IPC duplicado: ${channel}`)
  handlers.set(channel, fn as unknown as Handler<Channel>)
}

const envelopeSchema = z.object({ channel: z.string().max(100), input: z.unknown() })

function zodToFields(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_'
    if (!fields[key]) fields[key] = issue.message
  }
  return fields
}

/**
 * Revisa la sesión antes de cada llamada (p. ej. la cierra por inactividad).
 * La registra el dominio de autenticación; devuelve la sesión vigente o null.
 */
type SessionGuard = (session: Session) => Session | null
let sessionGuard: SessionGuard = (s) => s
export function setSessionGuard(fn: SessionGuard): void {
  sessionGuard = fn
}

/** Se llama cuando una acción de configuración renueva el plazo (para avisar a la interfaz). */
let onConfigRenewed: () => void = () => undefined
export function setConfigRenewedHook(fn: () => void): void {
  onConfigRenewed = fn
}

/** Con contraseña temporal solo se permite cambiarla o salir (CLAUDE.md §4). */
const ALLOWED_WITH_TEMP_PASSWORD = new Set<string>(['auth.changePassword', 'auth.logout', 'auth.activity', 'auth.session'])

function checkAccess(channel: Channel, session: Session | null, now: number): void {
  const spec = ipcContract[channel] as { access: Access; configMode?: boolean }
  const access = spec.access
  if (access === 'public') return
  if (!session) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
  if (session.mustChangePassword && !ALLOWED_WITH_TEMP_PASSWORD.has(channel)) {
    throw new AppError('SIN_PERMISO', 'Primero debe cambiar su contraseña temporal.')
  }
  if (access === 'session') return
  if (!session.permissions.has(access)) {
    throw new AppError('SIN_PERMISO', 'Su usuario no tiene permiso para esta acción.')
  }
  if (spec.configMode) {
    if (!session.configModeUntil || session.configModeUntil <= now) {
      throw new AppError('MODO_CONFIGURACION', 'Ingrese su PIN para entrar al modo configuración.')
    }
    // Ventana deslizante: cada acción de configuración renueva el tiempo.
    patchSession(session.userId, { configModeUntil: now + CONFIG_MODE_MINUTES * 60_000 })
    onConfigRenewed()
  }
}

export async function dispatch(
  raw: unknown,
  sender: WebContents,
  sessionOverride?: Session | null
): Promise<Result<unknown>> {
  try {
    const envelope = envelopeSchema.safeParse(raw)
    if (!envelope.success) throw new AppError('VALIDACION', 'Solicitud inválida.')
    const channel = envelope.data.channel
    if (!Object.hasOwn(ipcContract, channel)) {
      throw new AppError('CANAL_DESCONOCIDO', 'Acción no reconocida.')
    }
    const typed = channel as Channel
    const handler = handlers.get(typed)
    if (!handler) throw new AppError('CANAL_DESCONOCIDO', 'Acción no disponible todavía.')

    const raw0 = sessionOverride === undefined ? getSession() : sessionOverride
    const session = raw0 ? sessionGuard(raw0) : null
    checkAccess(typed, session, Date.now())

    const parsed = ipcContract[typed].input.safeParse(envelope.data.input)
    if (!parsed.success) {
      throw new AppError('VALIDACION', 'Revise los datos ingresados.', zodToFields(parsed.error))
    }
    // Cada llamada es una operación de negocio: lo que escriba se publica en el outbox (si la nube está conectada).
    const db = tryGetDb()
    const run = () => handler(parsed.data as never, { session, sender })
    const data = db
      ? await runOp(
          db,
          { opType: typed, authorId: session?.userId ?? null, terminalId: session?.terminalId ?? null },
          run,
          // El autor queda fijo durante toda la llamada; solo el ingreso lo conoce al final (la sesión nace dentro).
          typed === 'auth.login' ? () => getSession()?.userId ?? null : undefined
        )
      : await run()
    return { ok: true, data }
  } catch (err) {
    if (err instanceof AppError) return { ok: false, error: err.toPayload() }
    if (err instanceof MoneyError) {
      return { ok: false, error: { code: 'VALIDACION', message: `Monto inválido: ${err.message}` } }
    }
    const ref = randomUUID().slice(0, 8).toUpperCase()
    log.error(`[IPC ${ref}]`, err)
    return { ok: false, error: { code: 'INTERNO', message: GENERIC_ERROR_MESSAGE, ref } }
  }
}

export function registerIpc(isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle(IPC_INVOKE, async (event, raw: unknown) => {
    if (!isTrustedSender(event)) {
      log.warn('IPC rechazado: remitente no confiable', event.senderFrame?.url)
      return { ok: false, error: { code: 'SIN_PERMISO', message: 'Origen no autorizado.' } }
    }
    return dispatch(raw, event.sender)
  })
}

export function emit<E extends EventName>(target: WebContents | null | undefined, event: E, payload: IpcEvents[E]): void {
  if (target && !target.isDestroyed()) target.send(`${IPC_EVENT_PREFIX}${event}`, payload)
}

/** Envía un evento a todas las ventanas de la app. */
export function broadcast<E extends EventName>(event: E, payload: IpcEvents[E]): void {
  for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, event, payload)
}
