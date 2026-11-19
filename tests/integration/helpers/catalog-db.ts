import { expect } from 'vitest'
import type { Db } from '../../../src/main/db/client'
import { productInputSchema, type ProductData, type ProductInput } from '../../../src/shared/catalog'
import type { ApprovalAction } from '../../../src/shared/auth'
import { requestApproval } from '../../../src/main/domains/auth/approvals'
import { saveProduct, getProduct, type ViewContext } from '../../../src/main/domains/products/service'
import { ensureLot, postMovement, type MovementInput } from '../../../src/main/domains/inventory/ledger'
import { authDb, AT, NOW, PIN, session } from './auth-db'

export { authDb, AT, NOW, session }
export const TODAY = '2026-11-13'
export const context = (withCosts = false, branchId = 'branch'): ViewContext => ({ branchId, today: TODAY, withCosts })

export function productData(patch: Partial<ProductInput> = {}): ProductData {
  return productInputSchema.parse({
    name: 'Paracetamol prueba', dci: 'Paracetamol', concentration: '500 mg', dosageForm: 'Tableta',
    units: [{ name: 'tableta', factor: 1, priceCents: 100, isDefault: true }], ...patch
  })
}

export function createProduct(db: Db, patch: Partial<ProductInput> = {}): string {
  return saveProduct(db, session(), null, productData(patch), { canEditPrices: true, at: AT })
}

export function editData(db: Db, id: string, patch: Partial<ProductInput> = {}): ProductData {
  const p = getProduct(db, context(), id)
  return productData({ ...p, laboratoryName: p.laboratory, categoryName: p.category, ...patch })
}

export function lot(db: Db, productId: string, code = 'LOT-1', expiry = '2027-01-01'): string {
  return db.$client.transaction(() => ensureLot(db, productId, code, expiry, AT))()
}

const clocks = new WeakMap<Db, number>()
export function move(db: Db, productId: string, lotId: string, qtyBase: number, unitCostMicro: number | null = null, patch: Partial<MovementInput> = {}) {
  const tick = (clocks.get(db) ?? 0) + 1
  clocks.set(db, tick)
  return db.$client.transaction(() => postMovement(db, {
    branchId: 'branch', productId, lotId, qtyBase, unitCostMicro,
    type: qtyBase > 0 ? 'compra' : 'venta', userId: 'owner', terminalId: 'terminal',
    at: new Date(NOW + tick * 1000).toISOString(), ...patch
  }))()
}

export function addBranch(db: Db): void {
  db.$client.prepare("INSERT INTO branches (id, code, name, created_at, updated_at) VALUES ('other', 'OTRA', 'Otra sucursal', ?, ?)").run(AT, AT)
}

export async function approve(db: Db, action: ApprovalAction, payload: unknown, requester = session(), now = NOW) {
  return (await requestApproval(db, requester, { action, payload, approverId: 'owner', pin: PIN }, now)).approvalId
}

/** Snapshot completo para detectar escrituras parciales, incluidos lotes/costos/auditoría y consumo de PIN. */
export function inventorySnapshot(db: Db) {
  return Object.fromEntries(['lots', 'inventory_movements', 'movement_costs', 'stock_balances', 'audit_log', 'approvals', 'stock_counts', 'stock_count_items']
    .map((table) => [table, db.$client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
}

/** Oráculo SQL independiente: no utiliza el caché ni funciones de producción para sumar el libro. */
export function expectStockMatchesLedger(db: Db): void {
  const actual = db.$client.prepare('SELECT branch_id, lot_id, product_id, qty_base FROM stock_balances ORDER BY branch_id, lot_id').all()
  const expected = db.$client.prepare(`SELECT branch_id, lot_id, product_id, SUM(qty_base) AS qty_base
    FROM inventory_movements WHERE deleted_at IS NULL AND branch_id IS NOT NULL
    GROUP BY branch_id, lot_id, product_id ORDER BY branch_id, lot_id`).all()
  expect(actual).toEqual(expected)
}

/** Fixture POS: SQLite migrada, identidad real y las cinco series de la terminal. */
export async function salesDb() {
  const fixture = await authDb()
  ensureSalesSeries(fixture.db)
  return fixture
}

export function ensureSalesSeries(db: Db, terminalId = 'terminal'): void {
  for (const [docType, series] of [
    ['boleta', 'B001'], ['factura', 'F001'], ['nota_venta', 'NV01'],
    ['nota_credito_boleta', 'BC01'], ['nota_credito_factura', 'FC01']
  ]) {
    if (db.$client.prepare('SELECT 1 FROM document_series WHERE terminal_id = ? AND doc_type = ? AND active = 1 AND deleted_at IS NULL').get(terminalId, docType)) continue
    db.$client.prepare(`INSERT INTO document_series
      (id, branch_id, created_at, updated_at, terminal_id, doc_type, series)
      VALUES (?, 'branch', ?, ?, ?, ?, ?)`).run(`${terminalId}:${docType}`, AT, AT, terminalId, docType, series)
  }
}

/** Incluye toda tabla persistente para detectar efectos parciales incluso fuera del inventario. */
export function salesSnapshot(db: Db) {
  const tables = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  // Hay tablas WITHOUT ROWID. Ordenar las filas serializadas funciona también para ellas y FTS.
  return Object.fromEntries(tables.map(({ name }) => [name, db.$client.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`).all()
    .map(row => JSON.stringify(row)).sort()]))
}
