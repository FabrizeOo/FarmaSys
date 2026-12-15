import { z } from 'zod'
import { isValidIsoDate } from './dates'
import type { Permission } from './permissions'
import { formatSoles } from './money'
import { formatLimaDateTime } from './dates'

const isoDate = z.string().refine(isValidIsoDate, 'Fecha inválida')

/** Rango máximo de un reporte (dos años): evita exportaciones que congelen una PC antigua. */
export const REPORT_MAX_DAYS = 731
/** Filas por tabla que se envían a la vista previa (la exportación lleva todas). */
export const REPORT_PREVIEW_ROWS = 200
/** Filas máximas en un PDF; para más, se sugiere Excel. */
export const REPORT_PDF_MAX_ROWS = 8000

export type ReportGroup = 'ventas' | 'inventario' | 'regulatorios' | 'contabilidad'

export const REPORT_GROUPS: Record<ReportGroup, string> = {
  ventas: 'Ventas',
  inventario: 'Compras e inventario',
  regulatorios: 'Regulatorios (DIGEMID)',
  contabilidad: 'Para el contador'
}

export interface ReportInfo {
  title: string
  description: string
  group: ReportGroup
  /** Permisos necesarios (todos). */
  requires: readonly Permission[]
  /** Filtros adicionales que acepta. */
  filters: readonly ('userId' | 'supplierId')[]
  /** El periodo se elige por mes (DIGEMID). */
  monthly?: boolean
}

export const REPORTS = {
  ventas_detalle: {
    title: 'Ventas detalladas',
    description: 'Cada comprobante emitido con cliente, vendedor, medios de pago, impuestos y estado.',
    group: 'ventas',
    requires: ['reportes.ver'],
    filters: ['userId']
  },
  ventas_producto: {
    title: 'Ventas por producto',
    description: 'Cantidades vendidas e importes por producto. Con permiso de costos, también la utilidad.',
    group: 'ventas',
    requires: ['reportes.ver'],
    filters: ['userId']
  },
  ventas_usuario: {
    title: 'Ventas por usuario',
    description: 'Ventas, ticket promedio y anulaciones de cada cajero.',
    group: 'ventas',
    requires: ['reportes.ver'],
    filters: []
  },
  ventas_comprobante: {
    title: 'Ventas por comprobante',
    description: 'Resumen por tipo y serie (rango de números), por medio de pago y por día.',
    group: 'ventas',
    requires: ['reportes.ver'],
    filters: []
  },
  compras_proveedor: {
    title: 'Compras por proveedor',
    description: 'Compras confirmadas por proveedor, con lo pagado y el saldo por pagar.',
    group: 'inventario',
    requires: ['reportes.ver', 'compras.ver'],
    filters: ['supplierId']
  },
  kardex_valorizado: {
    title: 'Kardex valorizado',
    description: 'Saldo inicial, entradas, salidas y saldo final de cada producto, a costo promedio.',
    group: 'inventario',
    requires: ['reportes.ver', 'inventario.ver'],
    filters: []
  },
  vencidos_bajas: {
    title: 'Vencidos y bajas',
    description: 'Lotes vencidos que siguen en stock y bajas por vencimiento o merma del periodo.',
    group: 'inventario',
    requires: ['reportes.ver', 'inventario.ver'],
    filters: []
  },
  recetas: {
    title: 'Registro de recetas',
    description: 'Ventas de productos con receta: médico, CMP, paciente y productos dispensados.',
    group: 'regulatorios',
    requires: ['reportes.regulatorios'],
    filters: []
  },
  controlados: {
    title: 'Registro de sustancias controladas',
    description: 'Dispensación de controlados por lote con receta especial y aprobación del Q.F., y balance por producto.',
    group: 'regulatorios',
    requires: ['reportes.regulatorios'],
    filters: []
  },
  digemid_precios: {
    title: 'Precios para el Observatorio DIGEMID',
    description: 'Lista mensual de precios por código DIGEMID, lista para subir al Observatorio de Precios.',
    group: 'regulatorios',
    requires: ['reportes.regulatorios'],
    filters: [],
    monthly: true
  },
  registro_ventas: {
    title: 'Registro de ventas',
    description: 'Boletas, facturas y notas de crédito en el orden del Registro de Ventas (formato 14.1) para el contador.',
    group: 'contabilidad',
    requires: ['reportes.ver'],
    filters: []
  }
} as const satisfies Record<string, ReportInfo>

export type ReportId = keyof typeof REPORTS
export const REPORT_IDS = Object.keys(REPORTS) as ReportId[]

export function canRunReport(id: ReportId, has: (p: Permission) => boolean): boolean {
  return REPORTS[id].requires.every((p) => has(p))
}

const optionalId = z.string().min(1).max(64).nullable().default(null)

export const reportQuerySchema = z
  .object({
    reportId: z.enum(REPORT_IDS as [ReportId, ...ReportId[]]),
    from: isoDate,
    to: isoDate,
    /** null = la sucursal del usuario. */
    branchId: optionalId,
    userId: optionalId,
    supplierId: optionalId
  })
  .refine((q) => q.from <= q.to, { message: 'La fecha inicial debe ser anterior a la final', path: ['from'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < REPORT_MAX_DAYS, {
    message: 'El rango no puede pasar de dos años',
    path: ['from']
  })
export type ReportQuery = z.infer<typeof reportQuerySchema>
export type ReportQueryInput = z.input<typeof reportQuerySchema>

export const reportExportSchema = z.object({
  query: reportQuerySchema,
  format: z.enum(['xlsx', 'pdf'])
})
export type ReportExportInput = z.input<typeof reportExportSchema>

// ---------- Documento neutro (lo que dibujan Excel, PDF y la vista previa) ----------

/**
 * Tipos de columna. Los montos viajan como enteros:
 * money = céntimos; unitCost = micro-céntimos (céntimos × 10 000); percent = puntos básicos (1800 = 18 %);
 * date = "YYYY-MM-DD"; datetime = ISO UTC (se muestra en hora de Lima).
 */
export type ColumnType = 'text' | 'code' | 'int' | 'qty' | 'money' | 'unitCost' | 'percent' | 'date' | 'datetime'

export interface ReportColumn {
  header: string
  type: ColumnType
  /** Ancho aproximado en caracteres (Excel); también orienta el PDF. */
  width?: number
  /** En PDF: 'hide' = nunca se muestra; 'auto' = se oculta si todas sus celdas están vacías o en cero. Excel siempre la incluye. */
  pdf?: 'hide' | 'auto'
}

export type ReportCell = string | number | null

/** Marca de fila: anulada (tachada, fuera de totales) o negativa (nota de crédito). */
export type RowFlag = 'anulada' | 'negativa' | null

export interface ReportTable {
  /** Nombre de la hoja de Excel y título de la sección. */
  title: string
  columns: ReportColumn[]
  rows: ReportCell[][]
  flags?: RowFlag[]
  /** Fila de totales (null en las columnas sin total). La primera celda suele ser la etiqueta. */
  totals?: ReportCell[] | null
  /** Texto cuando no hay filas. */
  empty: string
  /** Notas al pie de la tabla. */
  notes?: string[]
  /** Hoja "plana" (encabezados en la fila 1, sin membrete): para subir a un sistema externo. */
  plain?: boolean
  /** Filas reales cuando la vista previa recorta. */
  totalRows?: number
}

export interface ReportSummaryItem {
  label: string
  value: number | string
  type: 'money' | 'int' | 'text' | 'percent'
  /** Resalta como advertencia (p. ej. vencidos). */
  tone?: 'normal' | 'alerta'
}

export interface ReportIssuer {
  businessName: string
  tradeName: string | null
  ruc: string
  address: string
  sanitaryAuthorization: string | null
  technicalDirector: string | null
  /** Logo de la farmacia como data URL PNG/JPEG validado, o null. */
  logo: string | null
}

export interface ReportDoc {
  reportId: ReportId
  title: string
  /** Texto bajo el título (alcance del reporte). */
  subtitle: string | null
  from: string
  to: string
  branchId: string
  branchName: string
  issuer: ReportIssuer
  generatedAt: string
  generatedBy: string
  /** Filtros aplicados, para el membrete ("Usuario: Ana"). */
  filters: { label: string; value: string }[]
  summary: ReportSummaryItem[]
  tables: ReportTable[]
  /** Notas generales (criterios de cálculo). */
  notes: string[]
  /** Líneas de firma al final (reportes regulatorios). */
  signatures: string[]
  orientation: 'portrait' | 'landscape'
  /** El usuario ve costos y utilidades en este documento. */
  withCosts: boolean
}

export interface ReportCatalogItem {
  id: ReportId
  title: string
  description: string
  group: ReportGroup
  filters: readonly ('userId' | 'supplierId')[]
  monthly: boolean
}

export interface ReportFilterOptions {
  branches: { id: string; name: string }[]
  users: { id: string; name: string }[]
  suppliers: { id: string; name: string }[]
}

// ---------- Formato de celdas (PDF y vista previa; Excel usa formatos numéricos nativos) ----------

const intFmt = new Intl.NumberFormat('en-US')

/** "2026-11-13" → "13/11/2026". */
export function formatReportDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

export function formatReportCell(value: ReportCell, type: ColumnType): string {
  if (value === null || value === '') return ''
  if (typeof value === 'string') {
    if (type === 'date') return formatReportDate(value)
    if (type === 'datetime') return formatLimaDateTime(value)
    return value
  }
  switch (type) {
    case 'money':
      return formatSoles(value)
    case 'unitCost':
      return `S/ ${(value / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`
    case 'percent':
      return `${(value / 100).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`
    case 'int':
    case 'qty':
      return intFmt.format(value)
    default:
      return String(value)
  }
}

export function formatSummaryValue(item: ReportSummaryItem): string {
  if (typeof item.value === 'string') return item.value
  // Defensa: un valor desconocido nunca debe romper la vista previa ni la exportación.
  if (typeof item.value !== 'number') return '—'
  if (item.type === 'money') return formatSoles(item.value)
  if (item.type === 'percent') return formatReportCell(item.value, 'percent')
  return intFmt.format(item.value)
}

/** Columnas numéricas (alineadas a la derecha). */
export function isNumericColumn(type: ColumnType): boolean {
  return type === 'int' || type === 'qty' || type === 'money' || type === 'unitCost' || type === 'percent'
}
