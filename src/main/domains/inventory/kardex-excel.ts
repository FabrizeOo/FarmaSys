import ExcelJS from 'exceljs'
import type { KardexPage } from '../../../shared/inventory'
import { MOVEMENT_TYPES } from '../../../shared/inventory'
import { formatLimaDateTime } from '../../../shared/dates'

export async function buildKardexWorkbook(page: KardexPage, meta: { pharmacyName: string; generatedAt: string }): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Kardex')
  const headers = ['Fecha (hora Lima)', 'Tipo', 'Lote', 'Vencimiento', 'Entrada', 'Salida', 'Saldo', 'Motivo', 'Usuario', 'Referencia']
  if (page.withCosts) headers.push('Costo unitario (S/)', 'Costo promedio (S/)', 'Saldo valorizado (S/)')
  sheet.addRow([`Kardex — ${meta.pharmacyName}`]).font = { bold: true, size: 16 }
  sheet.addRow(['Producto', page.productName])
  sheet.addRow(['Unidad base', page.baseUnitName])
  sheet.addRow(['Rango de fechas', page.from || page.to ? `${page.from ?? 'Inicio'} al ${page.to ?? 'Hoy'}` : 'Todo el historial'])
  if (page.lotId) sheet.addRow(['Lote', page.rows[0]?.lotCode || page.lotId])
  sheet.addRow(['Generado (hora Lima)', formatLimaDateTime(meta.generatedAt)])
  sheet.addRow([])
  const headerRow = sheet.addRow(headers)
  headerRow.font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: headerRow.number }]
  const opening: ExcelJS.CellValue[] = [null, 'Saldo inicial', null, null, null, null, page.openingBalance, null, null, null]
  if (page.withCosts) {
    const value = page.openingValueCents
    opening.push(null, value != null && page.openingBalance !== 0 ? value / 100 / page.openingBalance : null, value == null ? null : value / 100)
  }
  sheet.addRow(opening)
  for (const movement of page.rows) {
    const values: ExcelJS.CellValue[] = [
      formatLimaDateTime(movement.occurredAt), MOVEMENT_TYPES[movement.type], movement.lotCode, movement.expiryDate,
      movement.qtyIn, movement.qtyOut, movement.balance, movement.reason, movement.userName, movement.ref
    ]
    if (page.withCosts) values.push(
      movement.unitCostMicro == null ? null : movement.unitCostMicro / 1_000_000,
      movement.avgCostMicro == null ? null : movement.avgCostMicro / 1_000_000,
      movement.valueCents == null ? null : movement.valueCents / 100
    )
    sheet.addRow(values)
  }
  sheet.autoFilter = { from: { row: headerRow.number, column: 1 }, to: { row: sheet.rowCount, column: headers.length } }
  headers.forEach((_, index) => {
    sheet.getColumn(index + 1).width = index === 7 ? 45 : index === 1 ? 27 : 23
    if (index >= 10) {
      for (let row = headerRow.number + 1; row <= sheet.rowCount; row++) sheet.getCell(row, index + 1).numFmt = index === 10 ? '#,##0.0000' : '#,##0.00'
    }
  })
  return Buffer.from(await workbook.xlsx.writeBuffer())
}
