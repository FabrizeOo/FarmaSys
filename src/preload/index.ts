import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_EVENT_PREFIX, IPC_INVOKE } from '@shared/ipc/constants'
import type { FarmaSysApi } from './api'

/**
 * Puente mínimo: el renderer solo puede invocar canales del contrato (validados en main)
 * y escuchar eventos con prefijo propio. No se expone ipcRenderer ni nada de Node.
 */
const api: FarmaSysApi = {
  invoke: (channel, input) => ipcRenderer.invoke(IPC_INVOKE, { channel, input }),
  on: (event, listener) => {
    const name = `${IPC_EVENT_PREFIX}${event}`
    const wrapped = (_e: IpcRendererEvent, payload: unknown) => listener(payload as never)
    ipcRenderer.on(name, wrapped)
    return () => {
      ipcRenderer.removeListener(name, wrapped)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
