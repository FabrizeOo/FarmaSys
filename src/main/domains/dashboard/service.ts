import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { addDays, limaDate } from '@shared/dates'
import { CASH_METHODS } from '@shared/cash'
import {
  NO_MOVEMENT_DAYS,
  type DailyPoint,
  type DashboardBranch,
  type DashboardData,
  type DashboardQuery,
  type HourPoint,
  type IdleProduct,
  type InventoryValue,
  type NamedAmount,
  type SalesFigures,
  type TopProduct
} from '@shared/dashboard'
import { averageCostsMicro } from '../inventory/ledger'
import { alertCounts } from '../inventory/service'
import { einvoiceSummary } from '../einvoice/queue'

/** Céntimos × 10 000 = micro-céntimos (unidad de los costos). */
const MICRO = 10_000

/**
 * Ventas válidas: comprobantes de venta (no notas de crédito) de la sucursal, no borrados y no anulados.
 * Una venta anulada desaparece de su día original (el dashboard muestra lo efectivamente vendido).
 */
const VALID_SALES = `
  SELECT s.* FROM sales s
  WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito'
    AND s.issue_date BETWEEN @from AND @to
    AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id AND v.deleted_at IS NULL)`

/** Costo total de la línea en micro-céntimos (definitivo si ya lo asignó el servidor) o NULL si no tiene. */
const LINE_COST = 'COALESCE(c.cost_micro_final, c.cost_micro_provisional)'

/** Micro-céntimos → céntimos con redondeo half away from zero (misma regla que money.ts), con signo. */
function microToCents(micro: number): number {
  const sign = micro < 0 ? -1 : 1
  const abs = Math.abs(micro)
  const q = Math.floor(abs / MICRO)
  return sign * (abs - q * MICRO >= MICRO / 2 ? q + 1 : q)
}

/** Utilidad = venta sin IGV − costo, calculada en micro-céntimos y redondeada UNA sola vez. */
function profitOf(baseCents: number, costMicro: number): number {
  return microToCents(baseCents * MICRO - costMicro)
}

function avg(total: number, n: number): number {
  return n === 0 ? 0 : Math.round(total / n)
}

/** Fechas consecutivas de `from` a `to`, inclusive. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

export function dashboardBranches(db: Db, session: Session): DashboardBranch[] {
  const rows = db.$client
    .prepare('SELECT id, name FROM branches WHERE deleted_at IS NULL ORDER BY is_main DESC, name')
    .all() as DashboardBranch[]
  return canSeeAllBranches(session) ? rows : rows.filter((b) => b.id === session.branchId)
}

/** Solo el administrador/dueño consulta sucursales distintas a la suya. */
function canSeeAllBranches(session: Session): boolean {
  return session.role === 'admin'
}

function resolveBranch(db: Db, session: Session, branchId: string | null): { id: string; name: string } {
  const id = branchId ?? session.branchId
  if (id !== session.branchId && !canSeeAllBranches(session)) {
    throw new AppError('SIN_PERMISO', 'Solo el administrador puede ver los indicadores de otras sucursales.')
  }
  const row = db.$client.prepare('SELECT id, name FROM branches WHERE id = ? AND deleted_at IS NULL').get(id) as { id: string; name: string } | undefined
  if (!row) throw new AppError('NO_ENCONTRADO', 'La sucursal no existe.')
  return row
}

interface Params {
  branch: string
  from: string
  to: string
}

function figures(db: Db, p: Params, withCosts: boolean): SalesFigures & { linesWithoutCost: number } {
  const sql = db.$client
  const s = sql.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS total FROM (${VALID_SALES})`).get(p) as { n: number; total: number }
  let profitCents: number | null = null
  let linesWithoutCost = 0
  if (withCosts) {
    const c = sql
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN ${LINE_COST} IS NOT NULL THEN i.base_cents END), 0) AS base,
                COALESCE(SUM(${LINE_COST}), 0) AS cost,
                COALESCE(SUM(CASE WHEN ${LINE_COST} IS NULL THEN 1 ELSE 0 END), 0) AS missing
         FROM (${VALID_SALES}) s JOIN sale_items i ON i.sale_id = s.id AND i.deleted_at IS NULL
         LEFT JOIN sale_item_costs c ON c.sale_item_id = i.id AND c.deleted_at IS NULL`
      )
      .get(p) as { base: number; cost: number; missing: number }
    profitCents = profitOf(c.base, c.cost)
    linesWithoutCost = c.missing
  }
  return { salesCents: s.total, count: s.n, avgTicketCents: avg(s.total, s.n), profitCents, linesWithoutCost }
}

function daily(db: Db, p: Params, withCosts: boolean): DailyPoint[] {
  const sql = db.$client
  const sales = new Map(
    (
      sql
        .prepare(`SELECT issue_date AS d, COUNT(*) AS n, SUM(total_cents) AS total FROM (${VALID_SALES}) GROUP BY issue_date`)
        .all(p) as { d: string; n: number; total: number }[]
    ).map((r) => [r.d, r])
  )
  const profit = new Map<string, number>()
  if (withCosts) {
    const rows = sql
      .prepare(
        `SELECT s.issue_date AS d, COALESCE(SUM(CASE WHEN ${LINE_COST} IS NOT NULL THEN i.base_cents END), 0) AS base, COALESCE(SUM(${LINE_COST}), 0) AS cost
         FROM (${VALID_SALES}) s JOIN sale_items i ON i.sale_id = s.id AND i.deleted_at IS NULL
         LEFT JOIN sale_item_costs c ON c.sale_item_id = i.id AND c.deleted_at IS NULL
         GROUP BY s.issue_date`
      )
      .all(p) as { d: string; base: number; cost: number }[]
    for (const r of rows) profit.set(r.d, profitOf(r.base, r.cost))
  }
  return datesBetween(p.from, p.to).map((date) => ({
    date,
    salesCents: sales.get(date)?.total ?? 0,
    count: sales.get(date)?.n ?? 0,
    profitCents: withCosts ? (profit.get(date) ?? 0) : null
  }))
}

/** Perú no tiene horario de verano: hora de Lima = hora UTC − 5. */
function hourly(db: Db, p: Params): HourPoint[] {
  const rows = db.$client
    .prepare(
      `SELECT (CAST(substr(issued_at, 12, 2) AS INTEGER) + 19) % 24 AS h, COUNT(*) AS n, SUM(total_cents) AS total
       FROM (${VALID_SALES}) GROUP BY h`
    )
    .all(p) as { h: number; n: number; total: number }[]
  return Array.from({ length: 24 }, (_, hour) => {
    const r = rows.find((x) => x.h === hour)
    return { hour, salesCents: r?.total ?? 0, count: r?.n ?? 0 }
  })
}

function byMethod(db: Db, p: Params): DashboardData['byMethod'] {
  const rows = db.$client
    .prepare(
      `SELECT pay.method, COUNT(DISTINCT pay.sale_id) AS n, SUM(pay.amount_cents) AS total
       FROM (${VALID_SALES}) s JOIN sale_payments pay ON pay.sale_id = s.id AND pay.deleted_at IS NULL
       GROUP BY pay.method`
    )
    .all(p) as { method: string; n: number; total: number }[]
  return CASH_METHODS.map((method) => {
    const r = rows.find((x) => x.method === method)
    return { method, salesCents: r?.total ?? 0, count: r?.n ?? 0 }
  })
}

function byCategory(db: Db, p: Params): NamedAmount[] {
  return db.$client
    .prepare(
      `SELECT COALESCE(cat.name, 'Sin categoría') AS label, SUM(i.total_cents) AS salesCents, COUNT(DISTINCT s.id) AS count
       FROM (${VALID_SALES}) s JOIN sale_items i ON i.sale_id = s.id AND i.deleted_at IS NULL
       JOIN products pr ON pr.id = i.product_id LEFT JOIN categories cat ON cat.id = pr.category_id
       GROUP BY label ORDER BY salesCents DESC, label`
    )
    .all(p) as NamedAmount[]
}

function byUser(db: Db, p: Params): NamedAmount[] {
  return db.$client
    .prepare(
      `SELECT pf.full_name AS label, SUM(s.total_cents) AS salesCents, COUNT(*) AS count
       FROM (${VALID_SALES}) s JOIN profiles pf ON pf.id = s.user_id
       GROUP BY s.user_id ORDER BY salesCents DESC, label`
    )
    .all(p) as NamedAmount[]
}

function topProducts(db: Db, p: Params, withCosts: boolean): { byQty: TopProduct[]; byProfit: TopProduct[] | null } {
  const rows = db.$client
    .prepare(
      `SELECT i.product_id AS productId, pr.name, pr.base_unit_name AS baseUnitName, SUM(i.qty_base) AS qtyBase, SUM(i.total_cents) AS salesCents,
              COALESCE(SUM(CASE WHEN ${LINE_COST} IS NOT NULL THEN i.base_cents END), 0) AS base, COALESCE(SUM(${LINE_COST}), 0) AS cost,
              SUM(CASE WHEN ${LINE_COST} IS NOT NULL THEN 1 ELSE 0 END) AS costed
       FROM (${VALID_SALES}) s JOIN sale_items i ON i.sale_id = s.id AND i.deleted_at IS NULL
       JOIN products pr ON pr.id = i.product_id
       LEFT JOIN sale_item_costs c ON c.sale_item_id = i.id AND c.deleted_at IS NULL
       GROUP BY i.product_id`
    )
    .all(p) as (Omit<TopProduct, 'profitCents'> & { base: number; cost: number; costed: number })[]
  const items = rows.map((r) => ({
    product: {
      productId: r.productId,
      name: r.name,
      baseUnitName: r.baseUnitName,
      qtyBase: r.qtyBase,
      salesCents: r.salesCents,
      profitCents: withCosts ? profitOf(r.base, r.cost) : null
    },
    costed: r.costed > 0
  }))
  const byQty = [...items]
    .sort((a, b) => b.product.qtyBase - a.product.qtyBase || b.product.salesCents - a.product.salesCents || a.product.name.localeCompare(b.product.name))
    .slice(0, 10)
    .map((x) => x.product)
  const byProfit = withCosts
    ? items
        .filter((x) => x.costed)
        .sort((a, b) => b.product.profitCents! - a.product.profitCents! || a.product.name.localeCompare(b.product.name))
        .slice(0, 10)
        .map((x) => x.product)
    : null
  return { byQty, byProfit }
}

interface StockRow {
  product_id: string
  name: string
  base_unit_name: string
  vigente: number
  vencido: number
}

function stockByProduct(db: Db, branch: string, today: string): StockRow[] {
  return db.$client
    .prepare(
      `SELECT b.product_id, pr.name, pr.base_unit_name,
              SUM(CASE WHEN l.expiry_date >= @today THEN b.qty_base ELSE 0 END) AS vigente,
              SUM(CASE WHEN l.expiry_date < @today THEN b.qty_base ELSE 0 END) AS vencido
       FROM stock_balances b JOIN lots l ON l.id = b.lot_id JOIN products pr ON pr.id = b.product_id
       WHERE b.branch_id = @branch AND b.qty_base > 0 AND pr.deleted_at IS NULL
       GROUP BY b.product_id`
    )
    .all({ branch, today }) as StockRow[]
}

/** Precio de venta por unidad base: la unidad base si existe; si no, la de menor factor. Devuelve [precio, factor]. */
function basePrices(db: Db, productIds: string[]): Map<string, { priceCents: number; factor: number }> {
  const rows = db.$client
    .prepare(
      `SELECT product_id, price_cents, factor FROM product_units
       WHERE deleted_at IS NULL AND active = 1 AND factor > 0 AND product_id IN (SELECT value FROM json_each(?))
       ORDER BY product_id, is_base DESC, factor, sort_order`
    )
    .all(JSON.stringify(productIds)) as { product_id: string; price_cents: number; factor: number }[]
  const out = new Map<string, { priceCents: number; factor: number }>()
  for (const r of rows) if (!out.has(r.product_id)) out.set(r.product_id, { priceCents: r.price_cents, factor: r.factor })
  return out
}

function inventoryValue(stock: StockRow[], costs: Map<string, number | null>, prices: Map<string, { priceCents: number; factor: number }>, withCosts: boolean): InventoryValue {
  let costMicro = 0
  let expiredMicro = 0
  let price = 0
  let withoutCost = 0
  for (const r of stock) {
    const c = costs.get(r.product_id) ?? null
    if (c === null) withoutCost++
    else {
      costMicro += r.vigente * c
      expiredMicro += r.vencido * c
    }
    const pr = prices.get(r.product_id)
    if (pr) price += Math.round((r.vigente * pr.priceCents) / pr.factor)
  }
  return {
    costCents: withCosts ? microToCents(costMicro) : null,
    priceCents: price,
    expiredCostCents: withCosts ? microToCents(expiredMicro) : null,
    productsWithoutCost: withoutCost
  }
}

/**
 * Productos con stock que no se vendieron en los últimos 90 días (hasta `to`). No cuenta los que entraron
 * por primera vez dentro de esa ventana: son nuevos, no "sin movimiento".
 */
function idleProducts(db: Db, branch: string, to: string, stock: StockRow[], costs: Map<string, number | null>, withCosts: boolean): { list: IdleProduct[]; total: number } {
  const since = addDays(to, -(NO_MOVEMENT_DAYS - 1))
  // Medianoche de Lima de `since` en UTC (Lima = UTC−5).
  const sinceUtc = `${since}T05:00:00.000Z`
  const rows = db.$client
    .prepare(
      `SELECT pr.id,
              (SELECT MAX(s.issue_date) FROM sale_items i JOIN sales s ON s.id = i.sale_id
                 WHERE i.product_id = pr.id AND s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito' AND s.issue_date <= @to
                   AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id AND v.deleted_at IS NULL)) AS last_sale,
              (SELECT MIN(m.occurred_at) FROM inventory_movements m WHERE m.product_id = pr.id AND m.branch_id = @branch AND m.qty_base > 0 AND m.deleted_at IS NULL) AS first_in
       FROM products pr WHERE pr.id IN (SELECT value FROM json_each(@ids))`
    )
    .all({ branch, to, ids: JSON.stringify(stock.map((r) => r.product_id)) }) as { id: string; last_sale: string | null; first_in: string | null }[]
  const info = new Map(rows.map((r) => [r.id, r]))
  const idle: IdleProduct[] = []
  for (const r of stock) {
    const qty = r.vigente + r.vencido
    if (qty <= 0) continue
    const i = info.get(r.product_id)
    if (!i || (i.last_sale !== null && i.last_sale >= since)) continue
    if (i.first_in !== null && i.first_in >= sinceUtc) continue
    const c = costs.get(r.product_id) ?? null
    idle.push({
      productId: r.product_id,
      name: r.name,
      baseUnitName: r.base_unit_name,
      qtyBase: qty,
      lastSaleDate: i.last_sale,
      costCents: withCosts && c !== null ? microToCents(qty * c) : null
    })
  }
  idle.sort((a, b) => (b.costCents ?? 0) - (a.costCents ?? 0) || b.qtyBase - a.qtyBase || a.name.localeCompare(b.name))
  return { list: idle.slice(0, 50), total: idle.length }
}

let costCache = new WeakMap<Db, { key: string; costs: Map<string, number | null> }>()

/**
 * Huella del kardex de la sucursal: cambia con cualquier movimiento o costo nuevo, borrado o actualizado
 * (incluidos los costos definitivos que llegan al sincronizar).
 */
function ledgerFingerprint(db: Db, branch: string): string {
  const m = db.$client
    .prepare(
      `SELECT COUNT(*) AS n, MAX(rowid) AS r, MAX(updated_at) AS u, TOTAL(qty_base) AS q, COUNT(deleted_at) AS d
       FROM inventory_movements WHERE branch_id = ?`
    )
    .get(branch)
  // Sumas de los costos: detectan un costo cambiado aunque no se haya tocado updated_at.
  const c = db.$client
    .prepare(
      `SELECT COUNT(*) AS n, MAX(rowid) AS r, MAX(updated_at) AS u, TOTAL(unit_cost_micro_final) AS f, TOTAL(unit_cost_micro_provisional) AS p,
              COUNT(unit_cost_micro_final) AS nf, COUNT(deleted_at) AS d
       FROM movement_costs`
    )
    .get()
  return JSON.stringify([branch, m, c])
}

function cachedAverageCosts(db: Db, branch: string, ids: string[]): Map<string, number | null> {
  const key = `${ledgerFingerprint(db, branch)}|${ids.join(',')}`
  const hit = costCache.get(db)
  if (hit?.key === key) return hit.costs
  const costs = averageCostsMicro(db, branch, ids)
  costCache.set(db, { key, costs })
  return costs
}

/** Solo para tests. */
export function clearDashboardCache(): void {
  costCache = new WeakMap()
}

function reviewQueueCount(db: Db, branch: string, reviewerId: string): number {
  return (
    db.$client
      .prepare(
        `SELECT COUNT(*) AS n FROM approvals a WHERE a.status = 'offline_sin_verificar' AND a.deleted_at IS NULL
           AND (a.branch_id = ? OR a.branch_id IS NULL) AND a.approver_id <> ?`
      )
      .get(branch, reviewerId) as { n: number }
  ).n
}

/**
 * Indicadores del panel. Todo se calcula en la PC (local-first) a partir de las ventas válidas.
 * Lo que depende de costos (utilidad, valor a costo) solo se envía si el usuario tiene `costos.ver`.
 */
export function dashboardData(db: Db, session: Session, q: DashboardQuery, now = Date.now()): DashboardData {
  const branch = resolveBranch(db, session, q.branchId)
  const withCosts = session.permissions.has('costos.ver')
  const today = limaDate(new Date(now))
  const day = (date: string) => {
    const { linesWithoutCost: _, ...f } = figures(db, { branch: branch.id, from: date, to: date }, withCosts)
    return { date, ...f }
  }
  const p: Params = { branch: branch.id, from: q.from, to: q.to }
  const { linesWithoutCost, ...range } = figures(db, p, withCosts)
  const top = topProducts(db, p, withCosts)

  const stock = stockByProduct(db, branch.id, today)
  const ids = stock.map((r) => r.product_id)
  // El costo promedio recorre el kardex completo: solo se calcula si el usuario ve costos, y se reutiliza mientras no cambie.
  const costs = withCosts ? cachedAverageCosts(db, branch.id, ids) : new Map<string, number | null>()
  const idle = idleProducts(db, branch.id, q.to, stock, costs, withCosts)
  const counts = alertCounts(db, branch.id, today)
  const ei = einvoiceSummary(db, branch.id, now)

  return {
    branchId: branch.id,
    branchName: branch.name,
    from: q.from,
    to: q.to,
    canSeeCosts: withCosts,
    today: day(q.to),
    yesterday: day(addDays(q.to, -1)),
    lastWeek: day(addDays(q.to, -7)),
    range,
    linesWithoutCost,
    daily: daily(db, p, withCosts),
    hourly: hourly(db, p),
    byMethod: byMethod(db, p),
    byCategory: byCategory(db, p),
    byUser: byUser(db, p),
    topByQty: top.byQty,
    topByProfit: top.byProfit,
    idle: idle.list,
    idleTotal: idle.total,
    inventory: inventoryValue(stock, costs, basePrices(db, ids), withCosts),
    alerts: {
      lowStock: counts.lowStock,
      expiring: counts.expiring,
      expired: counts.expired,
      einvoicePending: ei.pendiente + ei.incierto,
      einvoiceRejected: ei.rechazado,
      reviewQueue: session.permissions.has('revision.supervisar') ? reviewQueueCount(db, branch.id, session.userId) : null
    }
  }
}
