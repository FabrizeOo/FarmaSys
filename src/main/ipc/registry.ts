import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  IPC_EVENT_PREFIX,
  IPC_INVOKE,
  ipcContract,
  type Channel,
  type EventName,
  type IpcEvents,
  type OutputOf,
  type ParsedInputOf
} from '@shared/ipc/contract'
import { AppError, GENERIC_ERROR_MESSAGE, type Result } from '@shared/errors'
import { MoneyError } from '@shared/money'
import { getSession, type Session } from '../session'
import { log } from '../logger'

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

function checkAccess(channel: Channel, session: Session | null): void {
  const access = ipcContract[channel].access
  if (access === 'public') return
  if (!session) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
  if (access === 'session') return
  if (!session.permissions.has(access)) {
    throw new AppError('SIN_PERMISO', 'Su usuario no tiene permiso para esta acción.')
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

    const session = sessionOverride === undefined ? getSession() : sessionOverride
    checkAccess(typed, session)

    const parsed = ipcContract[typed].input.safeParse(envelope.data.input)
    if (!parsed.success) {
      throw new AppError('VALIDACION', 'Revise los datos ingresados.', zodToFields(parsed.error))
    }
    const data = await handler(parsed.data as never, { session, sender })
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
