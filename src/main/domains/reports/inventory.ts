import type { ReportCell, ReportColumn, RowFlag } from '@shared/reports'
import { addDays } from '@shared/dates'
import { MOVEMENT_TYPES, type MovementType } from '@shared/inventory'
import { AppError } from '@shared/errors'
import { PURCHASE_ANNUL_MARK } from '@shared/purchases'
import { AverageCost, averageCostsMicro } from '../inventory/ledger'
import { getSetting } from '../../services/settings'
import { colIndex, limaDayEndUtc, moneySummary, viewerHas, limaDayStartUtc, microToCents, sumInt, totalsRow, type ReportContext } from './common'
import type { BuiltReport } from './sales'

const PURCHASE_DOC_TYPES: Record<string, string> = { factura: 'Factura', boleta: 'Boleta', guia: 'Guía de remisión', nota_credito: 'Nota de crédito' }

// ---------- Compras por proveedor ----------

interface PurchaseRow {
  supplier_id: string
  ruc: string
  business_name: string
  issue_date: string
  doc_type: string
  doc_series: string | null
  doc_number: string
  payment_condition: string
  due_date: string | null
  subtotal_cents: number
  igv_cents: number
  total_cents: number
  status: string
  balance: number | null
}

export function purchasesBySupplier(ctx: ReportContext): BuiltReport {
  const filters: BuiltReport['filters'] = []
  let supplierSql = ''
  if (ctx.q.supplierId) {
    const s = ctx.db.$client.prepare('SELECT business_name FROM suppliers WHERE id = ?').get(ctx.q.supplierId) as { business_name: string } | undefined
    if (!s) throw new AppError('NO_ENCONTRADO', 'El proveedor elegido no existe.')
    filters.push({ label: 'Proveedor', value: s.business_name })
    supplierSql = ' AND p.supplier_id = @supplier'
  }
  const rows = ctx.db.$client
    .prepare(
      `SELECT sp.id AS supplier_id, sp.ruc, sp.business_name, p.issue_date, p.doc_type, p.doc_series, p.doc_number, p.payment_condition, p.due_date,
              p.subtotal_cents, p.igv_cents, p.total_cents, p.status,
              (SELECT pa.total_cents - COALESCE((SELECT SUM(pp.amount_cents) FROM payable_payments pp WHERE pp.payable_id = pa.id AND pp.deleted_at IS NULL), 0)
                 FROM payables pa WHERE pa.purchase_id = p.id AND pa.deleted_at IS NULL) AS balance
       FROM purchases p JOIN suppliers sp ON sp.id = p.supplier_id
       WHERE p.branch_id = @branch AND p.deleted_at IS NULL AND p.status IN ('confirmada', 'anulada')
         AND p.issue_date BETWEEN @from AND @to${supplierSql}
       ORDER BY p.issue_date, sp.business_name, p.doc_number`
    )
    .all({ branch: ctx.branch.id, from: ctx.q.from, to: ctx.q.to, supplier: ctx.q.supplierId }) as PurchaseRow[]
  const money = ctx.withCosts
  // El saldo con proveedores exige además el permiso de cuentas por pagar (igual que Compras → Proveedores).
  const balances = money && viewerHas(ctx.viewer, 'cuentas_pagar.gestionar')

  // Resumen por proveedor (solo compras confirmadas)
  const bySupplier = new Map<string, { ruc: string; name: string; n: number; subtotal: number; igv: number; total: number; balance: number; voided: number }>()
  for (const r of rows) {
    const s = bySupplier.get(r.supplier_id) ?? { ruc: r.ruc, name: r.business_name, n: 0, subtotal: 0, igv: 0, total: 0, balance: 0, voided: 0 }
    if (r.status === 'anulada') s.voided++
    else {
      s.n++
      s.subtotal += r.subtotal_cents
      s.igv += r.igv_cents
      s.total += r.total_cents
      s.balance += Math.max(0, r.balance ?? 0)
    }
    bySupplier.set(r.supplier_id, s)
  }
  const sumCols: ReportColumn[] = [
    { header: 'RUC', type: 'code', width: 13 },
    { header: 'Proveedor', type: 'text', width: 34 },
    { header: 'N.° compras', type: 'int', width: 11 },
    { header: 'Anuladas', type: 'int', width: 10 }
  ]
  if (money) {
    sumCols.push(
      { header: 'Subtotal', type: 'money', width: 14 },
      { header: 'IGV', type: 'money', width: 13 },
      { header: 'Total', type: 'money', width: 14 }
    )
    if (balances) sumCols.push({ header: 'Saldo por pagar', type: 'money', width: 15 })
  }
  const sumRows: ReportCell[][] = [...bySupplier.values()]
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .map((s): ReportCell[] => [s.ruc, s.name, s.n, s.voided, ...(money ? [s.subtotal, s.igv, s.total] : []), ...(balances ? [s.balance] : [])])
  const sumTotals = sumRows.length
    ? totalsRow(sumCols, sumRows, colIndex(sumCols, 'N.° compras', 'Anuladas', ...(money ? ['Subtotal', 'IGV', 'Total'] : []), ...(balances ? ['Saldo por pagar'] : [])))
    : null

  const detCols: ReportColumn[] = [
    { header: 'Fecha', type: 'date', width: 11 },
    { header: 'Proveedor', type: 'text', width: 30 },
    { header: 'Comprobante', type: 'text', width: 15 },
    { header: 'Número', type: 'code', width: 16 },
    { header: 'Condición', type: 'text', width: 10 },
    { header: 'Vence', type: 'date', width: 11 }
  ]
  if (money) {
    detCols.push(
      { header: 'Subtotal', type: 'money', width: 13 },
      { header: 'IGV', type: 'money', width: 12 },
      { header: 'Total', type: 'money', width: 13 }
    )
    if (balances) detCols.push({ header: 'Saldo por pagar', type: 'money', width: 14 })
  }
  detCols.push({ header: 'Estado', type: 'text', width: 11 })
  const flags: RowFlag[] = []
  const include: boolean[] = []
  const detRows: ReportCell[][] = rows.map((r) => {
    const voided = r.status === 'anulada'
    flags.push(voided ? 'anulada' : null)
    include.push(!voided)
    const row: ReportCell[] = [
      r.issue_date,
      r.business_name,
      PURCHASE_DOC_TYPES[r.doc_type] ?? r.doc_type,
      [r.doc_series, r.doc_number.split(PURCHASE_ANNUL_MARK)[0]].filter(Boolean).join('-'),
      r.payment_condition === 'credito' ? 'Crédito' : 'Contado',
      r.payment_condition === 'credito' ? r.due_date : null
    ]
    if (money) row.push(r.subtotal_cents, r.igv_cents, r.total_cents)
    if (balances) row.push(voided ? 0 : Math.max(0, r.balance ?? 0))
    row.push(voided ? 'Anulada' : 'Confirmada')
    return row
  })
  const detTotals = rows.length && money ? totalsRow(detCols, detRows, colIndex(detCols, 'Subtotal', 'IGV', 'Total', ...(balances ? ['Saldo por pagar'] : [])), 'TOTAL CONFIRMADAS', include) : null

  const confirmed = rows.filter((r) => r.status !== 'anulada')
  const summary: BuiltReport['summary'] = [
    { label: 'Proveedores', value: bySupplier.size, type: 'int' },
    { label: 'Compras confirmadas', value: confirmed.length, type: 'int' }
  ]
  if (money) {
    summary.push(
      { label: 'Total comprado', value: sumInt(confirmed.map((r) => r.total_cents)), type: 'money' }
    )
    if (balances) summary.push({ label: 'Saldo por pagar', value: sumInt(confirmed.map((r) => Math.max(0, r.balance ?? 0))), type: 'money', tone: 'alerta' })
  }
  return {
    subtitle: 'Compras confirmadas del periodo según la fecha del comprobante del proveedor.',
    filters,
    summary,
    tables: [
      { title: 'Por proveedor', columns: sumCols, rows: sumRows, totals: sumTotals, empty: 'No hay compras en el periodo elegido.' },
      { title: 'Detalle de compras', columns: detCols, rows: detRows, flags, totals: detTotals, empty: 'No hay compras en el periodo elegido.' }
    ],
    notes: [
      'Las compras anuladas aparecen tachadas y no suman. Los borradores no se incluyen.',
      ...(balances ? ['Saldo por pagar: lo que falta pagar hoy de cada compra al crédito.'] : []),
      ...(money ? [] : ['Su usuario no tiene permiso para ver costos: los importes no se muestran.'])
    ],
    signatures: [],
    orientation: money ? 'landscape' : 'portrait'
  }
}

// ---------- Kardex valorizado ----------

interface ProductAcc {
  openQty: number
  /** Valor exacto en micro-céntimos (null = hay stock sin costo conocido). */
  openMicro: bigint | null
  inQty: number
  inMicro: bigint
  inUnknown: boolean
  outQty: number
  state: AverageCost
  opened: boolean
}

/** Valor del saldo en micro-céntimos exactos; null si hay stock sin ningún costo conocido. */
function exactValue(state: AverageCost): bigint | null {
  if (state.avg === null && state.qty > 0) return null
  return state.value
}

export function valuedKardex(ctx: ReportContext): BuiltReport {
  const start = limaDayStartUtc(ctx.q.from)
  const end = limaDayEndUtc(ctx.q.to)
  const stmt = ctx.db.$client.prepare(
    `SELECT m.product_id, m.qty_base, m.occurred_at,
            CASE WHEN m.qty_base > 0 OR m.type = 'devolucion_proveedor' THEN COALESCE(c.unit_cost_micro_final, c.unit_cost_micro_provisional) ELSE c.unit_cost_micro_final END AS unit_cost
     FROM inventory_movements m LEFT JOIN movement_costs c ON c.movement_id = m.id
     WHERE m.branch_id = ? AND m.deleted_at IS NULL AND m.occurred_at < ?
     ORDER BY m.product_id, m.occurred_at, m.created_at, m.id`
  )
  const acc = new Map<string, ProductAcc>()
  // Se recorre en flujo (iterate): no carga todo el kardex en memoria.
  for (const r of stmt.iterate(ctx.branch.id, end) as Iterable<{ product_id: string; qty_base: number; occurred_at: string; unit_cost: number | null }>) {
    let a = acc.get(r.product_id)
    if (!a) {
      a = { openQty: 0, openMicro: 0n, inQty: 0, inMicro: 0n, inUnknown: false, outQty: 0, state: new AverageCost(), opened: false }
      acc.set(r.product_id, a)
    }
    if (r.occurred_at >= start && !a.opened) {
      a.opened = true
      a.openQty = a.state.qty
      a.openMicro = exactValue(a.state)
    }
    const cost = a.state.apply(r.qty_base, r.unit_cost)
    if (r.occurred_at < start) continue
    if (r.qty_base > 0) {
      a.inQty += r.qty_base
      if (cost === null) a.inUnknown = true
      else a.inMicro += BigInt(r.qty_base) * BigInt(cost)
    } else a.outQty += -r.qty_base
  }
  const ids = [...acc.keys()]
  const products = new Map(
    (
      ctx.db.$client
        .prepare(`SELECT id, internal_code, name, base_unit_name FROM products WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(ids)) as { id: string; internal_code: string; name: string; base_unit_name: string }[]
    ).map((p) => [p.id, p])
  )
  const columns: ReportColumn[] = [
    { header: 'Código', type: 'code', width: 10 },
    { header: 'Producto', type: 'text', width: 32 },
    { header: 'Unidad', type: 'text', width: 9 },
    { header: 'Saldo inicial', type: 'qty', width: 10 },
    ...(ctx.withCosts ? [{ header: 'Valor inicial', type: 'money' as const, width: 13 }] : []),
    { header: 'Entradas', type: 'qty', width: 10 },
    ...(ctx.withCosts ? [{ header: 'Valor entradas', type: 'money' as const, width: 13 }] : []),
    { header: 'Salidas', type: 'qty', width: 10 },
    ...(ctx.withCosts ? [{ header: 'Valor salidas', type: 'money' as const, width: 13 }] : []),
    { header: 'Saldo final', type: 'qty', width: 10 },
    ...(ctx.withCosts
      ? [
          { header: 'Costo promedio', type: 'unitCost' as const, width: 12 },
          { header: 'Valor final', type: 'money' as const, width: 13 }
        ]
      : [])
  ]
  const out: { name: string; row: ReportCell[] }[] = []
  let unknown = 0
  for (const [id, a] of acc) {
    if (!a.opened) {
      // Sin movimientos en el periodo: el saldo inicial es el final.
      a.openQty = a.state.qty
      a.openMicro = exactValue(a.state)
    }
    const finalQty = a.state.qty
    if (a.openQty === 0 && a.inQty === 0 && a.outQty === 0 && finalQty === 0) continue
    const p = products.get(id)
    if (!p) continue
    const row: ReportCell[] = [p.internal_code, p.name, p.base_unit_name, a.openQty]
    if (ctx.withCosts) {
      // Todo se concilia en micro-céntimos exactos y se redondea una sola vez por celda:
      // un residuo de redondeo nunca aparece como una salida inexistente.
      const finalMicro = exactValue(a.state)
      const inMicro = a.inUnknown ? null : a.inMicro
      const known = a.openMicro !== null && inMicro !== null && finalMicro !== null
      if (!known) unknown++
      const outMicro = known ? a.openMicro! + inMicro! - finalMicro! : null
      const cents = (v: bigint | null) => (v === null ? null : microToCents(v))
      row.push(cents(a.openMicro), a.inQty, cents(inMicro), a.outQty, cents(outMicro), finalQty, finalQty > 0 ? a.state.avg : null, cents(finalMicro))
    } else row.push(a.inQty, a.outQty, finalQty)
    out.push({ name: p.name, row })
  }
  out.sort((x, y) => x.name.localeCompare(y.name, 'es'))
  const rows = out.map((x) => x.row)
  const totals = ctx.withCosts && rows.length ? totalsRow(columns, rows, colIndex(columns, 'Valor inicial', 'Valor entradas', 'Valor salidas', 'Valor final')) : null
  const summary: BuiltReport['summary'] = [{ label: 'Productos', value: rows.length, type: 'int' }]
  if (totals) {
    const [i, f] = colIndex(columns, 'Valor inicial', 'Valor final')
    summary.push(moneySummary('Valor inicial', totals[i!]), moneySummary('Valor final', totals[f!]))
  }
  const notes = [
    'Cantidades en la unidad base de cada producto. Entradas: compras, devoluciones de clientes, anulaciones de venta, ajustes positivos y transferencias recibidas. Salidas: el resto.',
    ...(ctx.withCosts
      ? [
          'Valorizado a costo promedio ponderado (sin IGV salvo que la farmacia esté configurada con costo con IGV). Valor salidas = inicial + entradas − final.',
          ...(unknown ? [`${unknown} producto(s) tienen movimientos sin costo conocido: su valor aparece en blanco.`] : [])
        ]
      : ['Su usuario no tiene permiso para ver costos: se muestra solo el kardex físico.'])
  ]
  return {
    subtitle: ctx.withCosts ? 'Kardex físico y valorizado de todos los productos con movimiento o saldo.' : 'Kardex físico de todos los productos con movimiento o saldo.',
    filters: [],
    summary,
    tables: [{ title: 'Kardex valorizado', columns, rows, totals, empty: 'No hay movimientos de inventario hasta la fecha elegida.' }],
    notes,
    signatures: [],
    orientation: 'landscape'
  }
}

// ---------- Vencidos y bajas ----------

interface LotRow {
  product_id: string
  internal_code: string
  name: string
  laboratory: string | null
  base_unit_name: string
  lot_code: string
  expiry_date: string
  qty: number
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

export function expiredAndWriteOffs(ctx: ReportContext): BuiltReport {
  const sql = ctx.db.$client
  const today = ctx.today
  const alertDays = getSetting<number[]>(ctx.db, 'expiry_alert_days', [30, 60, 90])
  const horizon = addDays(today, Math.max(...(alertDays.length ? alertDays : [90])))
  const lots = sql
    .prepare(
      `SELECT b.product_id, pr.internal_code, pr.name, lab.name AS laboratory, pr.base_unit_name, l.lot_code, l.expiry_date, b.qty_base AS qty
       FROM stock_balances b JOIN lots l ON l.id = b.lot_id JOIN products pr ON pr.id = b.product_id
       LEFT JOIN laboratories lab ON lab.id = pr.laboratory_id
       WHERE b.branch_id = ? AND b.qty_base > 0 AND l.expiry_date <= ? AND pr.deleted_at IS NULL
       ORDER BY l.expiry_date, pr.name`
    )
    .all(ctx.branch.id, horizon) as LotRow[]
  const costs = ctx.withCosts ? averageCostsMicro(ctx.db, ctx.branch.id, [...new Set(lots.map((l) => l.product_id))]) : new Map<string, number | null>()
  const lotCols: ReportColumn[] = [
    { header: 'Código', type: 'code', width: 10 },
    { header: 'Producto', type: 'text', width: 32 },
    { header: 'Laboratorio', type: 'text', width: 18 },
    { header: 'Lote', type: 'code', width: 12 },
    { header: 'Vencimiento', type: 'date', width: 12 },
    { header: 'Días', type: 'int', width: 8 },
    { header: 'Cantidad', type: 'qty', width: 10 },
    { header: 'Unidad', type: 'text', width: 9 },
    ...(ctx.withCosts ? [{ header: 'Valor a costo', type: 'money' as const, width: 13 }] : [])
  ]
  const lotRow = (l: LotRow, days: number): ReportCell[] => {
    const row: ReportCell[] = [l.internal_code, l.name, l.laboratory, l.lot_code, l.expiry_date, days, l.qty, l.base_unit_name]
    if (ctx.withCosts) {
      const c = costs.get(l.product_id) ?? null
      row.push(c === null ? null : microToCents(BigInt(l.qty) * BigInt(c)))
    }
    return row
  }
  const expired = lots.filter((l) => l.expiry_date < today)
  const expiring = lots.filter((l) => l.expiry_date >= today)
  const expRows = expired.map((l) => lotRow(l, daysBetween(l.expiry_date, today)))
  const soonRows = expiring.map((l) => lotRow(l, daysBetween(today, l.expiry_date)))
  const lotTotals = (rows: ReportCell[][]) => (ctx.withCosts && rows.length ? totalsRow(lotCols, rows, colIndex(lotCols, 'Valor a costo')) : null)

  const moves = sql
    .prepare(
      `SELECT m.occurred_at, m.type, pr.internal_code, pr.name, pr.base_unit_name, l.lot_code, l.expiry_date, -m.qty_base AS qty, m.reason,
              u.full_name AS user_name, ap.full_name AS approver_name, COALESCE(c.unit_cost_micro_final, c.unit_cost_micro_provisional) AS unit_cost
       FROM inventory_movements m JOIN products pr ON pr.id = m.product_id JOIN lots l ON l.id = m.lot_id
       LEFT JOIN profiles u ON u.id = m.user_id
       LEFT JOIN approvals a ON a.id = m.approval_id LEFT JOIN profiles ap ON ap.id = a.approver_id
       LEFT JOIN movement_costs c ON c.movement_id = m.id
       WHERE m.branch_id = @branch AND m.deleted_at IS NULL AND m.type IN ('baja_vencimiento', 'merma')
         AND m.occurred_at >= @start AND m.occurred_at < @end
       ORDER BY m.occurred_at`
    )
    .all({ branch: ctx.branch.id, start: limaDayStartUtc(ctx.q.from), end: limaDayEndUtc(ctx.q.to) }) as {
    occurred_at: string
    type: string
    internal_code: string
    name: string
    base_unit_name: string
    lot_code: string
    expiry_date: string
    qty: number
    reason: string | null
    user_name: string | null
    approver_name: string | null
    unit_cost: number | null
  }[]
  const moveCols: ReportColumn[] = [
    { header: 'Fecha y hora', type: 'datetime', width: 17 },
    { header: 'Tipo', type: 'text', width: 18 },
    { header: 'Código', type: 'code', width: 10 },
    { header: 'Producto', type: 'text', width: 30 },
    { header: 'Lote', type: 'code', width: 12 },
    { header: 'Vencimiento', type: 'date', width: 12 },
    { header: 'Cantidad', type: 'qty', width: 10 },
    { header: 'Unidad', type: 'text', width: 9 },
    { header: 'Motivo', type: 'text', width: 32 },
    { header: 'Registró', type: 'text', width: 18 },
    { header: 'Autorizó', type: 'text', width: 18 },
    ...(ctx.withCosts ? [{ header: 'Valor a costo', type: 'money' as const, width: 13 }] : [])
  ]
  const moveRows: ReportCell[][] = moves.map((m) => {
    const row: ReportCell[] = [
      m.occurred_at, MOVEMENT_TYPES[m.type as MovementType] ?? m.type, m.internal_code, m.name, m.lot_code, m.expiry_date,
      m.qty, m.base_unit_name, m.reason, m.user_name, m.approver_name
    ]
    if (ctx.withCosts) row.push(m.unit_cost === null ? null : microToCents(BigInt(m.qty) * BigInt(m.unit_cost)))
    return row
  })
  const moveTotals = ctx.withCosts && moveRows.length ? totalsRow(moveCols, moveRows, colIndex(moveCols, 'Valor a costo')) : null

  const summary: BuiltReport['summary'] = [
    { label: 'Lotes vencidos en stock', value: expired.length, type: 'int', tone: expired.length ? 'alerta' : 'normal' },
    { label: 'Lotes por vencer', value: expiring.length, type: 'int' },
    { label: 'Bajas del periodo', value: moves.length, type: 'int' }
  ]
  if (ctx.withCosts) {
    const t = lotTotals(expRows)
    summary.push(t ? moneySummary('Valor vencido', t[colIndex(lotCols, 'Valor a costo')[0]!], 'alerta') : { label: 'Valor vencido', value: 0, type: 'money', tone: 'alerta' })
  }
  return {
    subtitle: `Situación de los lotes al ${today.split('-').reverse().join('/')} y bajas registradas en el periodo.`,
    filters: [],
    summary,
    tables: [
      { title: 'Vencidos en stock', columns: lotCols, rows: expRows, totals: lotTotals(expRows), empty: 'No hay lotes vencidos con stock.', notes: ['Días: días desde el vencimiento. Estos lotes están bloqueados para la venta; deben darse de baja.'] },
      { title: 'Por vencer', columns: lotCols, rows: soonRows, totals: lotTotals(soonRows), empty: 'No hay lotes por vencer en los próximos días.', notes: [`Lotes que vencen hasta el ${horizon.split('-').reverse().join('/')}. Días: días que faltan.`] },
      { title: 'Bajas y mermas', columns: moveCols, rows: moveRows, totals: moveTotals, empty: 'No se registraron bajas ni mermas en el periodo.' }
    ],
    notes: ctx.withCosts ? ['Valor a costo promedio vigente (lotes) o al costo de la baja (movimientos).'] : [],
    signatures: [],
    orientation: 'landscape'
  }
}

export type { RowFlag }
