import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { commonColumns } from './common'
import { products } from './catalog'
import { terminals } from './org'
import { approvals, profiles } from './users'

/**
 * Lote con identidad global (no por sucursal). id = UUID v5 de (producto, código normalizado,
 * vencimiento): dos PCs que registran el mismo lote sin internet obtienen el mismo id.
 */
export const lots = sqliteTable(
  'lots',
  {
    ...commonColumns(),
    productId: text()
      .notNull()
      .references(() => products.id),
    lotCode: text().notNull(),
    lotCodeNorm: text().notNull(),
    /** "YYYY-MM-DD" */
    expiryDate: text().notNull()
  },
  (t) => [
    uniqueIndex('lots_identity_uq').on(t.productId, t.lotCodeNorm, t.expiryDate),
    index('lots_expiry_idx').on(t.expiryDate)
  ]
)

/**
 * Libro mayor de inventario: append-only. El stock SIEMPRE se deriva de aquí.
 * qtyBase es positivo para entradas y negativo para salidas (en unidad base).
 */
export const inventoryMovements = sqliteTable(
  'inventory_movements',
  {
    ...commonColumns(),
    productId: text()
      .notNull()
      .references(() => products.id),
    lotId: text()
      .notNull()
      .references(() => lots.id),
    /**
     * compra | venta | devolucion_cliente | devolucion_proveedor | ajuste_positivo | ajuste_negativo |
     * baja_vencimiento | merma | transferencia_salida | transferencia_entrada | anulacion_venta |
     * toma_fisica | inventario_inicial
     */
    type: text().notNull(),
    qtyBase: integer().notNull(),
    /** Operación de negocio que generó el movimiento (outbox / sync). */
    opId: text(),
    refType: text(),
    refId: text(),
    reason: text(),
    userId: text().references(() => profiles.id),
    approvalId: text().references(() => approvals.id),
    terminalId: text().references(() => terminals.id),
    occurredAt: text().notNull()
  },
  (t) => [
    index('inv_mov_lot_idx').on(t.branchId, t.lotId),
    index('inv_mov_product_idx').on(t.branchId, t.productId, t.occurredAt),
    index('inv_mov_ref_idx').on(t.refType, t.refId)
  ]
)

/**
 * Costos de los movimientos (tabla aparte: solo la ve quien tiene permiso costos.ver).
 * Costo en "micro-céntimos": céntimos × 10 000 (4 decimales extra de precisión).
 */
export const movementCosts = sqliteTable(
  'movement_costs',
  {
    ...commonColumns(),
    movementId: text()
      .notNull()
      .references(() => inventoryMovements.id),
    unitCostMicroProvisional: integer(),
    /** Asignado por el servidor en orden serializado; nulo hasta entonces. */
    unitCostMicroFinal: integer()
  },
  (t) => [uniqueIndex('movement_costs_movement_uq').on(t.movementId)]
)

/** Saldo cacheado por (sucursal, lote). Recalculable desde inventory_movements. Solo local. */
export const stockBalances = sqliteTable(
  'stock_balances',
  {
    branchId: text().notNull(),
    lotId: text()
      .notNull()
      .references(() => lots.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    qtyBase: integer().notNull().default(0),
    updatedAt: text().notNull()
  },
  (t) => [primaryKey({ columns: [t.branchId, t.lotId] }), index('stock_balances_product_idx').on(t.branchId, t.productId)]
)

/** Toma de inventario físico. */
export const stockCounts = sqliteTable('stock_counts', {
  ...commonColumns(),
  /** en_curso | confirmada | cancelada */
  status: text().notNull().default('en_curso'),
  scope: text(),
  startedBy: text()
    .notNull()
    .references(() => profiles.id),
  startedAt: text().notNull(),
  confirmedBy: text().references(() => profiles.id),
  confirmedAt: text(),
  approvalId: text().references(() => approvals.id),
  notes: text()
})

export const stockCountItems = sqliteTable(
  'stock_count_items',
  {
    ...commonColumns(),
    countId: text()
      .notNull()
      .references(() => stockCounts.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    lotId: text()
      .notNull()
      .references(() => lots.id),
    expectedBase: integer().notNull(),
    countedBase: integer(),
    differenceBase: integer()
  },
  (t) => [uniqueIndex('stock_count_items_uq').on(t.countId, t.lotId)]
)

/** Transferencias entre sucursales. */
export const transfers = sqliteTable('transfers', {
  ...commonColumns(),
  fromBranchId: text().notNull(),
  toBranchId: text().notNull(),
  /** enviada | recibida | anulada */
  status: text().notNull().default('enviada'),
  sentBy: text()
    .notNull()
    .references(() => profiles.id),
  sentAt: text().notNull(),
  receivedBy: text().references(() => profiles.id),
  receivedAt: text(),
  notes: text()
})

export const transferItems = sqliteTable('transfer_items', {
  ...commonColumns(),
  transferId: text()
    .notNull()
    .references(() => transfers.id),
  productId: text()
    .notNull()
    .references(() => products.id),
  lotId: text()
    .notNull()
    .references(() => lots.id),
  qtyBase: integer().notNull()
})

/**
 * Discrepancias de stock (p. ej. saldo negativo tras sincronizar ventas de 2 PCs sin internet).
 * Las resuelve el QF o el almacenero; nunca se corrigen con un ajuste silencioso.
 */
export const stockDiscrepancies = sqliteTable(
  'stock_discrepancies',
  {
    ...commonColumns(),
    productId: text()
      .notNull()
      .references(() => products.id),
    lotId: text().references(() => lots.id),
    qtyBase: integer().notNull(),
    detectedAt: text().notNull(),
    /** abierta | resuelta */
    status: text().notNull().default('abierta'),
    resolution: text(),
    resolvedBy: text().references(() => profiles.id),
    resolvedAt: text()
  },
  (t) => [index('stock_discrepancies_status_idx').on(t.status)]
)
