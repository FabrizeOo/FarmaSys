import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { addDays } from '@shared/dates'
import type { Permission } from '@shared/permissions'
import type { ReportCell, ReportColumn, ReportQuery, ReportSummaryItem, ReportTable, RowFlag } from '@shared/reports'
import { SALE_DOC_TYPES, type SaleDocType } from '@shared/sales'

/**
 * Quién pide el reporte. Es un objeto plano (serializable) para poder construir el reporte
 * en el worker, fuera del hilo principal.
 */
export interface ReportViewer {
  userId: string
  displayName: string
  role: string
  branchId: string
  permissions: readonly Permission[]
}

export function viewerOf(s: Session): ReportViewer {
  return { userId: s.userId, displayName: s.displayName, role: s.role, branchId: s.branchId, permissions: [...s.permissions] }
}

export const viewerHas = (v: ReportViewer, p: Permission): boolean => v.permissions.includes(p)

/** Céntimos × 10 000 = micro-céntimos (unidad de los costos). */
export const MICRO = 10_000

/** Datos que comparte la construcción de cualquier reporte. */
export interface ReportContext {
  db: Db
  viewer: ReportViewer
  q: ReportQuery
  branch: { id: string; name: string }
  withCosts: boolean
  /** Hoy en Lima (para "vencido" y antigüedad). */
  today: string
}

/** Solo el administrador/dueño consulta sucursales distintas a la suya (misma regla que el panel). */
export function resolveBranch(db: Db, viewer: ReportViewer, branchId: string | null): { id: string; name: string } {
  const id = branchId ?? viewer.branchId
  if (id !== viewer.branchId && viewer.role !== 'admin') {
    throw new AppError('SIN_PERMISO', 'Solo el administrador puede ver reportes de otras sucursales.')
  }
  const row = db.$client.prepare('SELECT id, name FROM branches WHERE id = ? AND deleted_at IS NULL').get(id) as
    | { id: string; name: string }
    | undefined
  if (!row) throw new AppError('NO_ENCONTRADO', 'La sucursal no existe.')
  return row
}

/** Micro-céntimos → céntimos, half away from zero (misma regla que money.ts). Acepta BigInt. */
export function microToCents(micro: number | bigint): number {
  const v = BigInt(micro)
  const neg = v < 0n
  const abs = neg ? -v : v
  const q = abs / BigInt(MICRO)
  const r = abs % BigInt(MICRO)
  const rounded = r * 2n >= BigInt(MICRO) ? q + 1n : q
  return Number(neg ? -rounded : rounded)
}

/** Utilidad = venta sin IGV − costo, restada en micro-céntimos y redondeada UNA sola vez (misma regla que el panel). */
export function profitCents(baseCents: number, costMicro: number): number {
  return microToCents(BigInt(baseCents) * BigInt(MICRO) - BigInt(costMicro))
}

/** Medianoche de Lima del día `date` expresada en ISO UTC (Lima = UTC−5, sin horario de verano). */
export function limaDayStartUtc(date: string): string {
  return `${date}T05:00:00.000Z`
}

/** Límite exclusivo: medianoche de Lima del día siguiente a `date`. */
export function limaDayEndUtc(date: string): string {
  return limaDayStartUtc(addDays(date, 1))
}

export function docNumber(series: string, number: number): string {
  return `${series}-${String(number).padStart(8, '0')}`
}

export function docTypeLabel(docType: string): string {
  if (docType === 'nota_credito') return 'Nota de crédito'
  return SALE_DOC_TYPES[docType as SaleDocType] ?? docType
}

/** Suma exacta de enteros (céntimos o cantidades); lanza si se pierde precisión. */
export function sumInt(values: readonly (number | null | undefined)[]): number {
  let total = 0
  for (const v of values) {
    if (v == null) continue
    total += v
    if (!Number.isSafeInteger(total)) throw new AppError('REGLA_NEGOCIO', 'El total del reporte es demasiado grande para calcularse con exactitud.')
  }
  return total
}

/**
 * Totales por columna: suma las columnas indicadas solo en las filas que cuentan (`include[i]`, por defecto todas).
 * `label` va en la primera columna.
 */
export function totalsRow(columns: ReportColumn[], rows: ReportCell[][], sumCols: readonly number[], label = 'TOTAL', include?: readonly boolean[]): ReportCell[] {
  const out: ReportCell[] = columns.map(() => null)
  out[0] = label
  for (const c of sumCols) {
    const values = rows.filter((_, i) => include?.[i] !== false).map((r) => (typeof r[c] === 'number' ? (r[c] as number) : null))
    // Si hay filas pero ninguna tiene valor (p. ej. costo desconocido), el total también es desconocido, no cero.
    out[c] = values.length > 0 && values.every((v) => v === null) ? null : sumInt(values)
  }
  return out
}

export type { RowFlag }

/** Índices de columnas por encabezado (evita contar posiciones a mano). */
export function colIndex(columns: ReportColumn[], ...headers: string[]): number[] {
  return headers.map((h) => {
    const i = columns.findIndex((c) => c.header === h)
    if (i < 0) throw new Error(`Columna inexistente: ${h}`)
    return i
  })
}

export function table(t: ReportTable): ReportTable {
  return t
}

/** Nombre de usuario por id (filtros). */
export function userName(db: Db, id: string): string {
  const r = db.$client.prepare('SELECT full_name FROM profiles WHERE id = ?').get(id) as { full_name: string } | undefined
  if (!r) throw new AppError('NO_ENCONTRADO', 'El usuario elegido no existe.')
  return r.full_name
}

/** Porcentaje en puntos básicos (margen = utilidad / venta sin IGV). */
export function marginBp(profitCents: number, baseCents: number): number | null {
  if (baseCents === 0) return null
  return Math.round((profitCents * 10_000) / baseCents)
}

/** Indicador de monto; si el valor es desconocido (sin costos), lo dice en texto en lugar de mostrar S/ 0.00. */
export function moneySummary(label: string, value: ReportCell | undefined, tone: ReportSummaryItem['tone'] = 'normal'): ReportSummaryItem {
  return typeof value === 'number' ? { label, value, type: 'money', tone } : { label, value: 'Sin costos registrados', type: 'text', tone: 'alerta' }
}
