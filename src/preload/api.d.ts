import type { Channel, EventName, InputOf, IpcEvents, OutputOf } from '../shared/ipc/contract'
import type { Result } from '../shared/errors'

export interface FarmaSysApi {
  invoke<C extends Channel>(channel: C, input: InputOf<C>): Promise<Result<OutputOf<C>>>
  on<E extends EventName>(event: E, listener: (payload: IpcEvents[E]) => void): () => void
}

declare global {
  interface Window {
    api: FarmaSysApi
  }
}
