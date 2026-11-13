import { z } from 'zod'
import type { Permission } from '../permissions'

/**
 * Contrato IPC único entre renderer y main. Cada canal declara:
 *  - el esquema Zod de su entrada (se valida en main, nunca se confía en el renderer),
 *  - el permiso requerido ('public' = sin sesión; 'session' = cualquier usuario logueado),
 *  - el tipo de salida (solo a nivel de tipos).
 */
export type Access = 'public' | 'session' | Permission

export interface ChannelSpec<I extends z.ZodType, O> {
  readonly input: I
  readonly access: Access
  /** Solo para inferencia de tipos; nunca tiene valor. */
  readonly __output?: O
}

function channel<O>() {
  return <I extends z.ZodType>(input: I, access: Access): ChannelSpec<I, O> => ({ input, access })
}

// ---------- Tipos de dominio expuestos ----------

export const themeSchema = z.enum(['light', 'dark', 'system'])
export const textSizeSchema = z.enum(['normal', 'grande'])

/** Preferencias de esta PC (no viajan a la nube). */
export const prefsSchema = z.object({
  theme: themeSchema,
  /** Modo liviano para PCs antiguas: sin animaciones, sombras ni gráficos en vivo. */
  lightMode: z.boolean(),
  /** Desactiva la aceleración por GPU (requiere reiniciar). Útil en equipos con drivers viejos. */
  disableGpu: z.boolean(),
  textSize: textSizeSchema
})
export type Prefs = z.infer<typeof prefsSchema>
export const prefsPatchSchema = prefsSchema.partial().strict()

export interface SystemInfo {
  appVersion: string
  electronVersion: string
  platform: string
  arch: string
  osRelease: string
  totalMemoryMb: number
  cpuCount: number
  dataDir: string
  isPackaged: boolean
  /** true si la PC luce de bajos recursos (sugiere activar modo liviano). */
  lowSpecHint: boolean
}

export interface HealthReport {
  database: { ok: boolean; journalMode: string; schemaVersion: string; sizeKb: number }
  worker: { ok: boolean; roundTripMs: number }
}

export type SyncState = 'solo_local' | 'sincronizado' | 'pendiente' | 'sin_conexion' | 'sincronizando'
export interface SyncStatus {
  state: SyncState
  pending: number
  lastSyncAt: string | null
}

export interface DemoStatus {
  hasDemoData: boolean
  products: number
  sales: number
}

// ---------- Canales ----------

export const ipcContract = {
  'system.info': channel<SystemInfo>()(z.undefined(), 'public'),
  'system.health': channel<HealthReport>()(z.undefined(), 'public'),
  'prefs.get': channel<Prefs>()(z.undefined(), 'public'),
  'prefs.update': channel<Prefs>()(prefsPatchSchema, 'public'),
  'sync.status': channel<SyncStatus>()(z.undefined(), 'public'),
  'app.relaunch': channel<void>()(z.undefined(), 'public'),
  'demo.status': channel<DemoStatus>()(z.undefined(), 'public'),
  'demo.seed': channel<DemoStatus>()(z.undefined(), 'config.editar'),
  /** Exige escribir la frase de confirmación: es irreversible. */
  'demo.wipe': channel<DemoStatus>()(z.object({ confirmation: z.literal('BORRAR DATOS DE PRUEBA') }), 'config.editar')
} as const

export type IpcContract = typeof ipcContract
export type Channel = keyof IpcContract
export type InputOf<C extends Channel> = z.input<IpcContract[C]['input']>
export type ParsedInputOf<C extends Channel> = z.output<IpcContract[C]['input']>
export type OutputOf<C extends Channel> = IpcContract[C] extends ChannelSpec<z.ZodType, infer O> ? O : never

// ---------- Eventos main → renderer ----------

export interface IpcEvents {
  'sync.status': SyncStatus
  'prefs.changed': Prefs
}
export type EventName = keyof IpcEvents

export { IPC_INVOKE, IPC_EVENT_PREFIX } from "./constants"
