import { describe, expect, it } from 'vitest'
import { renderReportHtml, reportFooterHtml } from '../../src/main/domains/reports/pdf'
import { AppError } from '../../src/shared/errors'
import { REPORT_PDF_MAX_ROWS, type ReportDoc } from '../../src/shared/reports'

function document(): ReportDoc {
  return {
    reportId: 'ventas_detalle', title: 'Reporte', subtitle: null, from: '2026-11-13', to: '2026-11-13',
    branchId: 'branch', branchName: 'Lima', issuer: { businessName: 'Farmacia', tradeName: null, ruc: '20100070970', address: '', sanitaryAuthorization: null, technicalDirector: null, logo: null },
    generatedAt: '2026-11-14T04:59:00.000Z', generatedBy: 'Ana', filters: [], summary: [], notes: [], signatures: [],
    orientation: 'landscape', withCosts: false,
    tables: [{ title: 'Detalle', columns: [{ header: 'Cliente', type: 'text' }, { header: 'Total', type: 'money' }], rows: [['Juan', 12345]], totals: ['TOTAL', 12345], empty: 'Sin datos' }]
  }
}
const attack = '<script>alert("X&Y")</script>\' '
const escaped = '&lt;script&gt;alert(&quot;X&amp;Y&quot;)&lt;/script&gt;&#39; '

describe('PDF HTML: seguridad y proyección de columnas', () => {
  it.each(['cliente', 'título de tabla', 'notas', 'firmas', 'emisor', 'metadatos', 'encabezados', 'resumen'])(
    'escapa texto hostil en %s', place => {
      const d = document()
      if (place === 'cliente') d.tables[0]!.rows[0]![0] = attack
      if (place === 'título de tabla') { d.tables[0]!.title = attack; d.tables.push({ ...d.tables[0]!, title: 'Otra' }) }
      if (place === 'notas') { d.notes = [attack]; d.tables[0]!.notes = [attack] }
      if (place === 'firmas') d.signatures = [attack]
      if (place === 'emisor') d.issuer = { businessName: attack, tradeName: `Comercial ${attack}`, address: attack, ruc: attack, technicalDirector: attack, sanitaryAuthorization: attack, logo: null }
      if (place === 'metadatos') { d.title = attack; d.subtitle = attack; d.branchName = attack; d.generatedBy = attack; d.filters = [{ label: attack, value: attack }] }
      if (place === 'encabezados') d.tables[0]!.columns[0]!.header = attack
      if (place === 'resumen') d.summary = [{ label: attack, value: attack, type: 'text' }]
      const html = renderReportHtml(d)
      expect(html).toContain(escaped)
      expect(html).not.toMatch(/<script\b/i)
      expect(html).not.toContain(attack)
    }
  )
  it('incluye CSP restrictiva y no carga recursos activos', () => {
    const html = renderReportHtml(document())
    expect(html).toContain('http-equiv="Content-Security-Policy"')
    expect(html).toContain("default-src 'none'")
    expect(html).not.toMatch(/<(script|iframe|object|link)\b/i)
  })
  it('elimina columnas hide incluso con valores y total no cero', () => {
    const d = document()
    d.tables[0]!.columns.push({ header: 'Secreto invisible', type: 'text', pdf: 'hide' })
    d.tables[0]!.rows[0]!.push('VALOR_SECRETO')
    d.tables[0]!.totals!.push('TOTAL_SECRETO')
    const html = renderReportHtml(d)
    for (const s of ['Secreto invisible', 'VALOR_SECRETO', 'TOTAL_SECRETO']) expect(html).not.toContain(s)
  })
  it('oculta auto cuando todas las celdas y el total son cero o vacíos', () => {
    const d = document()
    d.tables[0]!.columns.push({ header: 'Impuesto ausente', type: 'money', pdf: 'auto' })
    d.tables[0]!.rows = [['A', 1, 0], ['B', 2, null], ['C', 3, '']]
    d.tables[0]!.totals = ['TOTAL', 6, 0]
    expect(renderReportHtml(d)).not.toContain('Impuesto ausente')
  })
  it.each(['celda positiva', 'celda negativa', 'total', 'código cero'])('conserva auto si hay %s', scenario => {
    const d = document()
    d.tables[0]!.columns.push({ header: 'Dato presente', type: 'code', pdf: 'auto' })
    d.tables[0]!.rows[0]!.push(scenario === 'total' ? 0 : scenario === 'celda positiva' ? 1 : scenario === 'celda negativa' ? -1 : '0')
    d.tables[0]!.totals!.push(scenario === 'total' ? 1 : null)
    expect(renderReportHtml(d)).toContain('Dato presente')
  })
  it('colspan de totales se recalcula después de ocultar columnas', () => {
    const d = document()
    d.tables[0] = { title: 'Prueba', columns: [
      { header: 'Etiqueta', type: 'text' }, { header: 'Oculta', type: 'text', pdf: 'hide' },
      { header: 'Descripción', type: 'text' }, { header: 'Importe', type: 'money' }
    ], rows: [['A', 'secreto', 'B', 123]], totals: ['TOTAL', null, null, 123], empty: '' }
    const total = renderReportHtml(d).match(/<tr class="totals">(.*?)<\/tr>/s)![1]!
    expect(total).toContain('<td colspan="2">TOTAL</td>')
    expect(total.match(/<td\b/g)).toHaveLength(2)
  })
  it('limita filas sobre el documento completo con AppError en español', () => {
    const d = document()
    d.tables[0]!.rows = Array.from({ length: REPORT_PDF_MAX_ROWS }, () => ['A', 1])
    d.tables.push({ ...d.tables[0]!, rows: [['B', 2]] })
    expect(() => renderReportHtml(d)).toThrow(AppError)
    expect(() => renderReportHtml(d)).toThrow(expect.objectContaining({ code: 'REGLA_NEGOCIO', message: expect.stringMatching(/Elija un periodo más corto.*Excel/) }))
  })
  it('admite exactamente el máximo de filas', () => {
    const d = document()
    d.tables[0]!.rows = Array.from({ length: REPORT_PDF_MAX_ROWS }, () => ['A', 1])
    expect(renderReportHtml(d).match(/<tr>/g)).toHaveLength(REPORT_PDF_MAX_ROWS + 1)
  })
  it('tabla vacía escapa el mensaje y usa solo el ancho de columnas visibles', () => {
    const d = document()
    d.tables[0]!.rows = []
    d.tables[0]!.empty = attack
    d.tables[0]!.columns[1]!.pdf = 'hide'
    expect(renderReportHtml(d)).toContain(`<td class="empty" colspan="1">${escaped}</td>`)
  })
  it('marca anuladas y negativas sin volver a cambiar el signo del importe', () => {
    const d = document()
    d.tables[0]!.rows = [['Anulada', 118], ['NC', -118]]
    d.tables[0]!.flags = ['anulada', 'negativa']
    const html = renderReportHtml(d)
    expect(html).toContain('<tr class="voided">')
    expect(html).toContain('<tr class="negative">')
    expect(html).toContain('text-decoration: line-through')
    expect(html).toContain('-S/ 1.18')
  })
  it('presenta fecha, hora de Lima, microcostos y porcentajes con sus escalas correctas', () => {
    const d = document()
    d.tables[0] = { title: 'Tipos', columns: [
      { header: 'Fecha', type: 'date' }, { header: 'Hora', type: 'datetime' },
      { header: 'Costo', type: 'unitCost' }, { header: 'Margen', type: 'percent' },
      { header: 'Código', type: 'code' }
    ], rows: [['2026-11-13', '2026-11-14T04:59:00.000Z', 1234567, 1800, '000042']], empty: '' }
    const html = renderReportHtml(d)
    expect(html).toContain('13/11/2026, 23:59')
    expect(html).toContain('S/ 1.2346')
    expect(html).toContain('18.0 %')
    expect(html).toContain('000042')
  })
  it('pie escapa título y emisor conservando pageNumber y totalPages', () => {
    const d = document()
    d.title = attack
    d.issuer.businessName = attack
    const footer = reportFooterHtml(d)
    expect(footer.split(escaped)).toHaveLength(3)
    expect(footer).not.toMatch(/<script\b/i)
    expect(footer).toContain('class="pageNumber"')
    expect(footer).toContain('class="totalPages"')
    expect(footer).toContain('13/11/2026')
    expect(footer).toContain('23:59')
  })
})
