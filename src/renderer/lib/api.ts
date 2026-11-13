import type { Channel, EventName, InputOf, IpcEvents, OutputOf } from '@shared/ipc/contract'
import type { AppErrorPayload } from '@shared/errors'

/** Error que llega desde el proceso main, con un mensaje ya apto para el usuario. */
export class ApiError extends Error {
  readonly code: AppErrorPayload['code']
  readonly fields?: Record<string, string>
  readonly ref?: string

  constructor(payload: AppErrorPayload) {
    super(payload.ref ? `${payload.message} (código ${payload.ref})` : payload.message)
    this.name = 'ApiError'
    this.code = payload.code
    if (payload.fields) this.fields = payload.fields
    if (payload.ref) this.ref = payload.ref
  }
}

type NoInput<C extends Channel> = undefined extends InputOf<C> ? [input?: InputOf<C>] : [input: InputOf<C>]

/** Llama a un canal del contrato. Devuelve los datos o lanza ApiError. */
export async function call<C extends Channel>(channel: C, ...args: NoInput<C>): Promise<OutputOf<C>> {
  const result = await window.api.invoke(channel, args[0] as InputOf<C>)
  if (!result.ok) throw new ApiError(result.error)
  return result.data
}

export function subscribe<E extends EventName>(event: E, listener: (payload: IpcEvents[E]) => void): () => void {
  return window.api.on(event, listener)
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message
  return 'Ocurrió un problema inesperado. Intente nuevamente.'
}
