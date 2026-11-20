import type { ReportCell, ReportColumn, ReportDoc, ReportSummaryItem, RowFlag } from '@shared/reports'
import { SALE_PAYMENT_METHODS, SUNAT_CUSTOMER_DOC_CODE, type CustomerDocType, type SalePaymentMethod } from '@shared/sales'
import { CASH_METHODS } from '@shared/cash'
import { colIndex, docNumber, docTypeLabel, marginBp, microToCents, profitCents, sumInt, totalsRow, userName, type ReportContext } from './common'

export type BuiltReport = Pick<ReportDoc, 'subtitle' | 'filters' | 'summary' | 'tables' | 'notes' | 'signatures' | 'orientation'>

const VOIDED = 'EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id AND v.deleted_at IS NULL)'
/** Costo total de la línea (micro-céntimos): definitivo si ya lo asignó el servidor. */
const LINE_COST = 'COALESCE(c.cost_micro_final, c.cost_micro_provisional)'

function params(ctx: ReportContext) {
  return { branch: ctx.branch.id, from: ctx.q.from, to: ctx.q.to, user: ctx.q.userId }
}

function userFilter(ctx: ReportContext): { sql: string; filters: ReportDoc['filters'] } {
  if (!ctx.q.userId) return { sql: '', filters: [] }
  return { sql: ' AND s.user_id = @user', filters: [{ label: 'Usuario', value: userName(ctx.db, ctx.q.userId) }] }
}

const methodLabel = (m: string) => SALE_PAYMENT_METHODS[m as SalePaymentMethod] ?? m

// ---------- Ventas detalladas ----------

interface DetailRow {
  doc_type: string
  series: string
  number: number
  issued_at: string
  customer_doc_type: string | null
  customer_doc_number: string | null
  customer_name: string | null
  user_name: string
  op_gravadas_cents: number
  op_exoneradas_cents: number
  op_inafectas_cents: number
  igv_cents: number
  total_cents: number
  voided: number
  ref_series: string | null
  ref_number: number | null
  methods: string | null
}

export function salesDetail(ctx: ReportContext): BuiltReport {
  const u = userFilter(ctx)
  const rows = ctx.db.$client
    .prepare(
      `SELECT s.doc_type, s.series, s.number, s.issued_at, s.customer_doc_type, s.customer_doc_number, s.customer_name,
              pf.full_name AS user_name, s.op_gravadas_cents, s.op_exoneradas_cents, s.op_inafectas_cents, s.igv_cents, s.total_cents,
              ${VOIDED} AS voided, r.series AS ref_series, r.number AS ref_number,
              (SELECT group_concat(method, ',') FROM (SELECT DISTINCT p.method FROM sale_payments p WHERE p.sale_id = s.id AND p.deleted_at IS NULL ORDER BY p.method)) AS methods
       FROM sales s JOIN profiles pf ON pf.id = s.user_id LEFT JOIN sales r ON r.id = s.ref_sale_id
       WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.issue_date BETWEEN @from AND @to${u.sql}
       ORDER BY s.issued_at, s.series, s.number`
    )
    .all(params(ctx)) as DetailRow[]

  const columns: ReportColumn[] = [
    { header: 'Fecha y hora', type: 'datetime', width: 17 },
    { header: 'Comprobante', type: 'text', width: 15 },
    { header: 'Serie-Número', type: 'code', width: 15 },
    { header: 'Doc. cliente', type: 'code', width: 13 },
    { header: 'Cliente', type: 'text', width: 30 },
    { header: 'Vendedor', type: 'text', width: 20 },
    { header: 'Medio de pago', type: 'text', width: 18 },
    { header: 'Op. gravadas', type: 'money', width: 13 },
    { header: 'Op. exoneradas', type: 'money', width: 13, pdf: 'auto' },
    { header: 'Op. inafectas', type: 'money', width: 13, pdf: 'auto' },
    { header: 'IGV', type: 'money', width: 11 },
    { header: 'Total', type: 'money', width: 13 },
    { header: 'Estado', type: 'text', width: 24 }
  ]
  const out: ReportCell[][] = []
  const flags: RowFlag[] = []
  const include: boolean[] = []
  let valid = 0
  let validTotal = 0
  let voided = 0
  let voidedTotal = 0
  let creditNotes = 0
  for (const r of rows) {
    const nc = r.doc_type === 'nota_credito'
    const sign = nc ? -1 : 1
    const estado = nc
      ? `Anula ${r.ref_series && r.ref_number != null ? docNumber(r.ref_series, r.ref_number) : 'venta'}`
      : r.voided ? 'Anulada' : 'Válida'
    out.push([
      r.issued_at,
      docTypeLabel(r.doc_type),
      docNumber(r.series, r.number),
      r.customer_doc_number ? `${r.customer_doc_type ?? ''} ${r.customer_doc_number}`.trim() : null,
      r.customer_name,
      r.user_name,
      nc ? null : (r.methods ?? '').split(',').filter(Boolean).map(methodLabel).join(' + ') || null,
      sign * r.op_gravadas_cents,
      sign * r.op_exoneradas_cents,
      sign * r.op_inafectas_cents,
      sign * r.igv_cents,
      sign * r.total_cents,
      estado
    ])
    flags.push(nc ? 'negativa' : r.voided ? 'anulada' : null)
    const counts = !nc && !r.voided
    include.push(counts)
    if (counts) {
      valid++
      validTotal += r.total_cents
    } else if (nc) creditNotes++
    else {
      voided++
      voidedTotal += r.total_cents
    }
  }
  const sumCols = colIndex(columns, 'Op. gravadas', 'Op. exoneradas', 'Op. inafectas', 'IGV', 'Total')
  const summary: ReportSummaryItem[] = [
    { label: 'Ventas válidas', value: validTotal, type: 'money' },
    { label: 'N.° de ventas', value: valid, type: 'int' },
    { label: 'Ticket promedio', value: valid ? Math.round(validTotal / valid) : 0, type: 'money' },
    { label: 'Anuladas', value: `${voided} · S/ ${(voidedTotal / 100).toFixed(2)}`, type: 'text', tone: voided ? 'alerta' : 'normal' },
    { label: 'Notas de crédito', value: creditNotes, type: 'int' }
  ]
  return {
    subtitle: 'Todos los comprobantes del periodo, incluidas notas de venta internas, anulaciones y notas de crédito.',
    filters: u.filters,
    summary,
    tables: [
      {
        title: 'Ventas',
        columns,
        rows: out,
        flags,
        totals: rows.length ? totalsRow(columns, out, sumCols, 'TOTAL VENTAS VÁLIDAS', include) : null,
        empty: 'No hay comprobantes en el periodo elegido.'
      }
    ],
    notes: [
      'Las ventas anuladas aparecen tachadas y no suman en el total.',
      'Las notas de crédito (en negativo) corresponden a anulaciones; tampoco suman, porque la venta anulada ya se descontó.',
      'Fechas y horas en hora de Lima.'
    ],
    signatures: [],
    orientation: 'landscape'
  }
}

// ---------- Ventas por producto ----------

interface ProductRow {
  internal_code: string
  name: string
  dci: string | null
  concentration: string | null
  laboratory: string | null
  category: string | null
  base_unit_name: string
  qty: number
  sales_n: number
  total: number
  base: number
  base_costed: number
  cost: number
  missing: number
  lines: number
}

export function salesByProduct(ctx: ReportContext): BuiltReport {
  const u = userFilter(ctx)
  const rows = ctx.db.$client
    .prepare(
      `SELECT pr.internal_code, pr.name, pr.dci, pr.concentration, lab.name AS laboratory, cat.name AS category, pr.base_unit_name,
              SUM(i.qty_base) AS qty, COUNT(DISTINCT s.id) AS sales_n, SUM(i.total_cents) AS total, SUM(i.base_cents) AS base,
              COALESCE(SUM(CASE WHEN ${LINE_COST} IS NOT NULL THEN i.base_cents END), 0) AS base_costed,
              COALESCE(SUM(${LINE_COST}), 0) AS cost,
              SUM(CASE WHEN ${LINE_COST} IS NULL THEN 1 ELSE 0 END) AS missing, COUNT(*) AS lines
       FROM sales s JOIN sale_items i ON i.sale_id = s.id AND i.deleted_at IS NULL
       JOIN products pr ON pr.id = i.product_id
       LEFT JOIN laboratories lab ON lab.id = pr.laboratory_id
       LEFT JOIN categories cat ON cat.id = pr.category_id
       LEFT JOIN sale_item_costs c ON c.sale_item_id = i.id AND c.deleted_at IS NULL
       WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito' AND s.issue_date BETWEEN @from AND @to
         AND NOT ${VOIDED}${u.sql}
       GROUP BY pr.id
       ORDER BY total DESC, pr.name`
    )
    .all(params(ctx)) as ProductRow[]

  const columns: ReportColumn[] = [
    { header: 'Código', type: 'code', width: 11 },
    { header: 'Producto', type: 'text', width: 34 },
    { header: 'Principio activo (DCI)', type: 'text', width: 24 },
    { header: 'Laboratorio', type: 'text', width: 18 },
    { header: 'Categoría', type: 'text', width: 16 },
    { header: 'Unidad', type: 'text', width: 10 },
    { header: 'Cantidad', type: 'qty', width: 10 },
    { header: 'N.° ventas', type: 'int', width: 9 },
    { header: 'Venta (con IGV)', type: 'money', width: 14 },
    { header: 'Venta sin IGV', type: 'money', width: 14 }
  ]
  if (ctx.withCosts) {
    columns.push({ header: 'Costo', type: 'money', width: 13 }, { header: 'Utilidad', type: 'money', width: 13 }, { header: 'Margen', type: 'percent', width: 9 })
  }
  let missingLines = 0
  const out: ReportCell[][] = rows.map((r) => {
    const row: ReportCell[] = [
      r.internal_code,
      r.name,
      [r.dci, r.concentration].filter(Boolean).join(' ') || null,
      r.laboratory,
      r.category ?? 'Sin categoría',
      r.base_unit_name,
      r.qty,
      r.sales_n,
      r.total,
      r.base
    ]
    if (ctx.withCosts) {
      missingLines += r.missing
      const hasCost = r.lines > r.missing
      const cost = hasCost ? microToCents(r.cost) : null
      const profit = cost === null ? null : profitCents(r.base_costed, r.cost)
      row.push(cost, profit, profit === null ? null : marginBp(profit, r.base_costed))
    }
    return row
  })
  const sumHeaders = ['Cantidad', 'Venta (con IGV)', 'Venta sin IGV', ...(ctx.withCosts ? ['Costo', 'Utilidad'] : [])]
  const totals = rows.length ? totalsRow(columns, out, colIndex(columns, ...sumHeaders)) : null
  // La cantidad total mezcla unidades distintas: no se muestra.
  if (totals) totals[colIndex(columns, 'Cantidad')[0]!] = null
  if (totals && ctx.withCosts) {
    const [p, m] = colIndex(columns, 'Utilidad', 'Margen')
    const costedBase = sumInt(rows.map((r) => r.base_costed))
    totals[m!] = totals[p!] === null ? null : marginBp(totals[p!] as number, costedBase)
  }
  const totalSales = sumInt(rows.map((r) => r.total))
  const summary: ReportSummaryItem[] = [
    { label: 'Productos vendidos', value: rows.length, type: 'int' },
    { label: 'Venta total', value: totalSales, type: 'money' }
  ]
  if (ctx.withCosts && totals) {
    const profit = totals[colIndex(columns, 'Utilidad')[0]!]
    summary.push(typeof profit === 'number' ? { label: 'Utilidad bruta', value: profit, type: 'money' } : { label: 'Utilidad bruta', value: 'Sin costos registrados', type: 'text', tone: 'alerta' })
  }
  const notes = ['Solo ventas válidas (sin anuladas). Cantidad en la unidad base de cada producto.']
  if (ctx.withCosts) {
    notes.push('Utilidad = venta sin IGV − costo de lo vendido, calculada sin redondeos intermedios y redondeada por producto (el total puede diferir en céntimos del panel).')
    if (missingLines > 0) notes.push(`${missingLines} línea(s) vendida(s) sin costo registrado no entran en la utilidad.`)
  }
  return {
    subtitle: 'Productos ordenados por importe vendido.',
    filters: u.filters,
    summary,
    tables: [{ title: 'Ventas por producto', columns, rows: out, totals, empty: 'No hay ventas en el periodo elegido.' }],
    notes,
    signatures: [],
    orientation: 'landscape'
  }
}

// ---------- Ventas por usuario ----------

export function salesByUser(ctx: ReportContext): BuiltReport {
  const sql = ctx.db.$client
  const rows = sql
    .prepare(
      `SELECT pf.full_name AS name,
              SUM(CASE WHEN ${VOIDED} THEN 0 ELSE 1 END) AS n,
              SUM(CASE WHEN ${VOIDED} THEN 0 ELSE s.total_cents END) AS total,
              SUM(CASE WHEN ${VOIDED} THEN 1 ELSE 0 END) AS voided_n,
              SUM(CASE WHEN ${VOIDED} THEN s.total_cents ELSE 0 END) AS voided_total,
              s.user_id
       FROM sales s JOIN profiles pf ON pf.id = s.user_id
       WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito' AND s.issue_date BETWEEN @from AND @to
       GROUP BY s.user_id ORDER BY total DESC, name`
    )
    .all(params(ctx)) as { name: string; n: number; total: number; voided_n: number; voided_total: number; user_id: string }[]
  const profit = new Map<string, number | null>()
  let missingLines = 0
  if (ctx.withCosts) {
    const p = sql
      .prepare(
        `SELECT s.user_id, COALESCE(SUM(CASE WHEN ${LINE_COST} IS NOT NULL THEN i.base_cents END), 0) AS base, COALESCE(SUM(${LINE_COST}), 0) AS cost,
                SUM(CASE WHEN ${LINE_COST} IS NULL THEN 1 ELSE 0 END) AS missing, COUNT(*) AS lines
         FROM sales s JOIN sale_items i ON i.sale_id = s.id AND i.deleted_at IS NULL
         LEFT JOIN sale_item_costs c ON c.sale_item_id = i.id AND c.deleted_at IS NULL
         WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito' AND s.issue_date BETWEEN @from AND @to AND NOT ${VOIDED}
         GROUP BY s.user_id`
      )
      .all(params(ctx)) as { user_id: string; base: number; cost: number; missing: number; lines: number }[]
    for (const r of p) {
      missingLines += r.missing
      // Sin ninguna línea con costo, la utilidad es desconocida (no cero).
      profit.set(r.user_id, r.lines > r.missing ? profitCents(r.base, r.cost) : null)
    }
  }
  const columns: ReportColumn[] = [
    { header: 'Usuario', type: 'text', width: 28 },
    { header: 'N.° ventas', type: 'int', width: 11 },
    { header: 'Total vendido', type: 'money', width: 15 },
    { header: 'Ticket promedio', type: 'money', width: 15 },
    { header: 'Anuladas', type: 'int', width: 10 },
    { header: 'Importe anulado', type: 'money', width: 15 }
  ]
  if (ctx.withCosts) columns.push({ header: 'Utilidad bruta', type: 'money', width: 15 })
  const out = rows.map((r) => {
    const row: ReportCell[] = [r.name, r.n, r.total, r.n ? Math.round(r.total / r.n) : 0, r.voided_n, r.voided_total]
    // Sin ventas válidas la utilidad es 0; con ventas pero ninguna con costo, desconocida (null).
    if (ctx.withCosts) row.push(profit.has(r.user_id) ? profit.get(r.user_id)! : 0)
    return row
  })
  const totals = rows.length
    ? totalsRow(columns, out, colIndex(columns, 'N.° ventas', 'Total vendido', 'Anuladas', 'Importe anulado', ...(ctx.withCosts ? ['Utilidad bruta'] : [])))
    : null
  if (totals) {
    const [n, t, a] = colIndex(columns, 'N.° ventas', 'Total vendido', 'Ticket promedio')
    totals[a!] = (totals[n!] as number) ? Math.round((totals[t!] as number) / (totals[n!] as number)) : 0
  }
  return {
    subtitle: 'Ventas de cada usuario en el periodo (por quien emitió el comprobante).',
    filters: [],
    summary: [
      { label: 'Usuarios con ventas', value: rows.length, type: 'int' },
      { label: 'Total vendido', value: sumInt(rows.map((r) => r.total)), type: 'money' },
      { label: 'Ventas anuladas', value: sumInt(rows.map((r) => r.voided_n)), type: 'int', tone: rows.some((r) => r.voided_n) ? 'alerta' : 'normal' }
    ],
    tables: [{ title: 'Ventas por usuario', columns, rows: out, totals, empty: 'No hay ventas en el periodo elegido.' }],
    notes: [
      'Las anuladas se cuentan en el día en que se emitió la venta, no en el de la anulación.',
      ...(ctx.withCosts && missingLines > 0 ? [`${missingLines} línea(s) vendida(s) sin costo registrado no entran en la utilidad (en blanco si el usuario no tiene ninguna con costo).`] : [])
    ],
    signatures: [],
    orientation: 'portrait'
  }
}

// ---------- Ventas por comprobante ----------

export function salesByDocument(ctx: ReportContext): BuiltReport {
  const sql = ctx.db.$client
  const p = params(ctx)
  const series = sql
    .prepare(
      `SELECT s.doc_type, s.series, MIN(s.number) AS first, MAX(s.number) AS last, COUNT(*) AS n,
              SUM(CASE WHEN ${VOIDED} THEN 1 ELSE 0 END) AS voided_n,
              SUM(CASE WHEN ${VOIDED} THEN 0 ELSE s.total_cents END) AS total
       FROM sales s
       WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.issue_date BETWEEN @from AND @to
       GROUP BY s.doc_type, s.series
       ORDER BY CASE s.doc_type WHEN 'factura' THEN 1 WHEN 'boleta' THEN 2 WHEN 'nota_venta' THEN 3 ELSE 4 END, s.series`
    )
    .all(p) as { doc_type: string; series: string; first: number; last: number; n: number; voided_n: number; total: number }[]
  const seriesCols: ReportColumn[] = [
    { header: 'Tipo de comprobante', type: 'text', width: 22 },
    { header: 'Serie', type: 'code', width: 8 },
    { header: 'Del número', type: 'code', width: 12 },
    { header: 'Al número', type: 'code', width: 12 },
    { header: 'Emitidos', type: 'int', width: 10 },
    { header: 'Anulados', type: 'int', width: 10 },
    { header: 'Importe', type: 'money', width: 15 }
  ]
  const include: boolean[] = []
  const flags: RowFlag[] = []
  const seriesRows: ReportCell[][] = series.map((r) => {
    const nc = r.doc_type === 'nota_credito'
    include.push(!nc)
    flags.push(nc ? 'negativa' : null)
    return [docTypeLabel(r.doc_type), r.series, String(r.first).padStart(8, '0'), String(r.last).padStart(8, '0'), r.n, nc ? null : r.voided_n, nc ? -r.total : r.total]
  })
  const seriesTotals = series.length ? totalsRow(seriesCols, seriesRows, colIndex(seriesCols, 'Emitidos', 'Anulados', 'Importe'), 'TOTAL VENTAS VÁLIDAS', include) : null

  const methods = sql
    .prepare(
      `SELECT pay.method, COUNT(DISTINCT s.id) AS n, SUM(pay.amount_cents) AS total
       FROM sales s JOIN sale_payments pay ON pay.sale_id = s.id AND pay.deleted_at IS NULL
       WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito' AND s.issue_date BETWEEN @from AND @to AND NOT ${VOIDED}
       GROUP BY pay.method`
    )
    .all(p) as { method: string; n: number; total: number }[]
  const methodCols: ReportColumn[] = [
    { header: 'Medio de pago', type: 'text', width: 22 },
    { header: 'N.° ventas', type: 'int', width: 11 },
    { header: 'Importe', type: 'money', width: 15 }
  ]
  const known = new Set<string>(CASH_METHODS)
  const methodRows: ReportCell[][] = [...CASH_METHODS, ...methods.map((m) => m.method).filter((m) => !known.has(m))]
    .map((m) => {
      const r = methods.find((x) => x.method === m)
      return [methodLabel(m), r?.n ?? 0, r?.total ?? 0] as ReportCell[]
    })
  const methodTotals = totalsRow(methodCols, methodRows, colIndex(methodCols, 'Importe'))

  const days = sql
    .prepare(
      `SELECT s.issue_date AS d, SUM(CASE WHEN ${VOIDED} THEN 0 ELSE 1 END) AS n, SUM(CASE WHEN ${VOIDED} THEN 0 ELSE s.total_cents END) AS total,
              SUM(CASE WHEN ${VOIDED} THEN 1 ELSE 0 END) AS voided_n
       FROM sales s WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito' AND s.issue_date BETWEEN @from AND @to
       GROUP BY s.issue_date ORDER BY s.issue_date`
    )
    .all(p) as { d: string; n: number; total: number; voided_n: number }[]
  const dayCols: ReportColumn[] = [
    { header: 'Fecha', type: 'date', width: 12 },
    { header: 'N.° ventas', type: 'int', width: 11 },
    { header: 'Importe', type: 'money', width: 15 },
    { header: 'Anuladas', type: 'int', width: 10 }
  ]
  const dayRows: ReportCell[][] = days.map((r) => [r.d, r.n, r.total, r.voided_n])
  const dayTotals = days.length ? totalsRow(dayCols, dayRows, colIndex(dayCols, 'N.° ventas', 'Importe', 'Anuladas')) : null
  const total = sumInt(days.map((d) => d.total))
  return {
    subtitle: 'Rango de numeración por serie, cobros por medio de pago y ventas por día.',
    filters: [],
    summary: [
      { label: 'Ventas válidas', value: total, type: 'money' },
      { label: 'Comprobantes emitidos', value: sumInt(series.map((s) => s.n)), type: 'int' },
      { label: 'Anulados', value: sumInt(days.map((d) => d.voided_n)), type: 'int' }
    ],
    tables: [
      { title: 'Por tipo y serie', columns: seriesCols, rows: seriesRows, flags, totals: seriesTotals, empty: 'No hay comprobantes en el periodo.' },
      { title: 'Por medio de pago', columns: methodCols, rows: methodRows, totals: methodTotals, empty: 'Sin cobros.' },
      { title: 'Por día', columns: dayCols, rows: dayRows, totals: dayTotals, empty: 'Sin ventas.' }
    ],
    notes: [
      'El importe por serie excluye las ventas anuladas. Las notas de crédito se muestran en negativo y no suman (anulan ventas ya descontadas).',
      'Los cobros por medio de pago son los registrados en la venta (el vuelto ya está descontado del efectivo).'
    ],
    signatures: [],
    orientation: 'portrait'
  }
}

// ---------- Registro de ventas (formato 14.1) ----------

const SUNAT_DOC_CODE: Record<string, string> = { factura: '01', boleta: '03', nota_credito: '07' }

interface RegistryRow {
  doc_type: string
  series: string
  number: number
  issue_date: string
  customer_doc_type: string | null
  customer_doc_number: string | null
  customer_name: string | null
  op_gravadas_cents: number
  op_exoneradas_cents: number
  op_inafectas_cents: number
  igv_cents: number
  total_cents: number
  currency: string
  voided: number
  ref_doc_type: string | null
  ref_series: string | null
  ref_number: number | null
  ref_issue_date: string | null
  credit_note_reason: string | null
  einvoice_status: string | null
}

export function salesRegistry(ctx: ReportContext): BuiltReport {
  const rows = ctx.db.$client
    .prepare(
      `SELECT s.doc_type, s.series, s.number, s.issue_date, s.customer_doc_type, s.customer_doc_number, s.customer_name,
              s.op_gravadas_cents, s.op_exoneradas_cents, s.op_inafectas_cents, s.igv_cents, s.total_cents, s.currency,
              ${VOIDED} AS voided, r.doc_type AS ref_doc_type, r.series AS ref_series, r.number AS ref_number, r.issue_date AS ref_issue_date,
              s.credit_note_reason, e.status AS einvoice_status
       FROM sales s LEFT JOIN sales r ON r.id = s.ref_sale_id
       LEFT JOIN einvoice_documents e ON e.sale_id = s.id AND e.deleted_at IS NULL
       WHERE s.branch_id = @branch AND s.deleted_at IS NULL AND s.doc_type IN ('boleta', 'factura', 'nota_credito')
         AND s.issue_date BETWEEN @from AND @to
       ORDER BY s.issue_date, CASE s.doc_type WHEN 'factura' THEN 1 WHEN 'boleta' THEN 2 ELSE 3 END, s.series, s.number`
    )
    .all(params(ctx)) as RegistryRow[]
  const columns: ReportColumn[] = [
    { header: 'N.° correlativo', type: 'int', width: 8 },
    { header: 'Fecha de emisión', type: 'date', width: 11 },
    { header: 'Tipo (tabla 10)', type: 'code', width: 7 },
    { header: 'Serie', type: 'code', width: 7 },
    { header: 'Número', type: 'code', width: 10 },
    { header: 'Tipo doc. identidad (tabla 2)', type: 'code', width: 9 },
    { header: 'N.° doc. identidad', type: 'code', width: 13 },
    { header: 'Apellidos y nombres o razón social', type: 'text', width: 32 },
    { header: 'Valor exportación', type: 'money', width: 11, pdf: 'auto' },
    { header: 'Base imponible gravada', type: 'money', width: 13 },
    { header: 'Exonerada', type: 'money', width: 12, pdf: 'auto' },
    { header: 'Inafecta', type: 'money', width: 12, pdf: 'auto' },
    { header: 'ISC', type: 'money', width: 9, pdf: 'auto' },
    { header: 'IGV', type: 'money', width: 12 },
    { header: 'ICBPER', type: 'money', width: 9, pdf: 'auto' },
    { header: 'Otros tributos', type: 'money', width: 10, pdf: 'auto' },
    { header: 'Importe total', type: 'money', width: 13 },
    { header: 'Moneda', type: 'code', width: 7, pdf: 'hide' },
    { header: 'Tipo de cambio', type: 'code', width: 8, pdf: 'hide' },
    { header: 'Ref. fecha', type: 'date', width: 11, pdf: 'auto' },
    { header: 'Ref. tipo', type: 'code', width: 6, pdf: 'auto' },
    { header: 'Ref. serie', type: 'code', width: 7, pdf: 'auto' },
    { header: 'Ref. número', type: 'code', width: 10, pdf: 'auto' },
    { header: 'Estado SUNAT', type: 'text', width: 12 },
    { header: 'Observación', type: 'text', width: 26 }
  ]
  const flags: RowFlag[] = []
  const out: ReportCell[][] = rows.map((r, i) => {
    const nc = r.doc_type === 'nota_credito'
    const sign = nc ? -1 : 1
    flags.push(nc ? 'negativa' : null)
    const docType = (r.customer_doc_type ?? 'SIN_DOC') as CustomerDocType
    return [
      i + 1,
      r.issue_date,
      SUNAT_DOC_CODE[r.doc_type] ?? r.doc_type,
      r.series,
      String(r.number).padStart(8, '0'),
      SUNAT_CUSTOMER_DOC_CODE[docType] ?? '0',
      r.customer_doc_number || '-',
      r.customer_name || 'CLIENTES VARIOS',
      0,
      sign * r.op_gravadas_cents,
      sign * r.op_exoneradas_cents,
      sign * r.op_inafectas_cents,
      0,
      sign * r.igv_cents,
      0,
      0,
      sign * r.total_cents,
      r.currency,
      '1.000',
      nc ? r.ref_issue_date : null,
      nc && r.ref_doc_type ? (SUNAT_DOC_CODE[r.ref_doc_type] ?? null) : null,
      nc ? r.ref_series : null,
      nc && r.ref_number != null ? String(r.ref_number).padStart(8, '0') : null,
      r.einvoice_status ?? 'sin envío',
      nc ? (r.credit_note_reason ?? 'Anulación de la operación') : r.voided ? 'Anulada con nota de crédito' : null
    ]
  })
  const money = ['Valor exportación', 'Base imponible gravada', 'Exonerada', 'Inafecta', 'ISC', 'IGV', 'ICBPER', 'Otros tributos', 'Importe total']
  const totals = rows.length ? totalsRow(columns, out, colIndex(columns, ...money), 'TOTALES') : null

  // Resumen por tipo de comprobante
  const byType = new Map<string, { n: number; gravada: number; exonerada: number; inafecta: number; igv: number; total: number }>()
  for (const r of rows) {
    const sign = r.doc_type === 'nota_credito' ? -1 : 1
    const t = byType.get(r.doc_type) ?? { n: 0, gravada: 0, exonerada: 0, inafecta: 0, igv: 0, total: 0 }
    t.n++
    t.gravada += sign * r.op_gravadas_cents
    t.exonerada += sign * r.op_exoneradas_cents
    t.inafecta += sign * r.op_inafectas_cents
    t.igv += sign * r.igv_cents
    t.total += sign * r.total_cents
    byType.set(r.doc_type, t)
  }
  const sumCols: ReportColumn[] = [
    { header: 'Tipo de comprobante', type: 'text', width: 22 },
    { header: 'Cantidad', type: 'int', width: 10 },
    { header: 'Base imponible gravada', type: 'money', width: 16 },
    { header: 'Exonerada', type: 'money', width: 14 },
    { header: 'Inafecta', type: 'money', width: 14 },
    { header: 'IGV', type: 'money', width: 14 },
    { header: 'Importe total', type: 'money', width: 16 }
  ]
  const sumRows: ReportCell[][] = ['factura', 'boleta', 'nota_credito']
    .filter((t) => byType.has(t))
    .map((t) => {
      const v = byType.get(t)!
      return [`${SUNAT_DOC_CODE[t]} · ${docTypeLabel(t)}`, v.n, v.gravada, v.exonerada, v.inafecta, v.igv, v.total]
    })
  const sumTotals = sumRows.length ? totalsRow(sumCols, sumRows, colIndex(sumCols, 'Base imponible gravada', 'Exonerada', 'Inafecta', 'IGV', 'Importe total'), 'TOTAL DEL PERIODO') : null
  const pending = rows.filter((r) => r.einvoice_status && ['pendiente', 'enviando', 'incierto'].includes(r.einvoice_status)).length
  const rejected = rows.filter((r) => r.einvoice_status === 'rechazado').length
  return {
    subtitle: 'Comprobantes de pago del periodo en el orden del Registro de Ventas e Ingresos (formato 14.1). No incluye notas de venta internas.',
    filters: [],
    summary: [
      { label: 'Comprobantes', value: rows.length, type: 'int' },
      { label: 'Base imponible', value: totals ? (totals[colIndex(columns, 'Base imponible gravada')[0]!] as number) : 0, type: 'money' },
      { label: 'IGV', value: totals ? (totals[colIndex(columns, 'IGV')[0]!] as number) : 0, type: 'money' },
      { label: 'Importe total', value: totals ? (totals[colIndex(columns, 'Importe total')[0]!] as number) : 0, type: 'money' },
      { label: 'Sin respuesta de SUNAT', value: pending, type: 'int', tone: pending ? 'alerta' : 'normal' },
      { label: 'Rechazados por SUNAT', value: rejected, type: 'int', tone: rejected ? 'alerta' : 'normal' }
    ],
    tables: [
      { title: 'Resumen', columns: sumCols, rows: sumRows, totals: sumTotals, empty: 'No hay comprobantes en el periodo.' },
      { title: 'Registro de ventas', columns, rows: out, flags, totals, empty: 'No hay comprobantes en el periodo.' }
    ],
    notes: [
      'Una venta anulada se mantiene en el registro con su importe y se compensa con su nota de crédito (en negativo), como corresponde a un comprobante ya entregado.',
      'Tipo de comprobante según tabla 10 de SUNAT (01 factura, 03 boleta, 07 nota de crédito); documento de identidad según tabla 2.',
      'Formato de apoyo para el contador. Validar con su contador antes de usarlo para el SIRE.'
    ],
    signatures: [],
    orientation: 'landscape'
  }
}

