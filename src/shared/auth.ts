import { z } from 'zod'
import type { Permission } from './permissions'

/** Intentos fallidos permitidos antes de bloquear (CLAUDE.md §4). */
export const MAX_FAILED_ATTEMPTS = 5
export const DEFAULT_LOCKOUT_MINUTES = 15
export const DEFAULT_INACTIVITY_MINUTES = 15
/** Duración del modo configuración desbloqueado; se renueva con cada acción de configuración. */
export const CONFIG_MODE_MINUTES = 10
/** Una aprobación con PIN se debe usar pronto y una sola vez. */
export const APPROVAL_TTL_MINUTES = 10

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Mínimo 3 caracteres')
  .max(40, 'Máximo 40 caracteres')
  .regex(/^[a-z0-9._-]+$/, 'Solo letras, números, punto, guion o guion bajo (sin espacios ni tildes)')

export const passwordSchema = z
  .string()
  .min(8, 'Mínimo 8 caracteres')
  .max(128, 'Máximo 128 caracteres')
  .refine((v) => /[a-zA-Z]/.test(v) && /\d/.test(v), 'Debe tener al menos una letra y un número')

/** PIN de supervisor: 4 a 6 dígitos, no trivial. */
export const pinSchema = z
  .string()
  .regex(/^\d{4,6}$/, 'El PIN debe tener de 4 a 6 dígitos')
  .refine((v) => !/^(\d)\1+$/.test(v), 'El PIN no puede repetir el mismo dígito')
  .refine((v) => !'0123456789'.includes(v) && !'9876543210'.includes(v), 'El PIN no puede ser una secuencia')

export const fullNameSchema = z.string().trim().min(3, 'Ingrese nombre y apellido').max(120)

/**
 * Acciones que requieren aprobación con PIN y el permiso que debe tener quien aprueba.
 * Las fases siguientes consumen la aprobación verificando que el contenido no cambió.
 */
export const APPROVAL_ACTIONS = {
  'venta.anular': { permission: 'ventas.anular', label: 'Anular venta' },
  'venta.descuento': { permission: 'ventas.descuento_extra', label: 'Descuento mayor al límite' },
  // Solo un Químico Farmacéutico colegiado (con CQFP registrado) puede aprobar controlados (CLAUDE.md §5.5).
  'venta.controlado': { permission: 'ventas.controlados_aprobar', label: 'Venta de producto controlado', requiresCqfp: true },
  'inventario.ajustar': { permission: 'inventario.ajustar', label: 'Ajuste de stock' },
  'inventario.baja': { permission: 'inventario.ajustar', label: 'Baja de productos' },
  'inventario.toma_fisica': { permission: 'inventario.toma_fisica', label: 'Confirmar toma de inventario' },
  'caja.reabrir': { permission: 'caja.reabrir', label: 'Reabrir caja' },
  'compra.anular': { permission: 'inventario.ajustar', label: 'Anular compra' }
} as const satisfies Record<string, { permission: Permission; label: string; requiresCqfp?: boolean }>

/** true si la acción solo la puede aprobar un Químico Farmacéutico con CQFP. */
export function approvalRequiresCqfp(action: ApprovalAction): boolean {
  return 'requiresCqfp' in APPROVAL_ACTIONS[action] && APPROVAL_ACTIONS[action].requiresCqfp === true
}

export type ApprovalAction = keyof typeof APPROVAL_ACTIONS
export const approvalActionSchema = z.enum(Object.keys(APPROVAL_ACTIONS) as [ApprovalAction, ...ApprovalAction[]])

/** Serialización canónica (claves ordenadas) para que el hash del contenido aprobado sea estable. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Número no finito')
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') throw new TypeError('Solo se admiten datos JSON simples')
    if (value === undefined) return 'null'
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    // Recorrer por índice: map() salta los huecos de arrays dispersos y [ , ] colisionaría con [].
    const parts: string[] = []
    for (let i = 0; i < value.length; i++) parts.push(canonicalJson(value[i]))
    return `[${parts.join(',')}]`
  }
  // Solo objetos JSON planos: Date, Map, etc. se serializarían como {} y dos contenidos distintos tendrían el mismo hash.
  const proto = Object.getPrototypeOf(value) as unknown
  if (proto !== Object.prototype && proto !== null) throw new TypeError('Solo se admiten datos JSON simples')
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}
