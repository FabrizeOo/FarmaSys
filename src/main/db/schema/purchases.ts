import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { bool, cents, commonColumns } from './common'
import { productUnits, products } from './catalog'
import { lots } from './inventory'
import { profiles } from './users'

export const suppliers = sqliteTable(
  'suppliers',
  {
    ...commonColumns(),
    ruc: text().notNull(),
    businessName: text().notNull(),
    tradeName: text(),
    contactName: text(),
    phone: text(),
    email: text(),
    address: text(),
    /** Días de crédito habituales (0 = contado). */
    paymentTermsDays: integer().notNull().default(0),
    notes: text(),
    active: bool().default(true)
  },
  (t) => [uniqueIndex('suppliers_ruc_uq').on(t.ruc)]
)

export const purchases = sqliteTable(
  'purchases',
  {
    ...commonColumns(),
    supplierId: text()
      .notNull()
      .references(() => suppliers.id),
    /** factura | boleta | guia | nota_credito */
    docType: text().notNull(),
    docSeries: text(),
    docNumber: text().notNull(),
    issueDate: text().notNull(),
    receivedAt: text().notNull(),
    /** contado | credito */
    paymentCondition: text().notNull().default('contado'),
    dueDate: text(),
    subtotalCents: cents(),
    igvCents: cents(),
    totalCents: cents(),
    /** borrador | confirmada | anulada */
    status: text().notNull().default('borrador'),
    userId: text()
      .notNull()
      .references(() => profiles.id),
    confirmedAt: text(),
    notes: text()
  },
  (t) => [
    uniqueIndex('purchases_doc_uq').on(t.supplierId, t.docType, t.docSeries, t.docNumber),
    index('purchases_date_idx').on(t.branchId, t.issueDate)
  ]
)

export const purchaseItems = sqliteTable(
  'purchase_items',
  {
    ...commonColumns(),
    purchaseId: text()
      .notNull()
      .references(() => purchases.id),
    lineNo: integer().notNull(),
    productId: text()
      .notNull()
      .references(() => products.id),
    unitId: text()
      .notNull()
      .references(() => productUnits.id),
    unitFactor: integer().notNull(),
    qtyUnits: integer().notNull(),
    /** Unidades bonificadas (sin costo). */
    bonusUnits: integer().notNull().default(0),
    /** Total que ingresa al stock en unidad base, incluida la bonificación. */
    qtyBase: integer().notNull(),
    lotId: text()
      .notNull()
      .references(() => lots.id),
    lotCode: text().notNull(),
    expiryDate: text().notNull()
  },
  (t) => [index('purchase_items_purchase_idx').on(t.purchaseId)]
)

/** Costos de la compra (tabla aparte por permisos: compras o costos). */
export const purchaseItemCosts = sqliteTable(
  'purchase_item_costs',
  {
    ...commonColumns(),
    purchaseItemId: text()
      .notNull()
      .references(() => purchaseItems.id),
    /** Costo por unidad de compra, con IGV, en céntimos. */
    unitCostCents: cents(),
    discountCents: cents(),
    lineTotalCents: cents(),
    /** Costo unitario efectivo en unidad base (incluye bonificación), micro-céntimos. */
    baseUnitCostMicro: integer().notNull()
  },
  (t) => [uniqueIndex('purchase_item_costs_item_uq').on(t.purchaseItemId)]
)

/** Cuentas por pagar a proveedores. */
export const payables = sqliteTable(
  'payables',
  {
    ...commonColumns(),
    purchaseId: text()
      .notNull()
      .references(() => purchases.id),
    supplierId: text()
      .notNull()
      .references(() => suppliers.id),
    totalCents: cents(),
    dueDate: text()
  },
  (t) => [uniqueIndex('payables_purchase_uq').on(t.purchaseId)]
)

export const payablePayments = sqliteTable('payable_payments', {
  opId: text(),
  ...commonColumns(),
  payableId: text()
    .notNull()
    .references(() => payables.id),
  amountCents: cents(),
  method: text().notNull(),
  reference: text(),
  paidAt: text().notNull(),
  userId: text()
    .notNull()
    .references(() => profiles.id)
}, (t) => [uniqueIndex('payable_payments_op_id_uq').on(t.opId)])
