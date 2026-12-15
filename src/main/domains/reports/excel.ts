import ExcelJS from 'exceljs'
import { formatLimaDateTime } from '@shared/dates'
import { formatReportDate, formatSummaryValue, isNumericColumn, type ColumnType, type ReportCell, type ReportDoc, type ReportTable } from '@shared/reports'
import { fitImage, imageSize, parseImageDataUrl } from '@shared/image'

/** Paleta de la plantilla (ARGB). Verde azulado sobrio, legible impreso en blanco y negro. */
const C = {
  brand: 'FF0F766E',
  brandDark: 'FF134E4A',
  brandSoft: 'FFE6F4F1',
  zebra: 'FFF6F8F9',
  border: 'FFD5DCE1',
  muted: 'FF5B6770',
  voided: 'FF9AA3AA',
  alert: 'FFB42318',
  alertSoft: 'FFFDECEA',
  white: 'FFFFFFFF'
} as const

const FONT = 'Calibri'

const NUM_FMT: Record<ColumnType, string | null> = {
  text: null,
  code: '@',
  int: '#,##0',
  qty: '#,##0',
  money: '"S/" #,##0.00;[Red]-"S/" #,##0.00',
  unitCost: '"S/" #,##0.0000',
  percent: '0.0%',
  date: 'dd/mm/yyyy',
  datetime: 'dd/mm/yyyy hh:mm'
}
/** Hojas planas (para subir a sistemas externos): números sin símbolo de moneda. */
const PLAIN_NUM_FMT: Partial<Record<ColumnType, string>> = { money: '0.00', unitCost: '0.0000' }

const LIMA_OFFSET_MS = 5 * 3_600_000

/** Valor nativo de Excel para la celda (números reales, fechas reales). */
function excelValue(value: ReportCell, type: ColumnType): ExcelJS.CellValue {
  if (value === null || value === '') return null
  switch (type) {
    case 'money':
      return typeof value === 'number' ? value / 100 : value
    case 'unitCost':
      return typeof value === 'number' ? value / 1_000_000 : value
    case 'percent':
      return typeof value === 'number' ? value / 10_000 : value
    case 'date': {
      if (typeof value !== 'string') return value
      const [y, m, d] = value.split('-').map(Number) as [number, number, number]
      return new Date(Date.UTC(y, m - 1, d))
    }
    case 'datetime':
      // Excel no tiene zonas horarias: se escribe la hora de Lima como hora "local" del archivo.
      return typeof value === 'string' ? new Date(Date.parse(value) - LIMA_OFFSET_MS) : value
    case 'code':
      return String(value)
    default:
      return value
  }
}

const thin = (argb: string): Partial<ExcelJS.Border> => ({ style: 'thin', color: { argb } })
const boxBorder = (argb: string = C.border): Partial<ExcelJS.Borders> => ({ top: thin(argb), left: thin(argb), bottom: thin(argb), right: thin(argb) })
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })

/** Los nombres de hoja no admiten : \ / ? * [ ] y tienen 31 caracteres como máximo. */
function sheetName(title: string, used: Set<string>): string {
  const base = title.replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Hoja'
  let name = base
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 27)} (${i})`
  used.add(name.toLowerCase())
  return name
}

/** "&" es un código en encabezados/pies de página de Excel. */
const hf = (text: string) => text.replaceAll('&', '&&')

/** Texto en una fila combinada de ancho completo; ajusta la altura estimando el número de líneas. */
function fullRow(ws: ExcelJS.Worksheet, row: number, cols: number, text: string, font: Partial<ExcelJS.Font>, widthChars: number, opts: { height?: number; fill?: string } = {}): void {
  ws.mergeCells(row, 1, row, cols)
  const cell = ws.getCell(row, 1)
  cell.value = text
  cell.font = { name: FONT, ...font }
  cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true }
  if (opts.fill) cell.fill = fill(opts.fill)
  const size = font.size ?? 10
  const lines = Math.max(1, Math.ceil((text.length * (size / 10)) / Math.max(20, widthChars * 1.05)))
  ws.getRow(row).height = opts.height ?? Math.max(size * 1.45, lines * size * 1.35)
}

/** Logo de la farmacia arriba a la derecha del membrete (no tapa el texto, que va alineado a la izquierda). */
/** Columnas finales que ocupa el logo según el ancho real de cada columna (~7 px por carácter); deja al menos 2 para el texto. */
function logoColumns(ws: ExcelJS.Worksheet, logo: { width: number }, cols: number): number {
  let px = 0
  let k = 0
  while (k < cols - 2 && px < logo.width + 8) {
    px += (ws.getColumn(cols - k).width ?? 10) * 7
    k++
  }
  return k
}

function placeLogo(ws: ExcelJS.Worksheet, logo: { id: number; width: number; height: number }, cols: number, k: number): void {
  ws.addImage(logo.id, { tl: { col: cols - k, row: 0 }, ext: { width: logo.width, height: logo.height }, editAs: 'oneCell' })
}

/** Membrete: datos de la farmacia, título del reporte y periodo. Devuelve la siguiente fila libre. */
function letterhead(ws: ExcelJS.Worksheet, doc: ReportDoc, cols: number, widthChars: number, sectionTitle: string | null, logo: { id: number; width: number; height: number } | null = null): number {
  const i = doc.issuer
  // Con logo, las filas del emisor dejan libres las últimas columnas (donde va la imagen) para que no tape el texto.
  const k = logo ? logoColumns(ws, logo, cols) : 0
  let r = 1
  if (logo && k > 0) placeLogo(ws, logo, cols, k)
  else if (logo) {
    // Tabla muy angosta: el logo va en su propia fila, arriba del membrete.
    ws.addImage(logo.id, { tl: { col: 0, row: 0 }, ext: { width: logo.width, height: logo.height }, editAs: 'oneCell' })
    ws.getRow(r++).height = Math.ceil(logo.height * 0.75) + 4
  }
  const issuerCols = cols - k
  const issuerWidth = Math.max(20, Math.round((widthChars * issuerCols) / cols))
  fullRow(ws, r++, issuerCols, i.tradeName || i.businessName, { bold: true, size: 16, color: { argb: C.brand } }, issuerWidth, { height: 24 })
  const line2 = [i.tradeName && i.tradeName !== i.businessName ? i.businessName : null, i.ruc ? `RUC ${i.ruc}` : null, i.address || null].filter(Boolean).join('  ·  ')
  if (line2) fullRow(ws, r++, issuerCols, line2, { size: 9, color: { argb: C.muted } }, issuerWidth)
  const line3 = [i.sanitaryAuthorization ? `Autorización sanitaria ${i.sanitaryAuthorization}` : null, i.technicalDirector ? `Director Técnico: Q.F. ${i.technicalDirector}` : null]
    .filter(Boolean)
    .join('  ·  ')
  if (line3) fullRow(ws, r++, issuerCols, line3, { size: 9, color: { argb: C.muted } }, issuerWidth)
  // Línea separadora
  for (let c = 1; c <= cols; c++) ws.getCell(r, c).border = { bottom: { style: 'medium', color: { argb: C.brand } } }
  ws.getRow(r++).height = 6
  ws.getRow(r++).height = 6
  fullRow(ws, r++, cols, sectionTitle && sectionTitle !== doc.title ? `${doc.title} — ${sectionTitle}` : doc.title, { bold: true, size: 14, color: { argb: C.brandDark } }, widthChars, { height: 22 })
  if (doc.subtitle) fullRow(ws, r++, cols, doc.subtitle, { italic: true, size: 9, color: { argb: C.muted } }, widthChars)
  const period = doc.from === doc.to ? formatReportDate(doc.from) : `${formatReportDate(doc.from)} al ${formatReportDate(doc.to)}`
  const meta = [`Periodo: ${period}`, `Sucursal: ${doc.branchName}`, ...doc.filters.map((f) => `${f.label}: ${f.value}`), `Generado: ${formatLimaDateTime(doc.generatedAt)} por ${doc.generatedBy}`].join('   |   ')
  fullRow(ws, r++, cols, meta, { size: 9, color: { argb: C.muted } }, widthChars)
  ws.getRow(r++).height = 8
  return r
}

/** Indicadores en "tarjetas": fila de etiquetas y fila de valores, repartidas en el ancho de la tabla. */
function summaryBlock(ws: ExcelJS.Worksheet, doc: ReportDoc, start: number, cols: number): number {
  if (!doc.summary.length) return start
  let r = start
  const perRow = Math.max(1, Math.min(doc.summary.length, cols))
  for (let i = 0; i < doc.summary.length; i += perRow) {
    const chunk = doc.summary.slice(i, i + perRow)
    const span = Math.floor(cols / chunk.length)
    chunk.forEach((item, k) => {
      const c1 = 1 + k * span
      const c2 = k === chunk.length - 1 ? cols : c1 + span - 1
      const alert = item.tone === 'alerta'
      for (const [row, text, font] of [
        [r, item.label.toUpperCase(), { size: 8, bold: true, color: { argb: alert ? C.alert : C.muted } }],
        [r + 1, formatSummaryValue(item), { size: 14, bold: true, color: { argb: alert ? C.alert : C.brandDark } }]
      ] as const) {
        if (c2 > c1) ws.mergeCells(row, c1, row, c2)
        const cell = ws.getCell(row, c1)
        cell.value = text
        cell.font = { name: FONT, ...font }
        cell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 }
        for (let c = c1; c <= c2; c++) {
          const each = ws.getCell(row, c)
          each.fill = fill(alert ? C.alertSoft : C.brandSoft)
          each.border = {
            left: c === c1 ? { style: 'thick', color: { argb: C.white } } : undefined,
            right: c === c2 ? { style: 'thick', color: { argb: C.white } } : undefined
          }
        }
      }
      ws.getRow(r).height = 16
      ws.getRow(r + 1).height = 24
    })
    r += 2
  }
  ws.getRow(r++).height = 10
  return r
}

interface WrittenTable {
  headerRow: number
  lastRow: number
}

function writeTable(ws: ExcelJS.Worksheet, t: ReportTable, start: number, plain: boolean): WrittenTable {
  const cols = t.columns.length
  const header = ws.getRow(start)
  t.columns.forEach((c, k) => {
    const cell = header.getCell(k + 1)
    cell.value = c.header
    cell.font = { name: FONT, bold: true, size: plain ? 11 : 10, color: { argb: plain ? 'FF000000' : C.white } }
    cell.fill = fill(plain ? 'FFE7ECEF' : C.brand)
    cell.alignment = { vertical: 'middle', horizontal: isNumericColumn(c.type) ? 'right' : 'left', wrapText: true }
    cell.border = boxBorder(plain ? 'FFB8C2C9' : C.brandDark)
  })
  header.height = plain ? 20 : 32

  let r = start + 1
  if (t.rows.length === 0) {
    ws.mergeCells(r, 1, r, cols)
    const cell = ws.getCell(r, 1)
    cell.value = t.empty
    cell.font = { name: FONT, italic: true, size: 10, color: { argb: C.muted } }
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
    cell.border = boxBorder()
    ws.getRow(r).height = 24
    return { headerRow: start, lastRow: r }
  }
  t.rows.forEach((values, idx) => {
    const flag = t.flags?.[idx] ?? null
    const row = ws.getRow(r)
    t.columns.forEach((c, k) => {
      const cell = row.getCell(k + 1)
      cell.value = excelValue(values[k] ?? null, c.type)
      const fmt = (plain ? PLAIN_NUM_FMT[c.type] : undefined) ?? NUM_FMT[c.type]
      if (fmt) cell.numFmt = fmt
      cell.font = {
        name: FONT,
        size: 10,
        strike: flag === 'anulada',
        italic: flag === 'negativa',
        color: flag === 'anulada' ? { argb: C.voided } : undefined
      }
      cell.alignment = { vertical: 'top', horizontal: isNumericColumn(c.type) ? 'right' : 'left', wrapText: c.type === 'text' && !plain }
      if (!plain) {
        cell.border = boxBorder()
        if (idx % 2 === 1) cell.fill = fill(C.zebra)
      }
    })
    r++
  })
  const lastData = r - 1
  if (t.totals) {
    const row = ws.getRow(r)
    // La etiqueta ocupa las columnas vacías iniciales.
    const firstValue = t.totals.findIndex((v, k) => k > 0 && v !== null)
    const labelSpan = firstValue > 1 ? firstValue : 1
    t.columns.forEach((c, k) => {
      const cell = row.getCell(k + 1)
      const v = t.totals![k] ?? null
      if (k > 0 || v !== null) cell.value = k === 0 ? String(v) : excelValue(v, c.type)
      const fmt = (plain ? PLAIN_NUM_FMT[c.type] : undefined) ?? NUM_FMT[c.type]
      if (fmt && k > 0) cell.numFmt = fmt
      cell.font = { name: FONT, bold: true, size: 10, color: { argb: C.brandDark } }
      cell.fill = fill(C.brandSoft)
      cell.alignment = { vertical: 'middle', horizontal: k === 0 ? 'left' : isNumericColumn(c.type) ? 'right' : 'left' }
      cell.border = { top: { style: 'medium', color: { argb: C.brand } }, bottom: { style: 'medium', color: { argb: C.brand } } }
    })
    if (labelSpan > 1) ws.mergeCells(r, 1, r, labelSpan)
    row.height = 20
    r++
  }
  return { headerRow: start, lastRow: plain ? lastData : r - 1 }
}

function notesBlock(ws: ExcelJS.Worksheet, notes: string[], start: number, cols: number, widthChars: number): number {
  let r = start
  for (const n of notes) fullRow(ws, r++, cols, `•  ${n}`, { italic: true, size: 9, color: { argb: C.muted } }, widthChars)
  return r
}

function signaturesBlock(ws: ExcelJS.Worksheet, signatures: string[], start: number, cols: number): number {
  if (!signatures.length) return start
  let r = start + 3
  const span = Math.max(1, Math.floor(cols / Math.max(2, signatures.length + 1)))
  signatures.forEach((s, k) => {
    const c1 = 1 + Math.floor((cols - span * signatures.length) / 2) + k * span
    const c2 = c1 + span - 1
    if (c2 > c1) ws.mergeCells(r, c1, r, c2)
    const cell = ws.getCell(r, c1)
    cell.value = s
    cell.font = { name: FONT, size: 9 }
    cell.alignment = { horizontal: 'center', vertical: 'top', wrapText: true }
    for (let c = c1; c <= c2; c++) ws.getCell(r, c).border = { top: { style: 'thin', color: { argb: 'FF000000' } } }
  })
  ws.getRow(r).height = 28
  return r + 1
}

function setupPage(ws: ExcelJS.Worksheet, doc: ReportDoc, headerRow: number | null): void {
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation: doc.orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.25 },
    ...(headerRow ? { printTitlesRow: `${headerRow}:${headerRow}` } : {})
  }
  ws.headerFooter = {
    oddFooter: `&L&8&K5B6770${hf(`${doc.title} — ${doc.issuer.tradeName || doc.issuer.businessName}`)}&R&8&K5B6770Página &P de &N`
  }
}

/** Libro de Excel con la plantilla de FarmaSys: una hoja por tabla. */
export async function buildReportWorkbook(doc: ReportDoc): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'FarmaSys'
  wb.created = new Date(doc.generatedAt)
  wb.title = doc.title
  wb.company = doc.issuer.businessName
  const used = new Set<string>()
  // El logo se registra una vez en el libro y se coloca en cada hoja con membrete.
  let logo: { id: number; width: number; height: number } | null = null
  const parsed = doc.issuer.logo ? parseImageDataUrl(doc.issuer.logo) : null
  const size = parsed ? imageSize(parsed.bytes) : null
  if (parsed && size) {
    const id = wb.addImage({ base64: parsed.base64, extension: parsed.mime === 'image/png' ? 'png' : 'jpeg' })
    logo = { id, ...fitImage(size, 48, 160) }
  }
  const hasPlain = doc.tables.some((t) => t.plain)
  const branded = doc.tables.filter((t) => !t.plain)

  // Con hojas planas, el membrete, los indicadores y las notas van en una hoja "Información" aparte.
  if (hasPlain) {
    const ws = wb.addWorksheet(sheetName('Información', used), { views: [{ showGridLines: false }] })
    const cols = 6
    for (let c = 1; c <= cols; c++) ws.getColumn(c).width = 20
    let r = letterhead(ws, doc, cols, 120, null, logo)
    r = summaryBlock(ws, doc, r, cols)
    const sheets = doc.tables.map((t) => `${t.title}: ${t.rows.length} fila(s)${t.plain ? ' (hoja para subir, sin membrete)' : ''}`)
    r = notesBlock(ws, [...sheets, ...doc.notes], r, cols, 120)
    signaturesBlock(ws, doc.signatures, r, cols)
    setupPage(ws, { ...doc, orientation: 'portrait' }, null)
  }

  doc.tables.forEach((t) => {
    const ws = wb.addWorksheet(sheetName(t.title, used), { views: [{ showGridLines: !!t.plain }] })
    const cols = t.columns.length
    t.columns.forEach((c, k) => {
      ws.getColumn(k + 1).width = Math.max(c.width ?? 12, t.plain ? c.header.length + 2 : 6)
    })
    const widthChars = t.columns.reduce((a, c) => a + (c.width ?? 12), 0)
    if (t.plain) {
      const w = writeTable(ws, t, 1, true)
      ws.views = [{ state: 'frozen', ySplit: 1 }]
      if (t.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: w.lastRow, column: cols } }
      setupPage(ws, doc, 1)
      return
    }
    const firstBranded = branded[0] === t
    const lastBranded = branded[branded.length - 1] === t
    let r = letterhead(ws, doc, cols, widthChars, doc.tables.length > 1 ? t.title : null, logo)
    if (firstBranded && !hasPlain) r = summaryBlock(ws, doc, r, cols)
    const w = writeTable(ws, t, r, false)
    ws.views = [{ state: 'frozen', ySplit: w.headerRow, showGridLines: false }]
    if (t.rows.length) {
      const lastData = w.headerRow + t.rows.length
      ws.autoFilter = { from: { row: w.headerRow, column: 1 }, to: { row: lastData, column: cols } }
    }
    r = w.lastRow + 2
    if (t.notes?.length) r = notesBlock(ws, t.notes, r, cols, widthChars)
    if (lastBranded && !hasPlain) {
      r = notesBlock(ws, doc.notes, r, cols, widthChars)
      r = signaturesBlock(ws, doc.signatures, r, cols)
    }
    fullRow(ws, r + 1, cols, 'Generado con FarmaSys', { size: 8, color: { argb: C.voided } }, widthChars)
    setupPage(ws, doc, w.headerRow)
  })
  return Buffer.from(await wb.xlsx.writeBuffer())
}
