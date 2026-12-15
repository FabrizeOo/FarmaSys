import { AppError } from '@shared/errors'
import { formatLimaDateTime } from '@shared/dates'
import {
  formatReportCell,
  formatReportDate,
  formatSummaryValue,
  isNumericColumn,
  REPORT_PDF_MAX_ROWS,
  type ReportDoc,
  type ReportTable
} from '@shared/reports'

function esc(value: string | number): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function period(doc: ReportDoc): string {
  return doc.from === doc.to ? formatReportDate(doc.from) : `${formatReportDate(doc.from)} al ${formatReportDate(doc.to)}`
}

/** Tamaño de letra según la cantidad de columnas (las tablas anchas se compactan para caber en A4). */
function tableFontPt(t: ReportTable): number {
  const n = t.columns.length
  return n > 18 ? 6.4 : n > 14 ? 7 : n > 10 ? 7.8 : 8.6
}

const isBlank = (v: unknown) => v === null || v === '' || v === 0

/** Quita las columnas que no van en PDF ('hide', o 'auto' sin ningún dato). */
function pdfColumns(t: ReportTable): ReportTable {
  const keep = t.columns
    .map((c, k) => ({ c, k }))
    .filter(({ c, k }) => c.pdf !== 'hide' && !(c.pdf === 'auto' && t.rows.every((r) => isBlank(r[k])) && isBlank(t.totals?.[k] ?? null)))
    .map(({ k }) => k)
  if (keep.length === t.columns.length) return t
  // La etiqueta de totales vive en la columna 0, que nunca se oculta.
  return {
    ...t,
    columns: keep.map((k) => t.columns[k]!),
    rows: t.rows.map((r) => keep.map((k) => r[k] ?? null)),
    totals: t.totals ? keep.map((k) => t.totals![k] ?? null) : t.totals
  }
}

function renderTable(source: ReportTable, showTitle: boolean): string {
  const t = pdfColumns(source)
  const totalWidth = t.columns.reduce((a, c) => a + (c.width ?? 12), 0)
  const colgroup = t.columns.map((c) => `<col style="width:${(((c.width ?? 12) / totalWidth) * 100).toFixed(2)}%">`).join('')
  const head = t.columns.map((c) => `<th class="${isNumericColumn(c.type) ? 'num' : ''}">${esc(c.header)}</th>`).join('')
  const body = t.rows.length
    ? t.rows
        .map((row, i) => {
          const flag = t.flags?.[i]
          const cls = flag === 'anulada' ? ' class="voided"' : flag === 'negativa' ? ' class="negative"' : ''
          return `<tr${cls}>${t.columns
            .map((c, k) => {
              const v = row[k] ?? null
              const neg = typeof v === 'number' && v < 0 && (c.type === 'money' || c.type === 'unitCost')
              const classes = [isNumericColumn(c.type) ? 'num' : '', c.type === 'code' ? 'code' : '', c.type === 'date' ? 'nowrap' : '', neg ? 'red' : ''].filter(Boolean).join(' ')
              return `<td${classes ? ` class="${classes}"` : ''}>${esc(formatReportCell(v, c.type))}</td>`
            })
            .join('')}</tr>`
        })
        .join('')
    : `<tr><td class="empty" colspan="${t.columns.length}">${esc(t.empty)}</td></tr>`
  let totals = ''
  if (t.totals && t.rows.length) {
    const firstValue = t.totals.findIndex((v, k) => k > 0 && v !== null)
    const span = firstValue > 1 ? firstValue : 1
    const cells = [`<td colspan="${span}">${esc(String(t.totals[0] ?? 'TOTAL'))}</td>`]
    for (let k = span; k < t.columns.length; k++) {
      const c = t.columns[k]!
      cells.push(`<td class="${isNumericColumn(c.type) ? 'num' : ''}">${esc(formatReportCell(t.totals[k] ?? null, c.type))}</td>`)
    }
    // Fila final del cuerpo (no tfoot): Chromium repite el tfoot en cada página.
    totals = `<tr class="totals">${cells.join('')}</tr>`
  }
  const notes = t.notes?.length ? `<ul class="notes">${t.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''
  return `<section class="block">
    ${showTitle ? `<h2>${esc(t.title)}</h2>` : ''}
    <table style="font-size:${tableFontPt(t)}pt"><colgroup>${colgroup}</colgroup>
      <thead><tr>${head}</tr></thead>
      <tbody>${body}${totals}</tbody>
    </table>
    ${notes}
  </section>`
}

/** Documento HTML autocontenido (sin scripts ni recursos externos) para imprimir el reporte en A4. */
export function renderReportHtml(doc: ReportDoc): string {
  const rowCount = doc.tables.reduce((a, t) => a + t.rows.length, 0)
  if (rowCount > REPORT_PDF_MAX_ROWS) {
    throw new AppError(
      'REGLA_NEGOCIO',
      `El reporte tiene ${rowCount.toLocaleString('en-US')} filas, demasiadas para un PDF. Elija un periodo más corto o expórtelo a Excel.`
    )
  }
  const i = doc.issuer
  const issuerLines = [
    i.tradeName && i.tradeName !== i.businessName ? i.businessName : null,
    i.ruc ? `RUC ${i.ruc}` : null,
    i.address || null,
    i.sanitaryAuthorization ? `Autorización sanitaria ${i.sanitaryAuthorization}` : null
  ].filter((x): x is string => !!x)
  const meta: [string, string][] = [
    ['Periodo', period(doc)],
    ['Sucursal', doc.branchName],
    ...doc.filters.map((f) => [f.label, f.value] as [string, string]),
    ['Generado', `${formatLimaDateTime(doc.generatedAt)} · ${doc.generatedBy}`]
  ]
  const summary = doc.summary.length
    ? `<div class="kpis">${doc.summary
        .map((s) => `<div class="kpi${s.tone === 'alerta' ? ' alert' : ''}"><span>${esc(s.label)}</span><strong>${esc(formatSummaryValue(s))}</strong></div>`)
        .join('')}</div>`
    : ''
  const tables = doc.tables.map((t) => renderTable(t, doc.tables.length > 1)).join('')
  const notes = doc.notes.length ? `<section class="general-notes"><h3>Notas</h3><ul class="notes">${doc.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></section>` : ''
  const signatures = doc.signatures.length
    ? `<section class="signatures">${doc.signatures.map((s) => `<div><span></span><p>${esc(s)}</p></div>`).join('')}</section>`
    : ''

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${esc(doc.title)}</title>
<style>
  :root { --brand: #0f766e; --brand-dark: #134e4a; --soft: #e6f4f1; --zebra: #f6f8f9; --line: #d5dce1; --muted: #5b6770; --alert: #b42318; --alert-soft: #fdecea; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: "Segoe UI", Arial, Helvetica, sans-serif; color: #1f2933; font-size: 9pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  header.letterhead { display: flex; justify-content: space-between; align-items: flex-start; gap: 8mm; padding-bottom: 3mm; border-bottom: 2px solid var(--brand); }
  header.letterhead .logo { flex: none; max-height: 20mm; max-width: 40mm; object-fit: contain; }
  .issuer { flex: 1; }
  .issuer h1 { margin: 0 0 1mm; font-size: 16pt; color: var(--brand); letter-spacing: -0.2pt; }
  .issuer p { margin: 0.4mm 0; font-size: 8pt; color: var(--muted); }
  .meta { min-width: 70mm; max-width: 110mm; border: 1px solid var(--line); border-radius: 2mm; padding: 2mm 3mm; font-size: 8pt; }
  .meta div { display: flex; gap: 2mm; padding: 0.4mm 0; }
  .meta dt { color: var(--muted); min-width: 18mm; }
  .meta dd { margin: 0; font-weight: 600; }
  .title { margin: 4mm 0 3mm; }
  .title h2 { margin: 0; font-size: 14pt; color: var(--brand-dark); }
  .title p { margin: 1mm 0 0; font-style: italic; color: var(--muted); font-size: 8.5pt; }
  .kpis { display: flex; flex-wrap: wrap; gap: 2.5mm; margin: 0 0 4mm; }
  .kpi { flex: 1 1 32mm; background: var(--soft); border-left: 3px solid var(--brand); border-radius: 1.5mm; padding: 2mm 3mm; }
  .kpi span { display: block; font-size: 6.8pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.3pt; color: var(--muted); }
  .kpi strong { display: block; font-size: 12.5pt; color: var(--brand-dark); margin-top: 0.6mm; font-variant-numeric: tabular-nums; }
  .kpi.alert { background: var(--alert-soft); border-left-color: var(--alert); }
  .kpi.alert strong, .kpi.alert span { color: var(--alert); }
  .block { margin-bottom: 5mm; }
  .block h2 { font-size: 11pt; color: var(--brand-dark); margin: 0 0 1.5mm; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th { background: var(--brand); color: #fff; font-weight: 600; text-align: left; padding: 1.4mm 1.2mm; border: 1px solid var(--brand-dark); vertical-align: bottom; line-height: 1.15; overflow-wrap: anywhere; hyphens: auto; }
  th.num { text-align: right; }
  .nowrap { white-space: nowrap; }
  td { padding: 1mm 1.2mm; border: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; line-height: 1.2; }
  tbody tr:nth-child(even) td { background: var(--zebra); }
  tr { break-inside: avoid; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  td.num { white-space: nowrap; }
  .code { font-family: Consolas, "Courier New", monospace; font-size: 0.95em; }
  .red { color: var(--alert); }
  tr.voided td { color: #9aa3aa; text-decoration: line-through; }
  tr.negative td { font-style: italic; }
  tr.totals td { background: var(--soft) !important; font-weight: 700; color: var(--brand-dark); border-top: 2px solid var(--brand); border-bottom: 2px solid var(--brand); }
  td.empty { text-align: center; font-style: italic; color: var(--muted); padding: 4mm; }
  .notes { margin: 1.5mm 0 0; padding-left: 4mm; color: var(--muted); font-size: 7.5pt; }
  .notes li { margin: 0.5mm 0; }
  .general-notes { break-inside: avoid; margin-top: 2mm; }
  .general-notes h3 { font-size: 8.5pt; margin: 0; color: var(--muted); }
  .signatures { display: flex; justify-content: center; gap: 20mm; margin-top: 22mm; break-inside: avoid; }
  .signatures div { width: 70mm; text-align: center; }
  .signatures span { display: block; border-top: 1px solid #000; }
  .signatures p { margin: 1.5mm 0 0; font-size: 8pt; }
</style>
</head>
<body>
  <header class="letterhead">
    ${i.logo ? `<img class="logo" alt="" src="${esc(i.logo)}">` : ''}
    <div class="issuer">
      <h1>${esc(i.tradeName || i.businessName)}</h1>
      ${issuerLines.map((l) => `<p>${esc(l)}</p>`).join('')}
      ${i.technicalDirector ? `<p>Director Técnico: Q.F. ${esc(i.technicalDirector)}</p>` : ''}
    </div>
    <dl class="meta">${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  </header>
  <div class="title">
    <h2>${esc(doc.title)}</h2>
    ${doc.subtitle ? `<p>${esc(doc.subtitle)}</p>` : ''}
  </div>
  ${summary}
  ${tables}
  ${notes}
  ${signatures}
</body>
</html>`
}

/** Pie de página de Chromium: necesita tamaño de letra explícito y todo el texto escapado. */
export function reportFooterHtml(doc: ReportDoc): string {
  const left = `${doc.title} — ${doc.issuer.tradeName || doc.issuer.businessName} · ${formatLimaDateTime(doc.generatedAt)}`
  return `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:7px;color:#5b6770;width:100%;padding:0 10mm;display:flex;justify-content:space-between;">
    <span>${esc(left)} · FarmaSys</span><span>Página <span class="pageNumber"></span> de <span class="totalPages"></span></span>
  </div>`
}
