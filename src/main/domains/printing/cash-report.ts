import type { CashMethodLine, CashSessionSummary } from '../../../shared/cash'
import { formatLimaDateTime } from '../../../shared/dates'
import { formatSoles } from '../../../shared/money'
import { SALE_PAYMENT_METHODS, type IssuerInfo } from '../../../shared/sales'

function escapeHtml(value: string | number): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

const money = (value: number | null): string => value === null ? '—' : escapeHtml(formatSoles(value))
const field = (label: string, value: string | number | null): string =>
  value === null ? '' : `<p><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</p>`

const columns = [
  ['Apertura', 'openingCents'], ['Ventas', 'salesCents'], ['Devoluciones', 'refundsCents'],
  ['Ingresos', 'ingresosCents'], ['Egresos', 'egresosCents'], ['Esperado', 'expectedCents'],
  ['Contado', 'countedCents'], ['Diferencia', 'differenceCents']
] as const satisfies readonly (readonly [string, keyof CashMethodLine])[]

/** Reporte interno autocontenido, con importes del resumen y fechas en Lima. */
export async function renderCashReportHtml(
  summary: CashSessionSummary,
  issuer: IssuerInfo,
  format: '80mm' | 'A4'
): Promise<string> {
  const closed = summary.status === 'cerrada'
  const methods = summary.methods.filter((m) => m.method === 'efectivo' || columns.some(([, key]) => (m[key] ?? 0) !== 0))
  if (!methods.some((m) => m.method === 'efectivo')) {
    methods.unshift({
      method: 'efectivo', openingCents: 0, salesCents: 0, refundsCents: 0,
      ingresosCents: 0, egresosCents: 0, expectedCents: 0,
      countedCents: closed ? 0 : null, differenceCents: closed ? 0 : null
    })
  }
  const value = (m: CashMethodLine, key: typeof columns[number][1]): string =>
    money(!closed && (key === 'countedCents' || key === 'differenceCents') ? null : m[key])
  // En térmica, cada medio lleva una tabla vertical para conservar importes legibles en 72 mm.
  const breakdown = format === 'A4'
    ? `<table aria-label="Arqueo por medio de pago">
        <thead><tr><th>Medio de pago</th>${columns.map(([label]) => `<th class="numeric">${escapeHtml(label)}</th>`).join('')}</tr></thead>
        <tbody>${methods.map((m) => `<tr><th scope="row">${escapeHtml(SALE_PAYMENT_METHODS[m.method])}</th>${columns.map(([, key]) => `<td class="numeric">${value(m, key)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`
    : methods.map((m) => `<article class="method">
        <table aria-label="${escapeHtml(SALE_PAYMENT_METHODS[m.method])}">
          <thead><tr><th colspan="2">${escapeHtml(SALE_PAYMENT_METHODS[m.method])}</th></tr></thead>
          <tbody>${columns.map(([label, key]) => `<tr><th scope="row">${escapeHtml(label)}</th><td class="numeric">${value(m, key)}</td></tr>`).join('')}</tbody>
        </table>
      </article>`).join('')
  const difference = closed ? summary.differenceCents : null
  const result = difference === null ? 'Pendiente de cierre' : difference > 0 ? 'SOBRANTE' : difference < 0 ? 'FALTANTE' : 'SIN DIFERENCIA'

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>REPORTE DE CAJA</title>
  <style>
    ${format === '80mm' ? '@page { size: 80mm auto; margin: 0; }' : '@page { size: A4; margin: 12mm; }'}
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { font-family: ${format === '80mm' ? 'monospace' : 'Arial, sans-serif'}; font-size: ${format === '80mm' ? '11px' : '12px'}; line-height: 1.35; }
    .receipt { ${format === '80mm' ? 'width: 72mm; margin: 0 auto; padding: 3mm 0;' : 'width: 100%;'} overflow-wrap: anywhere; }
    p { margin: 3px 0; }
    h1, h2 { margin: 4px 0; font-size: ${format === '80mm' ? '14px' : '18px'}; }
    .header { text-align: center; }
    .logo { display: block; max-height: 18mm; max-width: 50mm; object-fit: contain; margin: 0 auto 2mm; }
    section, .footer { border-top: 1px ${format === '80mm' ? 'dashed' : 'solid'}; margin-top: 3mm; padding-top: 2mm; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { padding: ${format === '80mm' ? '2px 1px' : '6px 3px'}; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    thead th { border-bottom: 1px solid; }
    thead { display: table-header-group; }
    tr, .method, .difference, .signatures { break-inside: avoid; }
    .numeric { text-align: right; }
    .difference { border: 2px solid; padding: 3mm; margin-top: 3mm; font-size: 14px; font-weight: bold; text-align: center; }
    .notes { white-space: pre-wrap; }
    .signatures { display: flex; gap: 6mm; padding-top: 14mm; text-align: center; }
    .signatures p { flex: 1; border-top: 1px solid; padding-top: 2mm; }
  </style>
</head>
<body>
<main class="receipt">
  <header class="header">
    ${issuer.logo ? `<img class="logo" alt="" src="${escapeHtml(issuer.logo)}">` : ''}
    ${issuer.tradeName ? `<h1>${escapeHtml(issuer.tradeName)}</h1>` : ''}
    <h2>${escapeHtml(issuer.businessName)}</h2>
    ${field('RUC', issuer.ruc)}
    <h2>REPORTE DE CAJA</h2>
  </header>
  <section aria-label="Datos de caja">
    ${field('PC', summary.terminalName)}
    ${field('Usuario', summary.userName)}
    ${field('Apertura', formatLimaDateTime(summary.openedAt))}
    ${field('Cierre', closed && summary.closedAt ? formatLimaDateTime(summary.closedAt) : 'Pendiente')}
    ${field('Cerrado por', closed ? summary.closedByName : null)}
    ${field('Estado', closed ? 'CERRADA' : 'ABIERTA')}
    ${!closed ? '<p><strong>Reporte parcial</strong></p>' : ''}
    ${summary.reopenedAt ? field('Reabierta', formatLimaDateTime(summary.reopenedAt)) : ''}
  </section>
  <section aria-label="Arqueo">
    <h2>Arqueo por medio de pago</h2>
    ${breakdown}
    <div class="difference">Total de diferencias: ${money(difference)} · ${escapeHtml(result)}</div>
    ${field('N.° de ventas', summary.salesCount)}
    ${field('N.° de anulaciones', summary.voidsCount)}
    ${field('Total de ventas', formatSoles(summary.salesTotalCents))}
  </section>
  <section aria-label="Movimientos">
    <h2>Ingresos y egresos</h2>
    ${summary.movements.length === 0 ? '<p>Sin movimientos</p>' : `<table>
      <thead><tr><th>Fecha y hora / usuario</th><th>Tipo / motivo</th><th class="numeric">Monto</th></tr></thead>
      <tbody>${summary.movements.map((m) => `<tr>
        <td>${escapeHtml(formatLimaDateTime(m.occurredAt))}<br>${escapeHtml(m.userName)}</td>
        <td>${escapeHtml(m.type === 'ingreso' ? 'Ingreso' : 'Egreso')}<br>${escapeHtml(m.reason)}</td>
        <td class="numeric">${money(m.amountCents)}</td>
      </tr>`).join('')}</tbody>
    </table>`}
  </section>
  <section aria-label="Observaciones">
    <h2>Observaciones</h2>
    <p class="notes">${escapeHtml(summary.closingNotes ?? 'Sin observaciones')}</p>
  </section>
  <footer class="footer signatures"><p>Cajero</p><p>Supervisor</p></footer>
</main>
</body>
</html>`
}
