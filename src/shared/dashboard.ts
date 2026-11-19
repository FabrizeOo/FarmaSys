import { z } from 'zod'
import { isValidIsoDate } from './dates'
import type { SalePaymentMethod } from './sales'

const isoDate = z.string().refine(isValidIsoDate, 'Fecha inválida')

/** Rango máximo consultable (un año + 1 día bisiesto). */
export const DASHBOARD_MAX_DAYS = 366
/** Días sin ventas para considerar un producto "sin movimiento". */
export const NO_MOVEMENT_DAYS = 90

export const dashboardQuerySchema = z
  .object({
    /** Inicio y fin del rango (fechas de Lima, inclusive). El día de las tarjetas es `to`. */
    from: isoDate,
    to: isoDate,
    /** null = la sucursal del usuario. */
    branchId: z.string().min(1).max(64).nullable()
  })
  .refine((q) => q.from <= q.to, { message: 'La fecha inicial debe ser anterior a la final', path: ['from'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < DASHBOARD_MAX_DAYS, {
    message: `El rango no puede pasar de ${DASHBOARD_MAX_DAYS} días`,
    path: ['from']
  })
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>

/** Ventas válidas de un día o rango: sin notas de crédito ni ventas anuladas. */
export interface SalesFigures {
  salesCents: number
  count: number
  avgTicketCents: number
  /** Utilidad bruta (venta sin IGV − costo). null si el usuario no puede ver costos. */
  profitCents: number | null
}

export interface DayCard extends SalesFigures {
  date: string
}

export interface DailyPoint {
  date: string
  salesCents: number
  count: number
  profitCents: number | null
}

export interface HourPoint {
  /** Hora de Lima, 0–23. */
  hour: number
  salesCents: number
  count: number
}

export interface NamedAmount {
  label: string
  salesCents: number
  count: number
}

export interface TopProduct {
  productId: string
  name: string
  baseUnitName: string
  qtyBase: number
  salesCents: number
  profitCents: number | null
}

export interface IdleProduct {
  productId: string
  name: string
  baseUnitName: string
  qtyBase: number
  /** Última venta (fecha de Lima) o null si nunca se vendió. */
  lastSaleDate: string | null
  /** Valor a costo del stock. null si el usuario no puede ver costos o no tiene costo. */
  costCents: number | null
}

export interface InventoryValue {
  /** Stock vigente (sin vencidos) valorizado a costo promedio sin IGV. null si no puede ver costos. */
  costCents: number | null
  /** Stock vigente valorizado a precio de venta (con IGV). */
  priceCents: number
  /** Stock vencido a costo (pérdida potencial). null si no puede ver costos. */
  expiredCostCents: number | null
  /** Productos con stock pero sin costo registrado (su valor a costo no se cuenta). */
  productsWithoutCost: number
}

export interface DashboardAlerts {
  lowStock: number
  expiring: number
  expired: number
  /** Comprobantes electrónicos pendientes de envío o con respuesta incierta. */
  einvoicePending: number
  einvoiceRejected: number
  /** Aprobaciones con PIN hechas sin internet pendientes de revisión. null si el usuario no supervisa. */
  reviewQueue: number | null
}

export interface DashboardData {
  branchId: string
  branchName: string
  from: string
  to: string
  canSeeCosts: boolean
  today: DayCard
  yesterday: DayCard
  lastWeek: DayCard
  range: SalesFigures
  /** Líneas vendidas sin costo registrado: su utilidad no se cuenta. */
  linesWithoutCost: number
  daily: DailyPoint[]
  hourly: HourPoint[]
  byMethod: { method: SalePaymentMethod; salesCents: number; count: number }[]
  byCategory: NamedAmount[]
  byUser: NamedAmount[]
  topByQty: TopProduct[]
  /** null si el usuario no puede ver costos. */
  topByProfit: TopProduct[] | null
  idle: IdleProduct[]
  idleTotal: number
  inventory: InventoryValue
  alerts: DashboardAlerts
}

export interface DashboardBranch {
  id: string
  name: string
}
