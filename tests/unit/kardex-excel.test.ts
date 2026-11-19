import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { buildKardexWorkbook } from '../../src/main/domains/inventory/kardex-excel'
import type { KardexPage } from '../../src/shared/inventory'

const page: KardexPage = {
  productId: 'producto-1', productName: 'Paracetamol 500 mg', baseUnitName: 'tableta', lotId: null, lots: [],
  from: '2026-11-01', to: '2026-11-13', openingBalance: 10, openingValueCents: 98765,
  withCosts: true, rows: [{
    id: 'movimiento-1', occurredAt: '2026-11-13T02:30:00.000Z', type: 'compra', typeLabel: 'Compra',
    lotCode: 'LOTE-01', expiryDate: '2028-12-31', qtyIn: 20, qtyOut: 0, balance: 30,
    reason: 'Compra a proveedor', userName: 'Administrador', ref: 'F001-123',
    unitCostMicro: 123400, avgCostMicro: 234500, valueCents: 76543
  }, {
    id: 'movimiento-2', occurredAt: '2026-11-13T15:00:00.000Z', type: 'venta', typeLabel: 'Venta',
    lotCode: 'LOTE-01', expiryDate: '2028-12-31', qtyIn: 0, qtyOut: 5, balance: 25,
    reason: null, userName: null, ref: null, unitCostMicro: null, avgCostMicro: null, valueCents: null
  }]
}
const meta = { pharmacyName: 'Botica Ejemplo', generatedAt: '2026-11-13T03:15:00.000Z' }

async function read(data: KardexPage) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(new Uint8Array(await buildKardexWorkbook(data, meta)).buffer)
  const sheet = workbook.getWorksheet('Kardex')!
  const rows: ExcelJS.Row[] = []
  sheet.eachRow((row) => rows.push(row))
  const header = rows.find((row) => row.getCell(1).value === 'Fecha (hora Lima)')!
  return { sheet, rows, header, opening: sheet.getRow(header.number + 1), movement: sheet.findRow(header.number + 2)! }
}

describe('exportación de kardex', () => {
  it('incluye contexto, saldo inicial, movimientos en hora Lima, estilos, filtro y costos numéricos con formato', async () => {
    const { sheet, rows, header, opening, movement } = await read(page)
    const all = JSON.stringify(rows.map((row) => row.values))
    expect(all).toContain('Botica Ejemplo')
    expect(all).toContain('Paracetamol 500 mg')
    expect(all).toContain('tableta')
    expect(all).toContain('2026-11-01 al 2026-11-13')
    expect(all).toContain('12/11/2026, 22:15')
    expect(header.font.bold).toBe(true)
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: header.number })
    expect(sheet.autoFilter).toBe(`A${header.number}:M${sheet.rowCount}`)
    expect(header.values).toEqual([undefined, 'Fecha (hora Lima)', 'Tipo', 'Lote', 'Vencimiento', 'Entrada', 'Salida', 'Saldo', 'Motivo', 'Usuario', 'Referencia', 'Costo unitario (S/)', 'Costo promedio (S/)', 'Saldo valorizado (S/)'])
    expect(opening.getCell(2).value).toBe('Saldo inicial')
    expect(opening.getCell(7).value).toBe(10)
    expect(opening.getCell(13).value).toBe(987.65)
    expect(opening.getCell(12).value).toBeCloseTo(98.765)
    expect(movement.values).toEqual([undefined, '12/11/2026, 21:30', 'Compra', 'LOTE-01', '2028-12-31', 20, 0, 30, 'Compra a proveedor', 'Administrador', 'F001-123', 0.1234, 0.2345, 765.43])
    expect(movement.getCell(11).numFmt).toBe('#,##0.0000')
    expect(movement.getCell(12).numFmt).toBe('#,##0.00')
    expect(movement.getCell(13).numFmt).toBe('#,##0.00')
    const sale = sheet.getRow(header.number + 3)
    expect(sale.getCell(6).value).toBe(5)
    expect(sale.getCell(7).value).toBe(25)
    expect(sale.getCell(11).value).toBeNull()
    expect(sale.getCell(12).value).toBeNull()
    expect(sale.getCell(13).value).toBeNull()
  })

  it('sin permiso no incluye columnas ni valores de costos, incluso si vienen en page', async () => {
    const { sheet, rows, header, opening, movement } = await read({ ...page, withCosts: false })
    expect(sheet.columnCount).toBe(10)
    expect(header.cellCount).toBe(10)
    expect(sheet.autoFilter).toBe(`A${header.number}:J${sheet.rowCount}`)
    expect(opening.getCell(7).value).toBe(10)
    expect(movement.getCell(7).value).toBe(30)
    const forbidden = [98765, 987.65, 98.765, 123400, 0.1234, 234500, 0.2345, 76543, 765.43]
    for (const row of rows) row.eachCell((cell) => {
      expect(forbidden).not.toContain(cell.value)
      expect(String(cell.value)).not.toMatch(/costo|valorizado/i)
    })
  })

  it('muestra todo el historial, lote y saldo inicial aunque no haya movimientos', async () => {
    const { rows, opening, header, sheet } = await read({ ...page, from: null, to: null, lotId: 'lote-sin-movimientos', openingBalance: 0, rows: [] })
    const all = JSON.stringify(rows.map((row) => row.values))
    expect(all).toContain('Todo el historial')
    expect(all).toContain('lote-sin-movimientos')
    expect(sheet.rowCount).toBe(header.number + 1)
    expect(opening.getCell(7).value).toBe(0)
    expect(opening.getCell(12).value).toBeNull()
  })

  it('incluye el código de lote cuando hay filtro y tolera valores iniciales desconocidos', async () => {
    const { rows, opening } = await read({ ...page, lotId: 'lote-1', openingValueCents: null })
    expect(rows.some((row) => row.getCell(1).value === 'Lote' && row.getCell(2).value === 'LOTE-01')).toBe(true)
    expect(opening.getCell(12).value).toBeNull()
    expect(opening.getCell(13).value).toBeNull()
  })
})
