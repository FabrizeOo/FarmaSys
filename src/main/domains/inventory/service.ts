import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { addDays, isExpired, limaDate } from '@shared/dates'
import { newId } from '@shared/ids'
import {
  MOVEMENT_TYPES,
  adjustmentApprovalAction,
  adjustmentApprovalPayload,
  countApprovalPayload,
  type AdjustmentInput,
  type CountScope,
  type InitialStockInput,
  type KardexPage,
  type KardexQuery,
  type KardexRow,
  type MovementType,
  type AdjustmentResult,
  type AlertItem,
  type AlertCounts,
  type CountDetail,
  type CountItem,
  type CountSummary,
  type InventoryAlerts
} from '@shared/inventory'
import { writeAudit } from '../../services/audit'
import { consumeApproval } from '../auth/approvals'
import { expiryAlertDays } from '../products/service'
import { AverageCost, ensureLot, lotBalance, postMovement } from './ledger'

function requireProduct(db: Db, productId: string): { name: string; base_unit_name: string } {
  const p = db.$client.prepare('SELECT name, base_unit_name FROM products WHERE id = ? AND deleted_at IS NULL').get(productId) as
    | { name: string; base_unit_name: string }
    | undefined
  if (!p) throw new AppError('NO_ENCONTRADO', 'El producto no existe.')
  return p
}

function requireLot(db: Db, productId: string, lotId: string): { lot_code: string; expiry_date: string } {
  const l = db.$client
    .prepare('SELECT lot_code, expiry_date FROM lots WHERE id = ? AND product_id = ? AND deleted_at IS NULL')
    .get(lotId, productId) as { lot_code: string; expiry_date: string } | undefined
  if (!l) throw new AppError('NO_ENCONTRADO', 'El lote no corresponde al producto.')
  return l
}

// ---------- Ajustes, mermas y bajas ----------


/** Ajuste/merma/baja con motivo obligatorio y autorización con PIN (consumida en la misma transacción). */
export function registerAdjustment(db: Db, session: Session, input: AdjustmentInput, now = Date.now()): AdjustmentResult {
  const at = new Date(now).toISOString()
  const today = limaDate(new Date(now))
  return db.$client.transaction(() => {
    requireProduct(db, input.productId)
    let lotId: string
    if (input.lotId) {
      const lot = requireLot(db, input.productId, input.lotId)
      if (input.type === 'baja_vencimiento' && !isExpired(lot.expiry_date, today)) {
        throw new AppError('REGLA_NEGOCIO', 'La baja por vencimiento es solo para lotes vencidos. Para productos dañados use "Merma".')
      }
      lotId = input.lotId
    } else {
      lotId = ensureLot(db, input.productId, input.newLot!.lotCode, input.newLot!.expiryDate, at)
    }
    const movementId = newId()
    const approval = consumeApproval(
      db,
      {
        approvalId: input.approvalId,
        action: adjustmentApprovalAction(input.type),
        payload: adjustmentApprovalPayload(input),
        requestedBy: session.userId,
        consumedRef: `inventory_adjustment:${movementId}`
      },
      now
    )
    const sign = input.type === 'ajuste_positivo' ? 1 : -1
    const posted = postMovement(db, {
      branchId: session.branchId,
      productId: input.productId,
      lotId,
      type: input.type,
      qtyBase: sign * input.qtyBase,
      id: movementId,
      unitCostMicro: null,
      userId: session.userId,
      terminalId: session.terminalId,
      approvalId: input.approvalId,
      reason: input.reason.trim(),
      refType: 'adjustment',
      at
    })
    writeAudit(db, {
      userId: session.userId,
      action: `inventario.${input.type}`,
      entity: 'inventory_movements',
      entityId: posted.id,
      after: { productId: input.productId, lotId, qtyBase: sign * input.qtyBase, reason: input.reason.trim(), approverId: approval.approverId, approvalStatus: approval.status },
      at
    })
    return { movementId: posted.id, lotId, lotBalance: posted.lotBalance }
  })()
}

/**
 * Inventario inicial: solo para productos sin ningún movimiento en la sucursal (puesta en marcha).
 * Después, toda entrada pasa por compras o por un ajuste con PIN.
 */
export function registerInitialStock(db: Db, session: Session, input: InitialStockInput, canSetCost: boolean, now = Date.now()): number {
  const at = new Date(now).toISOString()
  return db.$client.transaction(() => {
    requireProduct(db, input.productId)
    const has = db.$client.prepare('SELECT 1 FROM inventory_movements WHERE product_id = ? AND branch_id = ? LIMIT 1').get(input.productId, session.branchId)
    if (has) throw new AppError('REGLA_NEGOCIO', 'Este producto ya tiene movimientos: registre una compra o un ajuste.')
    let total = 0
    for (const line of input.lines) {
      if (line.unitCostCents !== null && !canSetCost) throw new AppError('SIN_PERMISO', 'Su usuario no puede registrar costos.')
      const lotId = ensureLot(db, input.productId, line.lotCode, line.expiryDate, at)
      postMovement(db, {
        branchId: session.branchId,
        productId: input.productId,
        lotId,
        type: 'inventario_inicial',
        qtyBase: line.qtyBase,
        unitCostMicro: line.unitCostCents === null ? null : Math.round(line.unitCostCents * 10_000),
        userId: session.userId,
        terminalId: session.terminalId,
        reason: 'Inventario inicial',
        refType: 'initial_stock',
        at
      })
      total += line.qtyBase
    }
    writeAudit(db, {
      userId: session.userId,
      action: 'inventario.inicial',
      entity: 'products',
      entityId: input.productId,
      after: { lines: input.lines.map((l) => ({ lotCode: l.lotCode, expiryDate: l.expiryDate, qtyBase: l.qtyBase })) },
      at
    })
    return total
  })()
}

// ---------- Alertas ----------



function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

export function inventoryAlerts(db: Db, branchId: string, today = limaDate()): InventoryAlerts {
  const sql = db.$client
  const days = expiryAlertDays(db)
  const horizon = addDays(today, Math.max(...days))
  const lowStock = sql
    .prepare(
      `SELECT p.id AS productId, p.name AS productName, p.base_unit_name AS baseUnitName, NULL AS lotId, NULL AS lotCode, NULL AS expiryDate,
              COALESCE(SUM(CASE WHEN l.expiry_date >= @today THEN b.qty_base END), 0) AS qtyBase, p.min_stock_base AS minStockBase
       FROM products p
       LEFT JOIN stock_balances b ON b.product_id = p.id AND b.branch_id = @branch
       LEFT JOIN lots l ON l.id = b.lot_id
       WHERE p.deleted_at IS NULL AND p.active = 1 AND p.min_stock_base > 0
       GROUP BY p.id HAVING qtyBase < p.min_stock_base
       ORDER BY CAST(qtyBase AS REAL) / p.min_stock_base, p.name LIMIT 500`
    )
    .all({ branch: branchId, today }) as AlertItem[]
  const lotRows = (filter: string) =>
    (
      sql
        .prepare(
          `SELECT p.id AS productId, p.name AS productName, p.base_unit_name AS baseUnitName, l.id AS lotId, l.lot_code AS lotCode,
                  l.expiry_date AS expiryDate, b.qty_base AS qtyBase
           FROM stock_balances b JOIN lots l ON l.id = b.lot_id JOIN products p ON p.id = b.product_id
           WHERE b.branch_id = @branch AND b.qty_base > 0 AND p.deleted_at IS NULL AND ${filter}
           ORDER BY l.expiry_date, p.name LIMIT 1000`
        )
        .all({ branch: branchId, today, horizon }) as AlertItem[]
    ).map((r) => ({ ...r, daysToExpiry: daysBetween(today, r.expiryDate!) }))
  return {
    days,
    lowStock,
    expiring: lotRows('l.expiry_date >= @today AND l.expiry_date <= @horizon'),
    expired: lotRows('l.expiry_date < @today')
  }
}


export function alertCounts(db: Db, branchId: string, today = limaDate()): AlertCounts {
  const a = inventoryAlerts(db, branchId, today)
  return { lowStock: a.lowStock.length, expiring: a.expiring.length, expired: a.expired.length }
}

// ---------- Kardex ----------

export function kardex(db: Db, branchId: string, q: KardexQuery, withCosts: boolean): KardexPage {
  const p = requireProduct(db, q.productId)
  if (q.lotId) requireLot(db, q.productId, q.lotId)
  // Límites del rango en UTC a partir de la fecha de Lima (UTC-5).
  const fromIso = q.from ? `${q.from}T05:00:00.000Z` : null
  const toIso = q.to ? `${addDays(q.to, 1)}T05:00:00.000Z` : null
  const rows = db.$client
    .prepare(
      `SELECT m.id, m.occurred_at, m.type, m.qty_base, m.reason, m.ref_type, m.ref_id, m.lot_id, l.lot_code, l.expiry_date, pr.full_name AS user_name,
              CASE WHEN m.qty_base > 0 OR m.type = 'devolucion_proveedor' THEN COALESCE(c.unit_cost_micro_final, c.unit_cost_micro_provisional) ELSE c.unit_cost_micro_final END AS unit_cost
       FROM inventory_movements m JOIN lots l ON l.id = m.lot_id
       LEFT JOIN movement_costs c ON c.movement_id = m.id LEFT JOIN profiles pr ON pr.id = m.user_id
       WHERE m.branch_id = ? AND m.product_id = ? AND m.deleted_at IS NULL
       ORDER BY m.occurred_at, m.created_at, m.id`
    )
    .all(branchId, q.productId) as {
    id: string
    occurred_at: string
    type: MovementType
    qty_base: number
    reason: string | null
    ref_type: string | null
    ref_id: string | null
    lot_id: string
    lot_code: string
    expiry_date: string
    user_name: string | null
    unit_cost: number | null
  }[]
  // El costo promedio se calcula sobre TODO el producto (no por lote), en orden cronológico.
  const avg = new AverageCost()
  let balance = 0
  let opening = 0
  let openingValue: number | null = null
  let hadOpening = false
  const out: KardexRow[] = []
  const lotMap = new Map<string, { lotId: string; lotCode: string; expiryDate: string }>()
  for (const r of rows) {
    if (!lotMap.has(r.lot_id)) lotMap.set(r.lot_id, { lotId: r.lot_id, lotCode: r.lot_code, expiryDate: r.expiry_date })
    const cost = avg.apply(r.qty_base, r.unit_cost)
    const inLot = !q.lotId || r.lot_id === q.lotId
    const before = fromIso !== null && r.occurred_at < fromIso
    const after = toIso !== null && r.occurred_at >= toIso
    if (inLot) balance += r.qty_base
    if (before) {
      opening = balance
      hadOpening = true
      openingValue = q.lotId ? null : avg.valueCents()
      continue
    }
    if (after || !inLot) continue
    const row: KardexRow = {
      id: r.id,
      occurredAt: r.occurred_at,
      type: r.type,
      typeLabel: MOVEMENT_TYPES[r.type] ?? r.type,
      lotCode: r.lot_code,
      expiryDate: r.expiry_date,
      qtyIn: r.qty_base > 0 ? r.qty_base : 0,
      qtyOut: r.qty_base < 0 ? -r.qty_base : 0,
      balance,
      reason: r.reason,
      userName: r.user_name,
      ref: r.ref_type ? `${r.ref_type}${r.ref_id ? ` ${r.ref_id.slice(0, 8)}` : ''}` : null
    }
    if (withCosts) {
      row.unitCostMicro = cost
      row.avgCostMicro = avg.avg
      // Con filtro por lote solo tiene sentido el costo unitario; el valorizado es del producto.
      row.valueCents = q.lotId ? null : avg.valueCents()
    }
    out.push(row)
  }
  return {
    productId: q.productId,
    productName: p.name,
    baseUnitName: p.base_unit_name,
    lotId: q.lotId,
    from: q.from,
    to: q.to,
    lots: [...lotMap.values()].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.lotCode.localeCompare(b.lotCode)),
    openingBalance: opening,
    ...(withCosts ? { openingValueCents: q.lotId ? null : hadOpening ? openingValue : fromIso ? 0 : null } : {}),
    rows: out,
    withCosts
  }
}

// ---------- Toma de inventario físico ----------




function scopeLabel(db: Db, scope: CountScope): string {
  const parts: string[] = []
  if (scope.categoryId) {
    const c = db.$client.prepare('SELECT name FROM categories WHERE id = ?').get(scope.categoryId) as { name: string } | undefined
    parts.push(`Categoría ${c?.name ?? '?'}`)
  }
  if (scope.shelfLocation) parts.push(`Ubicación ${scope.shelfLocation}`)
  return parts.length ? parts.join(' · ') : 'Todo el inventario'
}

export function startCount(db: Db, session: Session, scope: CountScope, now = Date.now()): string {
  const at = new Date(now).toISOString()
  return db.$client.transaction(() => {
    const open = db.$client.prepare("SELECT id FROM stock_counts WHERE branch_id = ? AND status = 'en_curso' AND deleted_at IS NULL").get(session.branchId)
    if (open) throw new AppError('REGLA_NEGOCIO', 'Ya hay una toma de inventario en curso. Confírmela o cancélela primero.')
    const id = newId()
    db.$client
      .prepare(
        `INSERT INTO stock_counts (id, branch_id, created_at, updated_at, status, scope, started_by, started_at)
         VALUES (?, ?, ?, ?, 'en_curso', ?, ?, ?)`
      )
      .run(id, session.branchId, at, at, JSON.stringify({ ...scope, label: scopeLabel(db, scope) }), session.userId, at)
    const lots = db.$client
      .prepare(
        `SELECT l.id AS lot_id, l.product_id, COALESCE(b.qty_base, 0) AS qty
         FROM lots l JOIN products p ON p.id = l.product_id
         LEFT JOIN stock_balances b ON b.lot_id = l.id AND b.branch_id = @branch
         WHERE p.deleted_at IS NULL AND l.deleted_at IS NULL
           AND (@category IS NULL OR p.category_id = @category)
           AND (@shelf IS NULL OR p.shelf_location = @shelf COLLATE NOCASE)
           AND (COALESCE(b.qty_base, 0) <> 0 OR (@includeZero = 1 AND p.active = 1))
         ORDER BY p.shelf_location, p.name, l.expiry_date`
      )
      .all({ branch: session.branchId, category: scope.categoryId, shelf: scope.shelfLocation, includeZero: scope.includeZero ? 1 : 0 }) as {
      lot_id: string
      product_id: string
      qty: number
    }[]
    if (lots.length === 0) throw new AppError('REGLA_NEGOCIO', 'No hay lotes para contar con ese filtro.')
    const ins = db.$client.prepare(
      `INSERT INTO stock_count_items (id, branch_id, created_at, updated_at, count_id, product_id, lot_id, expected_base)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const l of lots) ins.run(newId(), session.branchId, at, at, id, l.product_id, l.lot_id, l.qty)
    writeAudit(db, { userId: session.userId, action: 'toma_fisica.iniciar', entity: 'stock_counts', entityId: id, after: { ...scope, items: lots.length }, at })
    return id
  })()
}

function summaryOf(db: Db, row: { id: string; status: string; scope: string | null; started_at: string; starter: string; confirmed_at: string | null }): CountSummary {
  const stats = db.$client
    .prepare(
      `SELECT COUNT(*) AS items, COUNT(counted_base) AS counted,
              SUM(CASE WHEN counted_base IS NOT NULL AND counted_base <> expected_base THEN 1 ELSE 0 END) AS differences
       FROM stock_count_items WHERE count_id = ? AND deleted_at IS NULL`
    )
    .get(row.id) as { items: number; counted: number; differences: number | null }
  let label = 'Todo el inventario'
  try {
    label = (JSON.parse(row.scope ?? '{}') as { label?: string }).label ?? label
  } catch {
    /* alcance antiguo */
  }
  return {
    id: row.id,
    status: row.status as CountSummary['status'],
    scopeLabel: label,
    startedAt: row.started_at,
    startedBy: row.starter,
    confirmedAt: row.confirmed_at,
    items: stats.items,
    counted: stats.counted,
    differences: stats.differences ?? 0
  }
}

const COUNT_SELECT = `SELECT c.id, c.status, c.scope, c.started_at, pr.full_name AS starter, c.confirmed_at
  FROM stock_counts c JOIN profiles pr ON pr.id = c.started_by WHERE c.deleted_at IS NULL`

export function listCounts(db: Db, branchId: string): CountSummary[] {
  const rows = db.$client.prepare(`${COUNT_SELECT} AND c.branch_id = ? ORDER BY c.started_at DESC LIMIT 50`).all(branchId) as Parameters<typeof summaryOf>[1][]
  return rows.map((r) => summaryOf(db, r))
}

export function getCount(db: Db, branchId: string, id: string): CountDetail {
  const row = db.$client.prepare(`${COUNT_SELECT} AND c.id = ? AND c.branch_id = ?`).get(id, branchId) as Parameters<typeof summaryOf>[1] | undefined
  if (!row) throw new AppError('NO_ENCONTRADO', 'La toma de inventario no existe.')
  const items = db.$client
    .prepare(
      `SELECT i.id, i.product_id AS productId, p.name AS productName, p.base_unit_name AS baseUnitName, p.shelf_location AS shelfLocation,
              i.lot_id AS lotId, l.lot_code AS lotCode, l.expiry_date AS expiryDate,
              CASE WHEN i.counted_base IS NULL AND c.status = 'en_curso'
                   THEN COALESCE((SELECT b.qty_base FROM stock_balances b WHERE b.branch_id = i.branch_id AND b.lot_id = i.lot_id), 0)
                   ELSE i.expected_base END AS expectedBase,
              i.counted_base AS countedBase, i.difference_base AS differenceBase,
              (c.status = 'en_curso' AND EXISTS (SELECT 1 FROM inventory_movements m
                 WHERE m.lot_id = i.lot_id AND m.branch_id = i.branch_id
                   AND m.created_at > CASE WHEN i.counted_base IS NULL THEN c.started_at ELSE i.updated_at END)) AS movedSince
       FROM stock_count_items i JOIN stock_counts c ON c.id = i.count_id JOIN products p ON p.id = i.product_id JOIN lots l ON l.id = i.lot_id
       WHERE i.count_id = ? AND i.deleted_at IS NULL
       ORDER BY p.shelf_location, p.name, l.expiry_date`
    )
    .all(id) as (Omit<CountItem, 'movedSince'> & { movedSince: number })[]
  return {
    ...summaryOf(db, row),
    lines: items.map((i) => ({ ...i, differenceBase: i.countedBase === null ? null : i.countedBase - i.expectedBase, movedSince: i.movedSince === 1 }))
  }
}

function requireOpenCount(db: Db, branchId: string, countId: string): void {
  const c = db.$client.prepare('SELECT status FROM stock_counts WHERE id = ? AND branch_id = ? AND deleted_at IS NULL').get(countId, branchId) as
    | { status: string }
    | undefined
  if (!c) throw new AppError('NO_ENCONTRADO', 'La toma de inventario no existe.')
  if (c.status !== 'en_curso') throw new AppError('REGLA_NEGOCIO', 'La toma de inventario ya fue cerrada.')
}

export function setCounted(db: Db, session: Session, countId: string, itemId: string, countedBase: number | null, at = new Date().toISOString()): void {
  db.$client.transaction(() => {
    requireOpenCount(db, session.branchId, countId)
    const item = db.$client
      .prepare('SELECT lot_id FROM stock_count_items WHERE id = ? AND count_id = ? AND deleted_at IS NULL')
      .get(itemId, countId) as { lot_id: string } | undefined
    if (!item) throw new AppError('NO_ENCONTRADO', 'El ítem no pertenece a esta toma.')
    if (countedBase === null) {
      db.$client
        .prepare('UPDATE stock_count_items SET counted_base = NULL, difference_base = NULL, updated_at = ?, synced_at = NULL WHERE id = ?')
        .run(at, itemId)
      return
    }
    // Lo contado refleja el estante en este momento: se compara con el saldo del sistema AHORA
    // (ya incluye las ventas hechas desde que se generó la lista).
    const expected = lotBalance(db, session.branchId, item.lot_id)
    db.$client
      .prepare('UPDATE stock_count_items SET expected_base = ?, counted_base = ?, difference_base = ?, updated_at = ?, synced_at = NULL WHERE id = ?')
      .run(expected, countedBase, countedBase - expected, at, itemId)
  })()
}

/** Agrega a la toma un lote encontrado en el estante que no estaba en la lista (esperado = saldo actual). */
export function addCountLot(
  db: Db,
  session: Session,
  countId: string,
  productId: string,
  lotCode: string,
  expiryDate: string,
  at = new Date().toISOString()
): string {
  return db.$client.transaction(() => {
    requireOpenCount(db, session.branchId, countId)
    requireProduct(db, productId)
    const lotId = ensureLot(db, productId, lotCode, expiryDate, at)
    const exists = db.$client.prepare('SELECT id FROM stock_count_items WHERE count_id = ? AND lot_id = ?').get(countId, lotId) as
      | { id: string }
      | undefined
    if (exists) return exists.id
    const id = newId()
    db.$client
      .prepare(
        `INSERT INTO stock_count_items (id, branch_id, created_at, updated_at, count_id, product_id, lot_id, expected_base)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, session.branchId, at, at, countId, productId, lotId, lotBalance(db, session.branchId, lotId))
    return id
  })()
}

/** Lo que se aprueba al confirmar: los ítems contados con su cantidad. */
export function countApprovalData(db: Db, countId: string) {
  const items = db.$client
    .prepare(
      `SELECT id AS itemId, counted_base AS countedBase, expected_base AS expectedBase FROM stock_count_items
       WHERE count_id = ? AND counted_base IS NOT NULL AND deleted_at IS NULL`
    )
    .all(countId) as { itemId: string; countedBase: number; expectedBase: number }[]
  return countApprovalPayload(countId, items)
}

/**
 * Confirma la toma: por cada lote contado con diferencia (contado − esperado al generar la lista)
 * registra un movimiento "toma_fisica". Los ítems sin contar no se ajustan.
 */
export function confirmCount(db: Db, session: Session, countId: string, approvalId: string, now = Date.now()): { adjustments: number } {
  const at = new Date(now).toISOString()
  return db.$client.transaction(() => {
    requireOpenCount(db, session.branchId, countId)
    const approval = consumeApproval(
      db,
      { approvalId, action: 'inventario.toma_fisica', payload: countApprovalData(db, countId), requestedBy: session.userId, consumedRef: `stock_count:${countId}` },
      now
    )
    const items = db.$client
      .prepare(
        `SELECT id, product_id, lot_id, expected_base, counted_base FROM stock_count_items
         WHERE count_id = ? AND counted_base IS NOT NULL AND counted_base <> expected_base AND deleted_at IS NULL`
      )
      .all(countId) as { id: string; product_id: string; lot_id: string; expected_base: number; counted_base: number }[]
    for (const i of items) {
      const diff = i.counted_base - i.expected_base
      try {
        postMovement(db, {
          branchId: session.branchId,
          productId: i.product_id,
          lotId: i.lot_id,
          type: 'toma_fisica',
          qtyBase: diff,
          unitCostMicro: null,
          userId: session.userId,
          terminalId: session.terminalId,
          approvalId,
          reason: 'Diferencia de toma de inventario',
          refType: 'stock_count',
          refId: countId,
          at
        })
      } catch (err) {
        if (err instanceof AppError && err.code === 'REGLA_NEGOCIO') {
          const lot = db.$client.prepare('SELECT l.lot_code, p.name FROM lots l JOIN products p ON p.id = l.product_id WHERE l.id = ?').get(i.lot_id) as {
            lot_code: string
            name: string
          }
          throw new AppError('REGLA_NEGOCIO', `El lote ${lot.lot_code} de ${lot.name} se vendió durante la toma: vuelva a contarlo.`)
        }
        throw err
      }
    }
    db.$client
      .prepare(
        `UPDATE stock_counts SET status = 'confirmada', confirmed_by = ?, confirmed_at = ?, approval_id = ?, updated_at = ?, synced_at = NULL
         WHERE id = ?`
      )
      .run(session.userId, at, approvalId, at, countId)
    writeAudit(db, {
      userId: session.userId,
      action: 'toma_fisica.confirmar',
      entity: 'stock_counts',
      entityId: countId,
      after: { adjustments: items.length, approverId: approval.approverId, approvalStatus: approval.status },
      at
    })
    return { adjustments: items.length }
  })()
}

export function cancelCount(db: Db, session: Session, countId: string, at = new Date().toISOString()): void {
  db.$client.transaction(() => {
    requireOpenCount(db, session.branchId, countId)
    db.$client.prepare("UPDATE stock_counts SET status = 'cancelada', updated_at = ?, synced_at = NULL WHERE id = ?").run(at, countId)
    writeAudit(db, { userId: session.userId, action: 'toma_fisica.cancelar', entity: 'stock_counts', entityId: countId, at })
  })()
}
