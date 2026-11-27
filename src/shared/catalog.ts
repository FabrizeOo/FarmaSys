import { z } from 'zod'
import { isValidIsoDate } from './dates'
import { TAX_AFFECTATIONS, type TaxAffectation } from './tax'
import { canonicalUnitName, unitKey } from './units'

/** Condición de venta (DIGEMID). */
export const SALE_CONDITIONS = {
  libre: 'Venta libre (sin receta)',
  receta: 'Con receta médica',
  controlado: 'Receta especial (controlado)'
} as const
export type SaleCondition = keyof typeof SALE_CONDITIONS

export const saleConditionSchema = z.enum(Object.keys(SALE_CONDITIONS) as [SaleCondition, ...SaleCondition[]])
export const taxAffectationSchema = z.enum(Object.keys(TAX_AFFECTATIONS) as [TaxAffectation, ...TaxAffectation[]])

/** Formas farmacéuticas frecuentes (la lista es una sugerencia: se acepta texto libre). */
export const DOSAGE_FORMS = [
  'Tableta',
  'Tableta recubierta',
  'Cápsula',
  'Jarabe',
  'Suspensión',
  'Solución oral',
  'Gotas',
  'Inyectable',
  'Crema',
  'Gel',
  'Ungüento',
  'Óvulo',
  'Supositorio',
  'Sobre',
  'Inhalador',
  'Colirio',
  'Otro'
] as const

const trimmed = (max: number) => z.string().trim().max(max)
/** Texto opcional: '' se guarda como null. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null))

/** Código de barras: 4 a 32 caracteres alfanuméricos (EAN-8/13, UPC, códigos internos). */
export const barcodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z-]{4,32}$/, 'Código de barras inválido (solo letras, números y guiones, 4 a 32 caracteres)')

export const internalCodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z._-]{1,20}$/, 'Código interno inválido (hasta 20 letras, números, punto o guion)')

/** Precio en céntimos (con IGV). Máximo S/ 99 999.99 por unidad. */
export const priceCentsSchema = z.number().int('Precio inválido').min(0, 'El precio no puede ser negativo').max(9_999_999, 'Precio demasiado alto')

export const productUnitInputSchema = z.object({
  /** Presente al editar una unidad existente. */
  id: z.string().min(1).max(64).optional(),
  name: trimmed(30).min(1, 'Indique el nombre de la unidad').transform(canonicalUnitName),
  /** Cuántas unidades base contiene (tableta = 1, blíster = 10, caja = 100). */
  factor: z.number().int('El factor debe ser entero').min(1, 'El factor mínimo es 1').max(100_000, 'Factor demasiado alto'),
  priceCents: priceCentsSchema,
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true)
})
export type ProductUnitInput = z.infer<typeof productUnitInputSchema>

export const productBarcodeInputSchema = z.object({
  barcode: barcodeSchema,
  /** Nombre de la unidad que se vende al escanear (debe existir en units); null = unidad por defecto. */
  unitName: z.string().trim().max(30).nullish().transform((v) => (v ? canonicalUnitName(v) : null))
})

export const productInputSchema = z
  .object({
    /** Vacío = se genera automáticamente. */
    internalCode: internalCodeSchema.or(z.literal('')).optional().transform((v) => (v ? v : null)),
    name: trimmed(120).min(2, 'Indique el nombre comercial'),
    dci: optionalText(120),
    concentration: optionalText(60),
    dosageForm: optionalText(40),
    presentation: optionalText(80),
    laboratoryName: optionalText(80),
    categoryName: optionalText(60),
    sanitaryRegistration: optionalText(30),
    digemidCode: optionalText(30),
    saleCondition: saleConditionSchema.default('libre'),
    taxAffectation: taxAffectationSchema.default('gravado'),
    baseUnitName: trimmed(30).min(1, 'Indique la unidad mínima de venta').default('unidad'),
    minStockBase: z.number().int('Debe ser entero').min(0).max(10_000_000).default(0),
    shelfLocation: optionalText(30),
    isGeneric: z.boolean().default(false),
    active: z.boolean().default(true),
    notes: optionalText(500),
    /** Debe incluir exactamente una unidad con factor 1 (la unidad base). */
    units: z.array(productUnitInputSchema).min(1).max(10),
    barcodes: z.array(productBarcodeInputSchema).max(20).default([])
  })
  .superRefine((p, ctx) => {
    const base = p.units.filter((u) => u.factor === 1)
    if (base.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['units'], message: 'Debe existir exactamente una unidad con factor 1 (la unidad mínima)' })
    }
    const names = new Set<string>()
    const activeNames = new Set<string>()
    const factors = new Set<number>()
    p.units.forEach((u, i) => {
      const key = unitKey(u.name)
      // Datos antiguos pueden traer "Blister" (activa) y "blíster" (desactivada): solo choca entre unidades activas.
      if (u.active !== false && activeNames.has(key)) ctx.addIssue({ code: 'custom', path: ['units', i, 'name'], message: 'Unidad repetida' })
      if (u.active !== false) activeNames.add(key)
      if (factors.has(u.factor)) ctx.addIssue({ code: 'custom', path: ['units', i, 'factor'], message: 'Ya existe una unidad con ese factor' })
      names.add(key)
      factors.add(u.factor)
    })
    if (p.units.filter((u) => u.isDefault).length > 1) {
      ctx.addIssue({ code: 'custom', path: ['units'], message: 'Solo una unidad puede ser la predeterminada' })
    }
    const codes = new Set<string>()
    p.barcodes.forEach((b, i) => {
      if (codes.has(b.barcode)) ctx.addIssue({ code: 'custom', path: ['barcodes', i, 'barcode'], message: 'Código repetido' })
      codes.add(b.barcode)
      if (b.unitName && !names.has(unitKey(b.unitName))) {
        ctx.addIssue({ code: 'custom', path: ['barcodes', i, 'unitName'], message: 'La unidad no existe en este producto' })
      }
    })
  })
export type ProductInput = z.input<typeof productInputSchema>
export type ProductData = z.output<typeof productInputSchema>

/** Fecha de vencimiento "YYYY-MM-DD" válida. */
export const expiryDateSchema = z.string().refine(isValidIsoDate, 'Fecha de vencimiento inválida')

export const lotCodeSchema = z
  .string()
  .trim()
  .min(1, 'Indique el lote')
  .max(30, 'Lote demasiado largo')
  .refine((v) => /[0-9A-Za-z]/.test(v), 'El lote debe tener letras o números')

/** Stock inicial opcional que puede venir en la importación de Excel. */
export const initialStockLineSchema = z.object({
  lotCode: lotCodeSchema,
  expiryDate: expiryDateSchema,
  qtyBase: z.number().int('Cantidad inválida').min(1, 'La cantidad debe ser mayor a 0').max(10_000_000),
  /** Costo unitario por unidad base en céntimos, con 4 decimales extra (micro-céntimos). */
  unitCostMicro: z.number().int().min(0).max(1_000_000_000_000).nullable()
})
export type InitialStockLine = z.infer<typeof initialStockLineSchema>

/** Fila de importación: producto + (opcional) stock inicial de un lote. */
export interface ProductImportRow {
  /** Número de fila en la hoja (1 = encabezado). */
  rowNumber: number
  product: ProductData
  initialStock: InitialStockLine | null
}

export interface ImportIssue {
  rowNumber: number
  /** Nombre de la columna en la plantilla (p. ej. "Nombre comercial"). */
  column: string | null
  message: string
}

export interface ParsedProductWorkbook {
  rows: ProductImportRow[]
  errors: ImportIssue[]
}

// ---------- Tipos de salida (IPC) ----------

export interface ProductUnitInfo {
  id: string
  name: string
  factor: number
  priceCents: number
  isBase: boolean
  isDefault: boolean
  active: boolean
}

export interface ProductRow {
  /** Unidad del codigo de barras exacto; null/ausente usa la predeterminada. */
  matchedUnitId?: string | null
  exactCodeMatch?: boolean
  id: string
  internalCode: string
  name: string
  dci: string | null
  concentration: string | null
  dosageForm: string | null
  laboratory: string | null
  category: string | null
  saleCondition: SaleCondition
  taxAffectation: TaxAffectation
  baseUnitName: string
  active: boolean
  /** Stock total en unidad base (incluye vencidos). */
  stockBase: number
  /** Stock vendible (lotes no vencidos). */
  sellableBase: number
  expiredBase: number
  minStockBase: number
  nearestExpiry: string | null
  /** Unidad predeterminada de venta y su precio. */
  defaultUnitName: string
  defaultPriceCents: number
  /** Precio por unidad base (para comparar genéricos). */
  basePriceCents: number
  shelfLocation: string | null
  /** Solo con permiso costos.ver. */
  avgCostMicro?: number | null
}

export interface PriceHistoryRow {
  changedAt: string
  unitName: string
  oldPriceCents: number | null
  newPriceCents: number
  changedBy: string | null
  reason: string | null
}

export interface ProductDetail extends ProductRow {
  presentation: string | null
  sanitaryRegistration: string | null
  digemidCode: string | null
  isGeneric: boolean
  notes: string | null
  categoryId: string | null
  laboratoryId: string | null
  units: ProductUnitInfo[]
  barcodes: { barcode: string; unitName: string | null }[]
  lots: import('./inventory').LotStock[]
  equivalents: ProductRow[]
  priceHistory: PriceHistoryRow[]
  /** true si el producto ya tiene movimientos en esta sucursal (no admite inventario inicial). */
  hasMovements: boolean
}

export const PRODUCT_FILTERS = {
  todos: 'Todos',
  stock_bajo: 'Stock bajo el mínimo',
  sin_stock: 'Sin stock',
  por_vencer: 'Por vencer',
  vencidos: 'Con lotes vencidos',
  inactivos: 'Inactivos'
} as const
export type ProductFilter = keyof typeof PRODUCT_FILTERS

export const productSearchSchema = z.object({
  q: z.string().trim().max(80).default(''),
  filter: z.enum(Object.keys(PRODUCT_FILTERS) as [ProductFilter, ...ProductFilter[]]).default('todos'),
  categoryId: z.string().min(1).max(64).nullable().default(null),
  limit: z.number().int().min(1).max(500).default(200)
})
export type ProductSearch = z.infer<typeof productSearchSchema>

export interface CatalogOption {
  id: string
  name: string
}
export interface CatalogOptions {
  categories: (CatalogOption & { marginBp: number })[]
  laboratories: CatalogOption[]
  shelfLocations: string[]
}
