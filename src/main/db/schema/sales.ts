import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { cents, commonColumns, json } from './common'
import { productUnits, products } from './catalog'
import { cashSessions } from './cash'
import { inventoryMovements, lots } from './inventory'
import { terminals } from './org'
import { approvals, profiles } from './users'

export const customers = sqliteTable(
  'customers',
  {
    ...commonColumns(),
    /** DNI | CE | RUC | PASAPORTE | SIN_DOC (códigos SUNAT en el adapter) */
    docType: text().notNull(),
    docNumber: text(),
    name: text().notNull(),
    address: text(),
    phone: text(),
    email: text(),
    notes: text()
  },
  (t) => [
    uniqueIndex('customers_doc_uq').on(t.docType, t.docNumber),
    index('customers_name_idx').on(t.name)
  ]
)

/**
 * Venta (o nota de crédito). Inmutable: la anulación y las devoluciones son eventos aparte.
 * Los datos del cliente se copian (snapshot) para que el comprobante no cambie si se edita el cliente.
 */
export const sales = sqliteTable(
  'sales',
  {
    ...commonColumns(),
    terminalId: text()
      .notNull()
      .references(() => terminals.id),
    cashSessionId: text().references(() => cashSessions.id),
    /** boleta | factura | nota_venta | nota_credito */
    docType: text().notNull(),
    series: text().notNull(),
    number: integer().notNull(),
    issuedAt: text().notNull(),
    /** Fecha de emisión en Lima "YYYY-MM-DD" (para reportes y SUNAT). */
    issueDate: text().notNull(),
    customerId: text().references(() => customers.id),
    customerDocType: text(),
    customerDocNumber: text(),
    customerName: text(),
    customerAddress: text(),
    currency: text().notNull().default('PEN'),
    grossCents: cents(),
    discountCents: cents(),
    opGravadasCents: cents(),
    opExoneradasCents: cents(),
    opInafectasCents: cents(),
    igvCents: cents(),
    totalCents: cents(),
    igvRateBp: integer().notNull(),
    paidCents: cents(),
    changeCents: cents(),
    userId: text()
      .notNull()
      .references(() => profiles.id),
    /** Para notas de crédito: venta que modifica, y motivo (catálogo 09 SUNAT). */
    refSaleId: text(),
    creditNoteReasonCode: text(),
    creditNoteReason: text(),
    approvalId: text().references(() => approvals.id),
    opId: text()
  },
  (t) => [
    uniqueIndex('sales_doc_uq').on(t.docType, t.series, t.number),
    index('sales_date_idx').on(t.branchId, t.issueDate),
    index('sales_customer_idx').on(t.customerId),
    index('sales_session_idx').on(t.cashSessionId)
  ]
)

/** Línea de venta con snapshot tributario completo (lo que se emite a SUNAT). */
export const saleItems = sqliteTable(
  'sale_items',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    lineNo: integer().notNull(),
    productId: text()
      .notNull()
      .references(() => products.id),
    unitId: text()
      .notNull()
      .references(() => productUnits.id),
    productName: text().notNull(),
    unitName: text().notNull(),
    unitFactor: integer().notNull(),
    qtyUnits: integer().notNull(),
    qtyBase: integer().notNull(),
    unitPriceCents: cents(),
    lineDiscountCents: cents(),
    globalDiscountCents: cents(),
    baseCents: cents(),
    igvCents: cents(),
    totalCents: cents(),
    taxAffectation: text().notNull(),
    sunatAffectationCode: text().notNull(),
    igvRateBp: integer().notNull(),
    saleCondition: text().notNull()
  },
  (t) => [index('sale_items_sale_idx').on(t.saleId), index('sale_items_product_idx').on(t.productId)]
)

/** Costo de la línea (privado). */
/** Costo TOTAL de la línea (no unitario), en micro-céntimos. */
export const saleItemCosts = sqliteTable(
  'sale_item_costs',
  {
    ...commonColumns(),
    saleItemId: text()
      .notNull()
      .references(() => saleItems.id),
    costMicroProvisional: integer(),
    costMicroFinal: integer()
  },
  (t) => [uniqueIndex('sale_item_costs_item_uq').on(t.saleItemId)]
)

/** De qué lote salió cada línea (FEFO). Base para devolver al lote original. */
export const saleItemLots = sqliteTable(
  'sale_item_lots',
  {
    ...commonColumns(),
    saleItemId: text()
      .notNull()
      .references(() => saleItems.id),
    lotId: text()
      .notNull()
      .references(() => lots.id),
    qtyBase: integer().notNull(),
    movementId: text()
      .notNull()
      .references(() => inventoryMovements.id)
  },
  (t) => [index('sale_item_lots_item_idx').on(t.saleItemId)]
)

export const salePayments = sqliteTable(
  'sale_payments',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    /** efectivo | yape | plin | tarjeta | transferencia */
    method: text().notNull(),
    amountCents: cents(),
    /** Efectivo entregado por el cliente (para calcular vuelto). */
    receivedCents: integer(),
    reference: text()
  },
  (t) => [index('sale_payments_sale_idx').on(t.saleId)]
)

/** Anulación total (evento único por venta). */
export const saleVoids = sqliteTable(
  'sale_voids',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    reason: text().notNull(),
    userId: text()
      .notNull()
      .references(() => profiles.id),
    approvalId: text().references(() => approvals.id),
    terminalId: text()
      .notNull()
      .references(() => terminals.id),
    cashSessionId: text().references(() => cashSessions.id),
    refundCents: cents(),
    refundMethod: text(),
    creditNoteSaleId: text(),
    voidedAt: text().notNull()
  },
  (t) => [uniqueIndex('sale_voids_sale_uq').on(t.saleId)]
)

/** Devolución parcial o total de productos. */
export const saleReturns = sqliteTable(
  'sale_returns',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    reason: text().notNull(),
    userId: text()
      .notNull()
      .references(() => profiles.id),
    approvalId: text().references(() => approvals.id),
    terminalId: text()
      .notNull()
      .references(() => terminals.id),
    cashSessionId: text().references(() => cashSessions.id),
    refundCents: cents(),
    refundMethod: text(),
    creditNoteSaleId: text(),
    returnedAt: text().notNull()
  },
  (t) => [index('sale_returns_sale_idx').on(t.saleId)]
)

export const saleReturnItems = sqliteTable(
  'sale_return_items',
  {
    ...commonColumns(),
    returnId: text()
      .notNull()
      .references(() => saleReturns.id),
    saleItemLotId: text()
      .notNull()
      .references(() => saleItemLots.id),
    qtyBase: integer().notNull(),
    refundCents: cents(),
    movementId: text().references(() => inventoryMovements.id)
  },
  (t) => [index('sale_return_items_return_idx').on(t.returnId)]
)

/** Receta médica asociada a una venta. */
export const prescriptions = sqliteTable(
  'prescriptions',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    doctorName: text().notNull(),
    /** Colegio Médico del Perú. */
    doctorCmp: text().notNull(),
    patientName: text().notNull(),
    patientDocNumber: text(),
    prescriptionDate: text().notNull(),
    /** N.° de receta especial (estupefacientes/psicotrópicos). */
    specialPrescriptionNumber: text(),
    notes: text()
  },
  (t) => [index('prescriptions_sale_idx').on(t.saleId)]
)

/** Registro de sustancias controladas (libro oficial). */
export const controlledRecords = sqliteTable(
  'controlled_records',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    saleItemId: text()
      .notNull()
      .references(() => saleItems.id),
    prescriptionId: text()
      .notNull()
      .references(() => prescriptions.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    lotId: text()
      .notNull()
      .references(() => lots.id),
    qtyBase: integer().notNull(),
    approvedBy: text()
      .notNull()
      .references(() => profiles.id),
    approvalId: text()
      .notNull()
      .references(() => approvals.id),
    recordedAt: text().notNull()
  },
  (t) => [index('controlled_records_product_idx').on(t.productId, t.recordedAt)]
)

/** Ventas en espera (F10). Solo locales: borradores de la terminal. */
export const heldSales = sqliteTable('held_sales', {
  id: text().primaryKey(),
  terminalId: text().notNull(),
  userId: text().notNull(),
  label: text().notNull(),
  payload: json().notNull(),
  createdAt: text().notNull()
})
