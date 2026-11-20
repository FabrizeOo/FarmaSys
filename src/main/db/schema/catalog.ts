import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { bool, cents, commonColumns } from './common'
import { profiles } from './users'

export const categories = sqliteTable(
  'categories',
  {
    ...commonColumns(),
    name: text().notNull(),
    /** Margen sugerido sobre el costo para el precio de venta, en puntos básicos. */
    marginBp: integer().notNull().default(3000)
  },
  (t) => [uniqueIndex('categories_name_uq').on(t.name)]
)

export const laboratories = sqliteTable(
  'laboratories',
  {
    ...commonColumns(),
    name: text().notNull()
  },
  (t) => [uniqueIndex('laboratories_name_uq').on(t.name)]
)

export const products = sqliteTable(
  'products',
  {
    ...commonColumns(),
    internalCode: text().notNull(),
    /** Nombre comercial. */
    name: text().notNull(),
    /** Denominación Común Internacional (principio activo). */
    dci: text(),
    concentration: text(),
    dosageForm: text(),
    presentation: text(),
    laboratoryId: text().references(() => laboratories.id),
    categoryId: text().references(() => categories.id),
    sanitaryRegistration: text(),
    digemidCode: text(),
    /** libre | receta | controlado */
    saleCondition: text().notNull().default('libre'),
    /** gravado | exonerado | inafecto */
    taxAffectation: text().notNull().default('gravado'),
    /** Nombre de la unidad base (tableta, cápsula, ml, sobre, unidad). */
    baseUnitName: text().notNull().default('unidad'),
    minStockBase: integer().notNull().default(0),
    shelfLocation: text(),
    /** DCI + concentración + forma normalizados: agrupa genéricos equivalentes. */
    equivalenceKey: text(),
    isGeneric: bool(),
    active: bool().default(true),
    notes: text()
  },
  (t) => [
    uniqueIndex('products_internal_code_uq').on(t.internalCode),
    index('products_equivalence_idx').on(t.equivalenceKey),
    index('products_name_idx').on(t.name)
  ]
)

/** Unidades de venta con su factor de conversión a la unidad base y su precio (con IGV). */
export const productUnits = sqliteTable(
  'product_units',
  {
    ...commonColumns(),
    productId: text()
      .notNull()
      .references(() => products.id),
    name: text().notNull(),
    factor: integer().notNull(),
    priceCents: cents(),
    isBase: bool(),
    isDefault: bool(),
    active: bool().default(true),
    sortOrder: integer().notNull().default(0)
  },
  (t) => [uniqueIndex('product_units_uq').on(t.productId, t.name)]
)

export const productBarcodes = sqliteTable(
  'product_barcodes',
  {
    ...commonColumns(),
    productId: text()
      .notNull()
      .references(() => products.id),
    /** Unidad que se vende al escanear este código (caja, blíster…); nula = unidad por defecto. */
    unitId: text().references(() => productUnits.id),
    barcode: text().notNull()
  },
  (t) => [uniqueIndex('product_barcodes_barcode_uq').on(t.barcode)]
)

export const priceHistory = sqliteTable(
  'price_history',
  {
    ...commonColumns(),
    productId: text()
      .notNull()
      .references(() => products.id),
    unitId: text()
      .notNull()
      .references(() => productUnits.id),
    oldPriceCents: integer(),
    newPriceCents: integer().notNull(),
    changedBy: text().references(() => profiles.id),
    reason: text(),
    changedAt: text().notNull()
  },
  (t) => [
    index('price_history_product_idx').on(t.productId, t.changedAt),
    // Precio vigente a una fecha por unidad (reporte DIGEMID).
    index('price_history_unit_idx').on(t.unitId, t.changedAt, t.id)
  ]
)
