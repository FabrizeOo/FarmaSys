import type { Db } from '../../db/client'
import { AppError } from '@shared/errors'
import { lotIdFor, newId, normalizeLotCode } from '@shared/ids'
import { addDays, isExpired, isValidIsoDate } from '@shared/dates'
import type { LotStock, MovementType } from '@shared/inventory'

/**
 * Libro mayor de inventario (kardex). Reglas:
 *  - Los movimientos solo se insertan (los triggers de la base impiden editarlos o borrarlos).
 *  - El stock se deriva de los movimientos; stock_balances es un caché por (sucursal, lote)
 *    que se actualiza en la MISMA transacción y se puede recalcular.
 *  - Toda función que escribe debe llamarse dentro de una transacción del llamador.
 */

export interface MovementInput {
  branchId: string
  productId: string
  lotId: string
  type: MovementType
  /** Id del movimiento (opcional): permite ligarlo antes de insertar, p. ej. a una aprobación. */
  id?: string
  /** Positivo = entrada, negativo = salida (unidad base). */
  qtyBase: number
  /**
   * Costo por unidad base en micro-céntimos. En entradas con costo conocido (compra, inventario
   * inicial) se usa este valor; si es null, el movimiento se valoriza al costo promedio vigente.
   */
  unitCostMicro: number | null
  userId: string | null
  terminalId: string | null
  approvalId?: string | null
  reason?: string | null
  refType?: string | null
  refId?: string | null
  opId?: string | null
  at: string
  /** Solo la sincronización (fase 10) puede dejar un lote en negativo: genera una discrepancia. */
  allowNegative?: boolean
}

export interface PostedMovement {
  id: string
  lotBalance: number
  unitCostMicro: number | null
}

/** Crea el lote si no existe (identidad global determinística) y devuelve su id. */
export function ensureLot(db: Db, productId: string, lotCode: string, expiryDate: string, at: string): string {
  if (!isValidIsoDate(expiryDate)) throw new AppError('VALIDACION', 'Fecha de vencimiento inválida.')
  const code = lotCode.trim()
  const id = lotIdFor(productId, code, expiryDate)
  db.$client
    .prepare(
      `INSERT INTO lots (id, branch_id, created_at, updated_at, product_id, lot_code, lot_code_norm, expiry_date)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
    )
    .run(id, at, at, productId, code, normalizeLotCode(code), expiryDate)
  return id
}

export function lotBalance(db: Db, branchId: string, lotId: string): number {
  const row = db.$client.prepare('SELECT qty_base FROM stock_balances WHERE branch_id = ? AND lot_id = ?').get(branchId, lotId) as
    | { qty_base: number }
    | undefined
  return row?.qty_base ?? 0
}

/** Inserta un movimiento + su costo y actualiza el saldo cacheado. */
export function postMovement(db: Db, m: MovementInput): PostedMovement {
  if (!Number.isSafeInteger(m.qtyBase) || m.qtyBase === 0) throw new AppError('VALIDACION', 'Cantidad inválida.')
  const sql = db.$client
  const lot = sql.prepare('SELECT product_id FROM lots WHERE id = ? AND deleted_at IS NULL').get(m.lotId) as
    | { product_id: string }
    | undefined
  if (!lot || lot.product_id !== m.productId) throw new AppError('NO_ENCONTRADO', 'El lote no corresponde al producto.')

  const balanceRow = sql
    .prepare(
      `INSERT INTO stock_balances (branch_id, lot_id, product_id, qty_base, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(branch_id, lot_id) DO UPDATE SET qty_base = qty_base + excluded.qty_base, updated_at = excluded.updated_at
       RETURNING qty_base`
    )
    .get(m.branchId, m.lotId, m.productId, m.qtyBase, m.at) as { qty_base: number }
  if (balanceRow.qty_base < 0 && !m.allowNegative) {
    const available = balanceRow.qty_base - m.qtyBase
    throw new AppError('REGLA_NEGOCIO', `Stock insuficiente en el lote: hay ${available} y se intenta retirar ${-m.qtyBase}.`)
  }

  // Las salidas y las entradas sin costo propio se valorizan al promedio vigente (antes de este movimiento).
  // Excepción: la devolución a proveedor sale al costo original de la compra (revierte su efecto en el promedio).
  const ownCost = m.unitCostMicro !== null && (m.qtyBase > 0 || m.type === 'devolucion_proveedor')
  const unitCost = ownCost ? m.unitCostMicro : averageCostMicro(db, m.branchId, m.productId)
  const id = m.id ?? newId()
  sql
    .prepare(
      `INSERT INTO inventory_movements (id, branch_id, created_at, updated_at, product_id, lot_id, type, qty_base, op_id,
         ref_type, ref_id, reason, user_id, approval_id, terminal_id, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      m.branchId,
      m.at,
      m.at,
      m.productId,
      m.lotId,
      m.type,
      m.qtyBase,
      m.opId ?? null,
      m.refType ?? null,
      m.refId ?? null,
      m.reason ?? null,
      m.userId,
      m.approvalId ?? null,
      m.terminalId,
      m.at
    )
  sql
    .prepare(
      `INSERT INTO movement_costs (id, branch_id, created_at, updated_at, movement_id, unit_cost_micro_provisional)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(newId(), m.branchId, m.at, m.at, id, unitCost)
  return { id, lotBalance: balanceRow.qty_base, unitCostMicro: unitCost }
}

interface ReplayRow {
  id: string
  qty_base: number
  unit_cost: number | null
}

/** Estado del costo promedio ponderado perpetuo. El valor se lleva en BigInt (micro-céntimos × cantidad). */
export class AverageCost {
  qty = 0
  value = 0n
  avg: number | null = null

  apply(qtyBase: number, unitCostMicro: number | null): number | null {
    if (qtyBase > 0) {
      const cost = unitCostMicro ?? this.avg
      const prevQty = this.qty
      this.qty += qtyBase
      // Sin costo propio ni promedio previo: costo desconocido (no es lo mismo que costo 0).
      if (cost === null) return null
      if (prevQty <= 0 || this.avg === null) {
        // Se parte de cero, de un saldo negativo o de unidades sin costo conocido:
        // el costo de la entrada fija el promedio (las unidades sin costo no lo inflan ni lo rebajan).
        this.value = this.qty > 0 ? BigInt(this.qty) * BigInt(cost) : 0n
        this.avg = cost
      } else {
        this.value += BigInt(qtyBase) * BigInt(cost)
        this.avg = divRoundBig(this.value, BigInt(this.qty))
      }
      return cost
    }
    // Salida: costo definitivo del servidor si existe; si no, el promedio vigente.
    let cost = unitCostMicro ?? this.avg
    // Si la salida agota exactamente el saldo, se le asigna todo el valor restante (sin residuo por redondeo).
    if (unitCostMicro == null && this.avg !== null && this.qty > 0 && this.qty + qtyBase === 0) {
      cost = divRoundBig(this.value, BigInt(-qtyBase))
    }
    this.qty += qtyBase
    // Se resta el costo efectivamente asignado a la salida: el valor se conserva (el kardex cuadra).
    if (this.qty <= 0) this.value = 0n
    else {
      this.value -= BigInt(-qtyBase) * BigInt(cost ?? 0)
      if (this.value < 0n) this.value = 0n
      // El promedio siempre es valor ÷ cantidad (coherente con el valorizado y con las entradas siguientes).
      if (this.avg !== null) this.avg = divRoundBig(this.value, BigInt(this.qty))
    }
    return cost
  }

  /** Saldo valorizado en céntimos; null si hay stock pero aún no se conoce ningún costo. */
  valueCents(): number | null {
    if (this.avg === null && this.qty > 0) return null
    return Number(divRoundBig(this.value, 10_000n))
  }
}

function divRoundBig(a: bigint, b: bigint): number {
  const q = a / b
  const r = a % b
  return Number(r * 2n >= b ? q + 1n : q)
}

/** Movimientos del producto en orden cronológico con el costo a usar al recorrerlos. */
export function replayRows(db: Db, branchId: string, productId: string): (ReplayRow & { occurred_at: string })[] {
  return db.$client
    .prepare(
      `SELECT m.id, m.qty_base, m.occurred_at, CASE WHEN m.qty_base > 0 OR m.type = 'devolucion_proveedor' THEN COALESCE(c.unit_cost_micro_final, c.unit_cost_micro_provisional) ELSE c.unit_cost_micro_final END AS unit_cost
       FROM inventory_movements m LEFT JOIN movement_costs c ON c.movement_id = m.id
       WHERE m.branch_id = ? AND m.product_id = ? AND m.deleted_at IS NULL
       ORDER BY m.occurred_at, m.created_at, m.id`
    )
    .all(branchId, productId) as (ReplayRow & { occurred_at: string })[]
}

/** Costo promedio vigente por unidad base (micro-céntimos) o null si nunca tuvo costo. */
export function averageCostMicro(db: Db, branchId: string, productId: string): number | null {
  const state = new AverageCost()
  for (const r of replayRows(db, branchId, productId)) state.apply(r.qty_base, r.unit_cost)
  return state.avg
}

/** Costo promedio de varios productos en una sola pasada por el kardex (listados). */
export function averageCostsMicro(db: Db, branchId: string, productIds: readonly string[]): Map<string, number | null> {
  const out = new Map<string, number | null>(productIds.map((id) => [id, null]))
  if (productIds.length === 0) return out
  const rows = db.$client
    .prepare(
      `SELECT m.product_id, m.qty_base, CASE WHEN m.qty_base > 0 OR m.type = 'devolucion_proveedor' THEN COALESCE(c.unit_cost_micro_final, c.unit_cost_micro_provisional) ELSE c.unit_cost_micro_final END AS unit_cost
       FROM inventory_movements m LEFT JOIN movement_costs c ON c.movement_id = m.id
       WHERE m.branch_id = ? AND m.deleted_at IS NULL AND m.product_id IN (SELECT value FROM json_each(?))
       ORDER BY m.product_id, m.occurred_at, m.created_at, m.id`
    )
    .all(branchId, JSON.stringify(productIds)) as { product_id: string; qty_base: number; unit_cost: number | null }[]
  let current: string | null = null
  let state = new AverageCost()
  for (const r of rows) {
    if (r.product_id !== current) {
      if (current !== null) out.set(current, state.avg)
      current = r.product_id
      state = new AverageCost()
    }
    state.apply(r.qty_base, r.unit_cost)
  }
  if (current !== null) out.set(current, state.avg)
  return out
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** Lotes del producto con saldo distinto de cero, del más próximo a vencer al más lejano. */
export function productLots(db: Db, branchId: string, productId: string, today: string, includeZero = false): LotStock[] {
  const rows = db.$client
    .prepare(
      `SELECT l.id, l.lot_code, l.expiry_date, COALESCE(b.qty_base, 0) AS qty
       FROM lots l LEFT JOIN stock_balances b ON b.lot_id = l.id AND b.branch_id = ?
       WHERE l.product_id = ? AND l.deleted_at IS NULL ${includeZero ? '' : 'AND COALESCE(b.qty_base, 0) <> 0'}
       ORDER BY l.expiry_date, l.lot_code_norm`
    )
    .all(branchId, productId) as { id: string; lot_code: string; expiry_date: string; qty: number }[]
  return rows.map((r) => ({
    lotId: r.id,
    lotCode: r.lot_code,
    expiryDate: r.expiry_date,
    qtyBase: r.qty,
    expired: isExpired(r.expiry_date, today),
    daysToExpiry: daysBetween(today, r.expiry_date)
  }))
}

export interface FefoAllocation {
  lotId: string
  lotCode: string
  expiryDate: string
  qtyBase: number
}

/**
 * Salida FEFO: toma primero el lote que vence antes. Los lotes vencidos (fecha de Lima) nunca
 * se asignan: un producto vencido queda bloqueado para la venta automáticamente.
 */
export function allocateFefo(db: Db, branchId: string, productId: string, qtyBase: number, today: string): FefoAllocation[] {
  if (!Number.isSafeInteger(qtyBase) || qtyBase <= 0) throw new AppError('VALIDACION', 'Cantidad inválida.')
  const lots = productLots(db, branchId, productId, today).filter((l) => !l.expired && l.qtyBase > 0)
  const out: FefoAllocation[] = []
  let pending = qtyBase
  for (const l of lots) {
    if (pending === 0) break
    const take = Math.min(pending, l.qtyBase)
    out.push({ lotId: l.lotId, lotCode: l.lotCode, expiryDate: l.expiryDate, qtyBase: take })
    pending -= take
  }
  if (pending > 0) {
    const available = qtyBase - pending
    throw new AppError('REGLA_NEGOCIO', `Stock vigente insuficiente: hay ${available} disponible(s) sin vencer y se piden ${qtyBase}.`)
  }
  return out
}

/** Recalcula el caché de saldos desde el kardex (reparación / tras sincronizar). */
export function rebuildStockBalances(db: Db, at = new Date().toISOString()): void {
  db.$client.transaction(() => {
    db.$client.prepare('DELETE FROM stock_balances').run()
    db.$client
      .prepare(
        `INSERT INTO stock_balances (branch_id, lot_id, product_id, qty_base, updated_at)
         SELECT branch_id, lot_id, product_id, SUM(qty_base), ? FROM inventory_movements
         WHERE deleted_at IS NULL AND branch_id IS NOT NULL GROUP BY branch_id, lot_id, product_id`
      )
      .run(at)
  })()
}

/** Fecha límite para "por vencer en N días". */
export function expiryHorizon(today: string, days: number): string {
  return addDays(today, days)
}
