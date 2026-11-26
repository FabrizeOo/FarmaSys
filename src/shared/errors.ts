/** Códigos de error que viajan por IPC. El mensaje siempre es comprensible para el usuario. */
export type ErrorCode =
  | 'VALIDACION'
  | 'NO_AUTENTICADO'
  | 'SIN_PERMISO'
  | 'NO_ENCONTRADO'
  | 'CONFLICTO'
  | 'REGLA_NEGOCIO'
  | 'CANAL_DESCONOCIDO'
  | 'INTERNO'
  | 'CREDENCIALES'
  | 'BLOQUEADO'
  | 'DESACTIVADO'
  | 'VENCIDO'
  | 'SIN_CONFIGURAR'
  | 'SIN_PIN'
  | 'PIN_INCORRECTO'
  | 'MODO_CONFIGURACION'
  | 'SIN_CONEXION'

export interface AppErrorPayload {
  code: ErrorCode
  message: string
  /** Detalle por campo para formularios (opcional). */
  fields?: Record<string, string>
  /** Referencia para buscar en el log cuando el error es interno. */
  ref?: string
}

export class AppError extends Error {
  readonly code: ErrorCode
  readonly fields?: Record<string, string>

  constructor(code: ErrorCode, message: string, fields?: Record<string, string>) {
    super(message)
    this.name = 'AppError'
    this.code = code
    if (fields) this.fields = fields
  }

  toPayload(): AppErrorPayload {
    return { code: this.code, message: this.message, ...(this.fields ? { fields: this.fields } : {}) }
  }
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppErrorPayload }

export const GENERIC_ERROR_MESSAGE =
  'Ocurrió un problema inesperado. Intente nuevamente; si se repite, comuníquese con soporte e indique el código mostrado.'
