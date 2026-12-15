import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { buildReportWorkbook } from '../../src/main/domains/reports/excel'
import type { ReportDoc, ReportTable } from '../../src/shared/reports'

// Documento construido a mano: no usamos builders ni formateadores de reportes como oráculo.
function document(tables?: ReportTable[]): ReportDoc {
  return {
    reportId: 'ventas_detalle', title: 'Ventas & balance', subtitle: 'Periodo de prueba',
    from: '2026-11-01', to: '2026-11-13', branchId: 'branch', branchName: 'Principal',
    issuer: { businessName: 'Farmacia A & B', tradeName: null, ruc: '20100070970', address: 'Lima', sanitaryAuthorization: null, technicalDirector: null, logo: null },
    generatedAt: '2026-11-14T04:59:00.000Z', generatedBy: 'Ana', filters: [],
    summary: [{ label: 'Total', value: 12345, type: 'money' }], notes: ['Nota general'], signatures: [],
    orientation: 'landscape', withCosts: true,
    tables: tables ?? [{
      title: 'Detalle', columns: [
        { header: 'Código', type: 'code' }, { header: 'Monto', type: 'money' },
        { header: 'Costo unitario', type: 'unitCost' }, { header: 'Margen', type: 'percent' },
        { header: 'Fecha', type: 'date' }, { header: 'Instante', type: 'datetime' }
      ],
      rows: [['000042', 12345, 1234567, 1800, '2026-11-13', '2026-11-14T04:59:00.000Z'],
        ['000043', -345, 0, -2500, null, null]], flags: ['anulada', 'negativa'],
      totals: ['TOTAL', 12000, null, null, null, null], empty: 'No hay resultados'
    }]
  }
}
async function read(doc = document()) {
  const wb = new ExcelJS.Workbook()
  // exceljs declara su Buffer como ArrayBuffer; una copia conserva los bytes y evita casts.
  const bytes = Uint8Array.from(await buildReportWorkbook(doc))
  await wb.xlsx.load(bytes.buffer)
  return wb
}
function header(ws: ExcelJS.Worksheet) {
  let found = 0
  ws.eachRow(row => { if (row.getCell(1).value === 'Código') found = row.number })
  expect(found).toBeGreaterThan(0)
  return found
}

describe('Excel de reportes: valores nativos y plantilla independiente', () => {
  it('exporta céntimos como números en soles y mantiene el signo', async () => {
    const ws = (await read()).worksheets[0]!
    const r = header(ws)
    expect(ws.getCell(r + 1, 2).value).toBe(123.45)
    expect(ws.getCell(r + 2, 2).value).toBe(-3.45)
    expect(ws.getCell(r + 1, 2).numFmt).toContain('S/')
  })
  it('convierte costo micro y puntos básicos sin perder escala', async () => {
    const ws = (await read()).worksheets[0]!
    const r = header(ws) + 1
    expect(ws.getCell(r, 3).value).toBe(1.234567)
    expect(ws.getCell(r, 3).numFmt).toContain('0.0000')
    expect(ws.getCell(r, 4).value).toBe(0.18)
    expect(ws.getCell(r, 4).numFmt).toContain('%')
    expect(ws.getCell(r + 1, 4).value).toBe(-0.25)
  })
  it('guarda fecha real y hora de Lima cruzando el día UTC', async () => {
    const ws = (await read()).worksheets[0]!
    const r = header(ws) + 1
    const date = ws.getCell(r, 5).value as Date
    const instant = ws.getCell(r, 6).value as Date
    expect(date).toBeInstanceOf(Date)
    expect(date.toISOString()).toBe('2026-11-13T00:00:00.000Z')
    expect(instant.toISOString()).toBe('2026-11-13T23:59:00.000Z')
  })
  it('conserva códigos con ceros y trata texto parecido a fórmula como texto', async () => {
    const doc = document()
    doc.tables[0]!.rows.push(['=HYPERLINK("https://example.invalid")', null, null, null, null, null])
    const ws = (await read(doc)).worksheets[0]!
    const r = header(ws)
    expect(ws.getCell(r + 1, 1).value).toBe('000042')
    expect(ws.getCell(r + 1, 1).numFmt).toBe('@')
    expect(ws.getCell(r + 3, 1).type).toBe(ExcelJS.ValueType.String)
  })
  it('tacha toda la fila anulada y distingue la nota negativa', async () => {
    const ws = (await read()).worksheets[0]!
    const r = header(ws)
    for (let c = 1; c <= 6; c++) expect(ws.getCell(r + 1, c).font.strike).toBe(true)
    expect(ws.getCell(r + 2, 1).font.strike).not.toBe(true)
    expect(ws.getCell(r + 2, 1).font.italic).toBe(true)
  })
  it('escribe el total proporcionado como importe numérico sin recalcular anuladas', async () => {
    const ws = (await read()).worksheets[0]!
    const r = header(ws) + 3
    expect(ws.getCell(r, 1).value).toBe('TOTAL')
    expect(ws.getCell(r, 2).value).toBe(120)
    expect(ws.getCell(r, 2).font.bold).toBe(true)
  })
  it('sanea nombres, limita a 31 caracteres y resuelve duplicados sin distinguir mayúsculas', async () => {
    const source = document().tables[0]!
    const wb = await read(document(['A:/\\?*[]B', 'a b', 'x'.repeat(60), 'x'.repeat(60)].map(title => ({ ...source, title }))))
    const names = wb.worksheets.map(ws => ws.name)
    expect(names).toHaveLength(4)
    expect(new Set(names.map(n => n.toLowerCase())).size).toBe(4)
    for (const n of names) {
      expect(n).not.toMatch(/[:\\/?*\[\]]/)
      expect(n.length).toBeLessThanOrEqual(31)
    }
  })
  it('congela hasta el encabezado, repite esa fila al imprimir y limita el filtro a datos', async () => {
    const ws = (await read()).worksheets[0]!
    const r = header(ws)
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: r })
    expect(ws.pageSetup.printTitlesRow).toBe(`${r}:${r}`)
    expect(ws.autoFilter).toBe(`A${r}:F${r + 2}`)
    expect(ws.pageSetup).toMatchObject({ paperSize: 9, orientation: 'landscape', fitToWidth: 1 })
  })
  it('escapa ampersands literales en el pie conservando los códigos de página', async () => {
    const footer = (await read()).worksheets[0]!.headerFooter.oddFooter!
    expect(footer).toContain('Ventas && balance')
    expect(footer).toContain('Farmacia A && B')
    expect(footer).toContain('&P de &N')
  })
  it('hoja plana empieza en fila 1 y separa el membrete en Información', async () => {
    const t = { ...document().tables[0]!, plain: true, title: 'Información' }
    const wb = await read(document([t]))
    expect(wb.worksheets.map(ws => ws.name)).toEqual(['Información', 'Información (2)'])
    const ws = wb.worksheets[1]!
    expect(ws.getCell('A1').value).toBe('Código')
    expect(ws.getCell('A2').value).toBe('000042')
    expect(ws.getCell('B2').value).toBe(123.45)
    expect(ws.getCell('B2').numFmt).toBe('0.00')
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 })
    expect(ws.pageSetup.printTitlesRow).toBe('1:1')
    expect(wb.worksheets[0]!.getCell('A1').value).toBe('Farmacia A & B')
  })
  it('tabla vacía presenta el mensaje y no inventa una fila TOTAL', async () => {
    const t = { ...document().tables[0]!, rows: [], totals: null }
    const ws = (await read(document([t]))).worksheets[0]!
    expect(ws.getCell(header(ws) + 1, 1).value).toBe('No hay resultados')
  })
})
