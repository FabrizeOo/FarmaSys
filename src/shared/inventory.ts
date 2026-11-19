import { z } from 'zod'
import { expiryDateSchema, lotCodeSchema } from './catalog'
import type { ApprovalAction } from './auth'

/** Tipos de movimiento del kardex con su etiqueta para el usuario. */
export const MOVEMENT_TYPES = {
  inventario_inicial: 'Inventario inicial',
  compra: 'Compra',
  venta: 'Venta',
  anulacion_venta: 'Anulación de venta',
  devolucion_cliente: 'Devolución de cliente',
  devolucion_proveedor: 'Devolución a proveedor',
  ajuste_positivo: 'Ajuste (ingreso)',
  ajuste_negativo: 'Ajuste (salida)',
  baja_vencimiento: 'Baja por vencimiento',
  merma: 'Merma',
  toma_fisica: 'Toma de inventario',
  transferencia_salida: 'Transferencia (salida)',
  transferencia_entrada: 'Transferencia (ingreso)'
} as const
export type MovementType = keyof typeof MOVEMENT_TYPES

/** Movimientos que el usuario registra a mano desde Inventario (siempre con motivo y PIN). */
export const ADJUSTMENT_TYPES = ['ajuste_positivo', 'ajuste_negativo', 'merma', 'baja_vencimiento'] as const
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number]

export const reasonSchema = z.string().trim().min(5, 'Explique el motivo (mínimo 5 caracteres)').max(300)

export const adjustmentInputSchema = z
  .object({
    type: z.enum(ADJUSTMENT_TYPES),
    productId: z.string().min(1).max(64),
    /** Lote existente. */
    lotId: z.string().min(1).max(64).nullable(),
    /** Lote nuevo (solo en ajuste_positivo, cuando aparece mercadería de un lote no registrado). */
    newLot: z.object({ lotCode: lotCodeSchema, expiryDate: expiryDateSchema }).nullable(),
    qtyBase: z.number().int('Cantidad inválida').min(1, 'La cantidad debe ser mayor a 0').max(10_000_000),
    reason: reasonSchema,
    approvalId: z.string().min(1).max(64)
  })
  .refine((v) => (v.lotId === null) !== (v.newLot === null), { path: ['lotId'], message: 'Elija un lote' })
  .refine((v) => v.newLot === null || v.type === 'ajuste_positivo', {
    path: ['newLot'],
    message: 'Solo un ajuste de ingreso puede crear un lote nuevo'
  })
export type AdjustmentInput = z.infer<typeof adjustmentInputSchema>

/** Acción de aprobación que exige cada tipo de ajuste. */
export function adjustmentApprovalAction(type: AdjustmentType): ApprovalAction {
  return type === 'baja_vencimiento' ? 'inventario.baja' : 'inventario.ajustar'
}

/**
 * Contenido que el supervisor aprueba (se sella con hash). El renderer y el main lo calculan
 * con esta misma función: si algún dato cambia después de autorizar, la operación se rechaza.
 */
export function adjustmentApprovalPayload(input: Omit<AdjustmentInput, 'approvalId'>) {
  return {
    type: input.type,
    productId: input.productId,
    lotId: input.lotId,
    newLot: input.newLot ? { lotCode: input.newLot.lotCode.trim(), expiryDate: input.newLot.expiryDate } : null,
    qtyBase: input.qtyBase,
    reason: input.reason.trim()
  }
}

export const initialStockInputSchema = z.object({
  productId: z.string().min(1).max(64),
  lines: z
    .array(
      z.object({
        lotCode: lotCodeSchema,
        expiryDate: expiryDateSchema,
        qtyBase: z.number().int().min(1).max(10_000_000),
        /** Costo por unidad base en céntimos (puede tener decimales: se guarda con 4 decimales). */
        unitCostCents: z.number().min(0).max(100_000_000).nullable()
      })
    )
    .min(1)
    .max(50)
})
export type InitialStockInput = z.infer<typeof initialStockInputSchema>

/** Lote identificado por código + vencimiento (lote nuevo o encontrado en el estante). */
export const expiryOnlySchema = z.object({ lotCode: lotCodeSchema, expiryDate: expiryDateSchema })

// ---------- Toma de inventario físico ----------

export const countScopeSchema = z.object({
  categoryId: z.string().min(1).max(64).nullable().default(null),
  shelfLocation: z.string().trim().max(30).nullable().default(null),
  /** Incluir también lotes con saldo cero (para encontrar mercadería no registrada). */
  includeZero: z.boolean().default(false)
})
export type CountScope = z.infer<typeof countScopeSchema>

export interface CountItemForApproval {
  itemId: string
  countedBase: number
  /** Saldo del sistema cuando se ingresó lo contado (la diferencia se calcula contra este valor). */
  expectedBase: number
}

/** Contenido aprobado al confirmar una toma: id + lo contado por ítem (ordenado). */
export function countApprovalPayload(countId: string, items: readonly CountItemForApproval[]) {
  return {
    countId,
    items: [...items].sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0)).map((i) => [i.itemId, i.countedBase, i.expectedBase])
  }
}

// ---------- Tipos de salida ----------

export interface LotStock {
  lotId: string
  lotCode: string
  expiryDate: string
  qtyBase: number
  expired: boolean
  /** Días hasta el vencimiento (negativo si ya venció). */
  daysToExpiry: number
}

export interface KardexRow {
  id: string
  occurredAt: string
  type: MovementType
  typeLabel: string
  lotCode: string
  expiryDate: string
  qtyIn: number
  qtyOut: number
  balance: number
  reason: string | null
  userName: string | null
  ref: string | null
  /** Solo con permiso costos.ver; micro-céntimos por unidad base. */
  unitCostMicro?: number | null
  /** Saldo valorizado en céntimos tras el movimiento (costo promedio). */
  valueCents?: number | null
  avgCostMicro?: number | null
}

export interface KardexPage {
  productId: string
  productName: string
  baseUnitName: string
  lotId: string | null
  from: string | null
  to: string | null
  /** Todos los lotes con movimientos del producto (incluye agotados), para filtrar. */
  lots: { lotId: string; lotCode: string; expiryDate: string }[]
  /** Saldo antes de la primera fila mostrada. */
  openingBalance: number
  openingValueCents?: number | null
  rows: KardexRow[]
  withCosts: boolean
}

export const kardexQuerySchema = z.object({
  productId: z.string().min(1).max(64),
  lotId: z.string().min(1).max(64).nullable().default(null),
  from: z.iso.date().nullable().default(null),
  to: z.iso.date().nullable().default(null)
})
export type KardexQuery = z.infer<typeof kardexQuerySchema>

export interface AlertItem {
  productId: string
  productName: string
  baseUnitName: string
  lotId: string | null
  lotCode: string | null
  expiryDate: string | null
  qtyBase: number
  minStockBase?: number
  daysToExpiry?: number
}

export interface InventoryAlerts {
  days: number[]
  lowStock: AlertItem[]
  expiring: AlertItem[]
  expired: AlertItem[]
}

export interface AlertCounts {
  lowStock: number
  expiring: number
  expired: number
}

export interface CountSummary {
  id: string
  status: 'en_curso' | 'confirmada' | 'cancelada'
  scopeLabel: string
  startedAt: string
  startedBy: string
  confirmedAt: string | null
  items: number
  counted: number
  differences: number
}

export interface CountItem {
  id: string
  productId: string
  productName: string
  baseUnitName: string
  shelfLocation: string | null
  lotId: string
  lotCode: string
  expiryDate: string
  expectedBase: number
  countedBase: number | null
  differenceBase: number | null
  /** El lote tuvo movimientos después de generar la lista (conviene recontar). */
  movedSince: boolean
}

export interface CountDetail extends CountSummary {
  lines: CountItem[]
}

export interface AdjustmentResult {
  movementId: string
  lotId: string
  lotBalance: number
}
