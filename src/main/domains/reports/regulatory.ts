import type { ReportCell, ReportColumn, RowFlag } from '@shared/reports'
import { divRound } from '@shared/money'
import { getSetting } from '../../services/settings'
import { docNumber, limaDayEndUtc, limaDayStartUtc, sumInt, type ReportContext } from './common'
import type { BuiltReport } from './sales'

const VOIDED = 'EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id AND v.deleted_at IS NULL)'

function directorSignature(issuerDirector: string | null): string[] {
  return [issuerDirector ? `Director Técnico: Q.F. ${issuerDirector}` : 'Director Técnico (Q.F.)']
}

// ---------- Registro de recetas ----------

export function prescriptionsRegistry(ctx: ReportContext, director: string | null): BuiltReport {
  const rows = ctx.db.$client
    .prepare(
      `SELECT s.issued_at, s.doc_type, s.series, s.number, ${VOIDED} AS voided, rx.patient_name, rx.patient_doc_number,
              rx.doctor_name, rx.doctor_cmp, rx.prescription_date, rx.special_prescription_number, pf.full_name AS user_name,
              (SELECT group_concat(i.product_name || ' × ' || i.qty_units || ' ' || i.unit_name, '; ') FROM sale_items i
                 WHERE i.sale_id = s.id AND i.deleted_at IS NULL AND i.sale_condition IN ('receta', 'controlado')) AS items
       FROM prescriptions rx JOIN sales s ON s.id = rx.sale_id JOIN profiles pf ON pf.id = s.user_id
       WHERE s.branch_id = @branch AND rx.deleted_at IS NULL AND s.deleted_at IS NULL AND s.doc_type <> 'nota_credito'
         AND s.issue_date BETWEEN @from AND @to
       ORDER BY s.issued_at, s.series, s.number`
    )
    .all({ branch: ctx.branch.id, from: ctx.q.from, to: ctx.q.to }) as {
    issued_at: string
    doc_type: string
    series: string
    number: number
    voided: number
    patient_name: string
    patient_doc_number: string | null
    doctor_name: string
    doctor_cmp: string
    prescription_date: string
    special_prescription_number: string | null
    user_name: string
    items: string | null
  }[]
  const columns: ReportColumn[] = [
    { header: 'N.°', type: 'int', width: 6 },
    { header: 'Fecha y hora', type: 'datetime', width: 17 },
    { header: 'Comprobante', type: 'code', width: 16 },
    { header: 'Paciente', type: 'text', width: 26 },
    { header: 'DNI paciente', type: 'code', width: 11 },
    { header: 'Médico', type: 'text', width: 24 },
    { header: 'CMP', type: 'code', width: 8 },
    { header: 'Fecha de receta', type: 'date', width: 11 },
    { header: 'Receta especial', type: 'code', width: 11 },
    { header: 'Productos dispensados', type: 'text', width: 42 },
    { header: 'Dispensó', type: 'text', width: 18 },
    { header: 'Estado', type: 'text', width: 10 }
  ]
  const flags: RowFlag[] = rows.map((r) => (r.voided ? 'anulada' : null))
  const out: ReportCell[][] = rows.map((r, i) => [
    i + 1,
    r.issued_at,
    docNumber(r.series, r.number),
    r.patient_name,
    r.patient_doc_number,
    r.doctor_name,
    r.doctor_cmp,
    r.prescription_date,
    r.special_prescription_number,
    r.items,
    r.user_name,
    r.voided ? 'Anulada' : 'Dispensada'
  ])
  const doctors = new Set(rows.map((r) => r.doctor_cmp)).size
  return {
    subtitle: 'Ventas con receta médica del periodo (incluye las de productos controlados).',
    filters: [],
    summary: [
      { label: 'Recetas atendidas', value: rows.filter((r) => !r.voided).length, type: 'int' },
      { label: 'Médicos distintos', value: doctors, type: 'int' },
      { label: 'Anuladas', value: rows.filter((r) => r.voided).length, type: 'int' }
    ],
    tables: [{ title: 'Registro de recetas', columns, rows: out, flags, empty: 'No se registraron ventas con receta en el periodo.' }],
    notes: [
      'Las ventas anuladas aparecen tachadas (el producto volvió al stock).',
      'Cantidades en la unidad vendida (caja, blíster o unidad).'
    ],
    signatures: directorSignature(director),
    orientation: 'landscape'
  }
}

// ---------- Registro de sustancias controladas ----------

export function controlledRegistry(ctx: ReportContext, director: string | null): BuiltReport {
  const sql = ctx.db.$client
  const rows = sql
    .prepare(
      `SELECT cr.recorded_at, s.doc_type, s.series, s.number, ${VOIDED} AS voided, pr.name, pr.dci, pr.concentration, pr.dosage_form,
              pr.sanitary_registration, pr.base_unit_name, l.lot_code, l.expiry_date, cr.qty_base,
              rx.patient_name, rx.patient_doc_number, rx.doctor_name, rx.doctor_cmp, rx.special_prescription_number, rx.prescription_date,
              ap.full_name AS approver, ap.cqfp
       FROM controlled_records cr JOIN sales s ON s.id = cr.sale_id JOIN products pr ON pr.id = cr.product_id
       JOIN lots l ON l.id = cr.lot_id JOIN prescriptions rx ON rx.id = cr.prescription_id JOIN profiles ap ON ap.id = cr.approved_by
       WHERE s.branch_id = @branch AND cr.deleted_at IS NULL AND s.deleted_at IS NULL AND s.issue_date BETWEEN @from AND @to
       ORDER BY cr.recorded_at, s.series, s.number`
    )
    .all({ branch: ctx.branch.id, from: ctx.q.from, to: ctx.q.to }) as {
    recorded_at: string
    doc_type: string
    series: string
    number: number
    voided: number
    name: string
    dci: string | null
    concentration: string | null
    dosage_form: string | null
    sanitary_registration: string | null
    base_unit_name: string
    lot_code: string
    expiry_date: string
    qty_base: number
    patient_name: string
    patient_doc_number: string | null
    doctor_name: string
    doctor_cmp: string
    special_prescription_number: string | null
    prescription_date: string
    approver: string
    cqfp: string | null
  }[]
  const columns: ReportColumn[] = [
    { header: 'N.°', type: 'int', width: 6 },
    { header: 'Fecha y hora', type: 'datetime', width: 17 },
    { header: 'Comprobante', type: 'code', width: 16 },
    { header: 'Producto', type: 'text', width: 24 },
    { header: 'DCI y concentración', type: 'text', width: 22 },
    { header: 'Reg. sanitario', type: 'code', width: 12 },
    { header: 'Lote', type: 'code', width: 11 },
    { header: 'Vence', type: 'date', width: 11 },
    { header: 'Cantidad', type: 'qty', width: 9 },
    { header: 'Unidad', type: 'text', width: 9 },
    { header: 'Receta especial', type: 'code', width: 11 },
    { header: 'Fecha receta', type: 'date', width: 11 },
    { header: 'Paciente', type: 'text', width: 22 },
    { header: 'DNI', type: 'code', width: 10 },
    { header: 'Médico (CMP)', type: 'text', width: 24 },
    { header: 'Aprobó Q.F. (CQFP)', type: 'text', width: 22 },
    { header: 'Estado', type: 'text', width: 10 }
  ]
  const flags: RowFlag[] = rows.map((r) => (r.voided ? 'anulada' : null))
  const out: ReportCell[][] = rows.map((r, i) => [
    i + 1,
    r.recorded_at,
    docNumber(r.series, r.number),
    r.name,
    [r.dci, r.concentration, r.dosage_form].filter(Boolean).join(' ') || null,
    r.sanitary_registration,
    r.lot_code,
    r.expiry_date,
    r.qty_base,
    r.base_unit_name,
    r.special_prescription_number,
    r.prescription_date,
    r.patient_name,
    r.patient_doc_number,
    `${r.doctor_name} (${r.doctor_cmp})`,
    r.cqfp ? `${r.approver} (${r.cqfp})` : r.approver,
    r.voided ? 'Anulada' : 'Dispensada'
  ])

  // Balance por producto controlado (stock físico derivado del kardex).
  const balance = sql
    .prepare(
      `SELECT pr.internal_code, pr.name, pr.dci, pr.concentration, pr.base_unit_name,
              COALESCE(SUM(CASE WHEN m.occurred_at < @start THEN m.qty_base END), 0) AS open,
              COALESCE(SUM(CASE WHEN m.occurred_at >= @start AND m.qty_base > 0 THEN m.qty_base END), 0) AS ins,
              COALESCE(SUM(CASE WHEN m.occurred_at >= @start AND m.qty_base < 0 THEN -m.qty_base END), 0) AS outs,
              COALESCE(SUM(CASE WHEN m.occurred_at >= @start AND m.type = 'venta' THEN -m.qty_base END), 0) AS sold
       FROM products pr JOIN inventory_movements m ON m.product_id = pr.id AND m.branch_id = @branch AND m.deleted_at IS NULL AND m.occurred_at < @end
       -- Controlado hoy, o que lo fue: tiene dispensaciones registradas (el libro no depende de la clasificación actual).
       WHERE (pr.sale_condition = 'controlado' OR EXISTS (SELECT 1 FROM controlled_records cr WHERE cr.product_id = pr.id AND cr.deleted_at IS NULL))
         AND pr.deleted_at IS NULL
       GROUP BY pr.id ORDER BY pr.name`
    )
    .all({ branch: ctx.branch.id, start: limaDayStartUtc(ctx.q.from), end: limaDayEndUtc(ctx.q.to) }) as {
    internal_code: string
    name: string
    dci: string | null
    concentration: string | null
    base_unit_name: string
    open: number
    ins: number
    outs: number
    sold: number
  }[]
  const balCols: ReportColumn[] = [
    { header: 'Código', type: 'code', width: 10 },
    { header: 'Producto', type: 'text', width: 30 },
    { header: 'DCI y concentración', type: 'text', width: 26 },
    { header: 'Unidad', type: 'text', width: 9 },
    { header: 'Saldo inicial', type: 'qty', width: 11 },
    { header: 'Ingresos', type: 'qty', width: 10 },
    { header: 'Egresos', type: 'qty', width: 10 },
    { header: 'De ellos, ventas', type: 'qty', width: 11 },
    { header: 'Saldo final', type: 'qty', width: 11 }
  ]
  const balRows: ReportCell[][] = balance.map((b) => [
    b.internal_code, b.name, [b.dci, b.concentration].filter(Boolean).join(' ') || null, b.base_unit_name,
    b.open, b.ins, b.outs, b.sold, b.open + b.ins - b.outs
  ])
  const valid = rows.filter((r) => !r.voided)
  return {
    subtitle: 'Dispensación de estupefacientes y psicotrópicos por lote, con receta especial y aprobación del Químico Farmacéutico.',
    filters: [],
    summary: [
      { label: 'Dispensaciones', value: valid.length, type: 'int' },
      { label: 'Productos controlados', value: balance.length, type: 'int' },
      { label: 'Unidades dispensadas', value: sumInt(valid.map((r) => r.qty_base)), type: 'int' },
      { label: 'Anuladas', value: rows.length - valid.length, type: 'int' }
    ],
    tables: [
      { title: 'Dispensación', columns, rows: out, flags, empty: 'No se dispensaron productos controlados en el periodo.' },
      {
        title: 'Balance por producto',
        columns: balCols,
        rows: balRows,
        empty: 'No hay productos controlados con movimientos.',
        notes: ['Saldo final = saldo inicial + ingresos − egresos. Los egresos incluyen ventas, bajas, mermas y ajustes; los ingresos, compras y anulaciones de venta.']
      }
    ],
    notes: [
      'Cantidades en unidad base. Las ventas anuladas aparecen tachadas: el producto volvió al mismo lote.',
      'Formato interno de apoyo al libro oficial de control. Validar con el Director Técnico el formato exigido por DIGEMID.'
    ],
    signatures: directorSignature(director),
    orientation: 'landscape'
  }
}

// ---------- Observatorio de precios DIGEMID ----------

interface UnitPrice {
  product_id: string
  name: string
  factor: number
  is_base: number
  price: number | null
}

export function digemidPrices(ctx: ReportContext, director: string | null): BuiltReport {
  const sql = ctx.db.$client
  const end = limaDayEndUtc(ctx.q.to)
  // Precio vigente al cierre del periodo: si el precio cambió después, el valor anterior al primer cambio posterior.
  const units = sql
    .prepare(
      `SELECT u.product_id, u.name, u.factor, u.is_base,
              CASE WHEN EXISTS (SELECT 1 FROM price_history h WHERE h.unit_id = u.id AND h.deleted_at IS NULL AND h.changed_at >= @end)
                   THEN (SELECT h.old_price_cents FROM price_history h WHERE h.unit_id = u.id AND h.deleted_at IS NULL AND h.changed_at >= @end
                         ORDER BY h.changed_at, h.id LIMIT 1)
                   ELSE u.price_cents END AS price
       FROM product_units u
       -- Activa hoy, o modificada después del cierre (pudo estar activa entonces; no hay historial de activación).
       WHERE u.deleted_at IS NULL AND (u.active = 1 OR u.updated_at >= @end) AND u.factor > 0 AND u.created_at < @end
       ORDER BY u.product_id, u.factor`
    )
    .all({ end }) as UnitPrice[]
  const byProduct = new Map<string, UnitPrice[]>()
  for (const u of units) {
    // Precio 0 = esa unidad no se vende (misma regla que el punto de venta): no cuenta como precio ni como empaque.
    if (u.price === null || u.price <= 0) continue
    const list = byProduct.get(u.product_id) ?? []
    list.push(u)
    byProduct.set(u.product_id, list)
  }
  const products = sql
    .prepare(
      `SELECT pr.id, pr.internal_code, pr.digemid_code, pr.name, pr.dci, pr.concentration, pr.dosage_form, pr.presentation,
              pr.sanitary_registration, pr.base_unit_name, lab.name AS laboratory
       FROM products pr LEFT JOIN laboratories lab ON lab.id = pr.laboratory_id
       WHERE pr.deleted_at IS NULL AND (pr.active = 1 OR pr.updated_at >= @end) AND pr.created_at < @end
       ORDER BY pr.name`
    )
    .all({ end }) as {
    id: string
    internal_code: string
    digemid_code: string | null
    name: string
    dci: string | null
    concentration: string | null
    dosage_form: string | null
    presentation: string | null
    sanitary_registration: string | null
    base_unit_name: string
    laboratory: string | null
  }[]
  const columns: ReportColumn[] = [
    { header: 'CodProd', type: 'code', width: 10 },
    { header: 'Nombre del producto', type: 'text', width: 34 },
    { header: 'Concentración', type: 'text', width: 14 },
    { header: 'Forma farmacéutica', type: 'text', width: 18 },
    { header: 'Presentación', type: 'text', width: 20 },
    { header: 'Laboratorio', type: 'text', width: 20 },
    { header: 'Registro sanitario', type: 'code', width: 14 },
    { header: 'Unidades por empaque', type: 'int', width: 10 },
    { header: 'Precio por empaque', type: 'money', width: 11 },
    { header: 'Precio unitario', type: 'money', width: 11 }
  ]
  const rows: ReportCell[][] = []
  const missingCode: ReportCell[][] = []
  const noPrice: ReportCell[][] = []
  for (const p of products) {
    const list = byProduct.get(p.id) ?? []
    const base = list.find((u) => u.is_base) ?? list[0]
    const pack = list.reduce<UnitPrice | undefined>((a, u) => (!a || u.factor > a.factor ? u : a), undefined)
    const unitPrice = base && base.price !== null ? (base.factor === 1 ? base.price : divRound(base.price, base.factor)) : null
    if (!p.digemid_code?.trim()) {
      missingCode.push([p.internal_code, p.name, [p.dci, p.concentration].filter(Boolean).join(' ') || null, p.laboratory, p.sanitary_registration])
      continue
    }
    if (!pack || !unitPrice) {
      noPrice.push([p.digemid_code, p.name, p.laboratory])
      continue
    }
    rows.push([
      p.digemid_code.trim(),
      p.name,
      p.concentration,
      p.dosage_form,
      p.presentation ?? `${pack.name} x ${pack.factor} ${p.base_unit_name}`,
      p.laboratory,
      p.sanitary_registration,
      pack.factor,
      pack.price,
      unitPrice
    ])
  }
  const code = getSetting<string>(ctx.db, 'digemid.codigo_establecimiento', '')
  const month = new Intl.DateTimeFormat('es-PE', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ctx.q.to}T12:00:00Z`))
  return {
    subtitle: `Precios de venta al público vigentes al cierre de ${month}, por código del Catálogo de Productos Farmacéuticos de DIGEMID.`,
    filters: code ? [{ label: 'Código de establecimiento', value: code }] : [],
    summary: [
      { label: 'Productos a reportar', value: rows.length, type: 'int' },
      { label: 'Sin código DIGEMID', value: missingCode.length, type: 'int', tone: missingCode.length ? 'alerta' : 'normal' },
      { label: 'Sin precio', value: noPrice.length, type: 'int', tone: noPrice.length ? 'alerta' : 'normal' }
    ],
    tables: [
      {
        title: 'Precios',
        columns,
        rows,
        empty: 'Ningún producto activo tiene código DIGEMID registrado.',
        plain: true,
        notes: ['Hoja lista para subir: encabezados en la fila 1, sin membrete. Precios en soles con IGV.']
      },
      {
        title: 'Sin código DIGEMID',
        columns: [
          { header: 'Código interno', type: 'code', width: 12 },
          { header: 'Producto', type: 'text', width: 34 },
          { header: 'DCI y concentración', type: 'text', width: 26 },
          { header: 'Laboratorio', type: 'text', width: 20 },
          { header: 'Registro sanitario', type: 'code', width: 14 }
        ],
        rows: missingCode,
        empty: 'Todos los productos activos tienen código DIGEMID.',
        notes: ['Busque el código en el Catálogo de Productos Farmacéuticos de DIGEMID y regístrelo en la ficha del producto.']
      },
      {
        title: 'Sin precio',
        columns: [
          { header: 'CodProd', type: 'code', width: 10 },
          { header: 'Producto', type: 'text', width: 34 },
          { header: 'Laboratorio', type: 'text', width: 20 }
        ],
        rows: noPrice,
        empty: 'Todos los productos con código tienen precio.'
      }
    ],
    notes: [
      'Precio unitario: precio de la unidad mínima de venta (si no se vende por unidad, el precio del empaque menor dividido entre sus unidades).',
      'Para meses cerrados se reconstruye el precio con el historial de precios; un producto o empaque desactivado después del cierre se incluye igual.',
      'El formato de carga del Observatorio no está confirmado: valide las columnas con la plantilla vigente de DIGEMID antes de subirlo.'
    ],
    signatures: directorSignature(director),
    orientation: 'landscape'
  }
}
