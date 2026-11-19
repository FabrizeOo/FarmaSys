import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { buildProductTemplate, parseProductWorkbook, PRODUCT_TEMPLATE_COLUMNS } from '../../src/main/domains/products/excel'
import { AppError } from '../../src/shared/errors'

type Key = (typeof PRODUCT_TEMPLATE_COLUMNS)[number]['key']
type Data = Partial<Record<Key, ExcelJS.CellValue>>
const base: Data = { name: 'Paracetamol 500 mg', baseUnitName: 'tableta', basePrice: '0.50' }
const header = (key: Key): string => PRODUCT_TEMPLATE_COLUMNS.find((c) => c.key === key)!.header

async function book(rows: Data[], options: { columns?: readonly Key[]; name?: string; date1904?: boolean } = {}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  workbook.properties.date1904 = options.date1904 ?? false
  const sheet = workbook.addWorksheet(options.name ?? 'Productos')
  const columns = options.columns ?? PRODUCT_TEMPLATE_COLUMNS.map((c) => c.key)
  sheet.addRow(columns.map(header))
  for (const data of rows) sheet.addRow(columns.map((key) => data[key] ?? null))
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function parseRow(data: Data) {
  return parseProductWorkbook(await book([{ ...base, ...data }]))
}

describe('plantilla de productos', () => {
  it('genera una plantilla legible con ejemplo válido, instrucciones, estilos y listas hasta 5001', async () => {
    const buffer = await buildProductTemplate()
    const result = await parseProductWorkbook(buffer)
    expect(result.errors).toEqual([])
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({ rowNumber: 2, product: {
      name: 'Paracetamol 500 mg', isGeneric: true,
      units: [
        { name: 'tableta', factor: 1, priceCents: 50, isDefault: true, active: true },
        { name: 'blíster', factor: 10, priceCents: 450, isDefault: false, active: true },
        { name: 'caja', factor: 100, priceCents: 4000, isDefault: false, active: true }
      ], barcodes: [{ barcode: '7750000000001', unitName: 'tableta' }]
    }, initialStock: { lotCode: 'PAR-001', expiryDate: '2028-12-31', qtyBase: 100, unitCostMicro: 123400 } })
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(new Uint8Array(buffer).buffer)
    const sheet = workbook.getWorksheet('Productos')!
    expect(sheet.getRow(1).font.bold).toBe(true)
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 })
    expect(sheet.getRow(1).values).toEqual([undefined, ...PRODUCT_TEMPLATE_COLUMNS.map((c) => c.header)])
    for (const [key, list] of [['saleCondition', 'libre,receta,controlado'], ['taxAffectation', 'gravado,exonerado,inafecto'], ['isGeneric', 'Sí,No']] as const) {
      const column = PRODUCT_TEMPLATE_COLUMNS.findIndex((c) => c.key === key) + 1
      for (const row of [2, 5001]) expect(sheet.getCell(row, column).dataValidation).toMatchObject({ type: 'list', formulae: [`"${list}"`] })
    }
    const instructions = workbook.getWorksheet('Instrucciones')!
    expect(instructions.rowCount).toBe(PRODUCT_TEMPLATE_COLUMNS.length + 2)
    expect(JSON.stringify(instructions.getSheetValues())).toContain('sin separadores de miles')
  })

  it('ubica columnas normalizadas, desordenadas, ignora desconocidas y usa la primera hoja', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Mi catálogo')
    sheet.addRow([' UNIDAD   MINIMA ', 'Desconocida', 'PRECIO UNIDAD MINIMA (S/) *', 'Nombre COMERCIAL'])
    sheet.addRow(['tableta', { formula: '1/0' }, '12,50', 'Producto de prueba'])
    const result = await parseProductWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()))
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.product.units[0]?.priceCents).toBe(1250)
  })

  it('prefiere Productos aunque no sea la primera hoja y acepta ArrayBuffer', async () => {
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('Otra').addRow(['No es la hoja de datos'])
    const sheet = workbook.addWorksheet('Productos')
    sheet.addRow(['Nombre comercial', 'Unidad mínima', 'Precio unidad mínima (S/)'])
    sheet.addRow(['Producto válido', 'unidad', 1])
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    const array = new Uint8Array(buffer).buffer
    expect((await parseProductWorkbook(array)).rows).toHaveLength(1)
  })

  it('devuelve un único error en fila 1 si falta una o varias columnas obligatorias', async () => {
    const result = await parseProductWorkbook(await book([base], { columns: ['name'] }))
    expect(result.rows).toEqual([])
    expect(result.errors).toEqual([{ rowNumber: 1, column: null, message: expect.stringContaining('Faltan columnas obligatorias') }])
    expect(result.errors[0]?.message).toContain('Unidad mínima')
    expect(result.errors[0]?.message).toContain('Precio unidad mínima')
  })

  it('ignora filas completamente vacías y conserva los números de fila', async () => {
    const result = await parseProductWorkbook(await book([{}, base, { name: '   ' }, base, {}]))
    expect(result.errors).toEqual([])
    expect(result.rows.map((row) => row.rowNumber)).toEqual([3, 5])
    expect(result.rows[0]?.initialStock).toBeNull()
    expect(result.rows[0]?.product).toMatchObject({ saleCondition: 'libre', taxAffectation: 'gravado', isGeneric: false, minStockBase: 0 })
  })

  it('aplica maxRows solo a filas con datos y no devuelve filas si se supera', async () => {
    const buffer = await book([{}, base, {}, base])
    expect((await parseProductWorkbook(buffer, { maxRows: 2 })).rows).toHaveLength(2)
    const result = await parseProductWorkbook(buffer, { maxRows: 1 })
    expect(result).toEqual({ rows: [], errors: [{ rowNumber: 1, column: null, message: expect.stringContaining('El archivo tiene más de 1 productos') }] })
  })

  it('limita por defecto a 5000 productos', async () => {
    const result = await parseProductWorkbook(await book(Array.from({ length: 5001 }, () => base)))
    expect(result.rows).toEqual([])
    expect(result.errors).toEqual([{ rowNumber: 1, column: null, message: expect.stringContaining('más de 5000 productos') }])
  })
})

describe('valores y validación de productos', () => {
  it.each([['12,50', 1250], [12.5, 1250], ['S/ 12.50', 1250], [1.1, 110], [0.29, 29], [0, 0]])('convierte precio %s a céntimos exactos', async (basePrice, expected) => {
    const result = await parseRow({ basePrice })
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.product.units[0]?.priceCents).toBe(expected)
  })

  // Un único punto o coma es decimal; nunca se interpreta como separador de miles.
  it.each(['S/ 1.234', '1,234', '1,234.50', '1.234,50', '1 234', '12.501', 12.501, '', null, true])('rechaza precio ambiguo, con más de 2 decimales o vacío: %s', async (basePrice) => {
    const result = await parseRow({ basePrice })
    expect(result.rows).toEqual([])
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('basePrice'), message: expect.stringContaining('sin separadores de miles') })
  })

  it.each([0.1234, '0.1234', 'S/ 0,1234'])('convierte costo %s a 123400 micro-céntimos', async (unitCostMicro) => {
    const result = await parseRow({ lotCode: 'LOTE-01', expiryDate: '2028-12-31', qtyBase: 10, unitCostMicro })
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.initialStock?.unitCostMicro).toBe(123400)
  })

  it.each(['0.12345', 0.00001, -1, '1000000.0001', '1,234.00'])('rechaza costo inválido %s', async (unitCostMicro) => {
    const result = await parseRow({ unitCostMicro })
    expect(result.rows).toEqual([])
    expect(result.errors.some((e) => e.column === header('unitCostMicro'))).toBe(true)
  })

  it.each([
    [new Date('2028-12-31T00:00:00.000Z'), '2028-12-31'],
    ['31/12/2028', '2028-12-31'], ['2028-12-31', '2028-12-31'], [47086, '2028-11-29']
  ])('lee vencimiento %s', async (expiryDate, expected) => {
    const result = await parseRow({ lotCode: 'LOTE-01', expiryDate, qtyBase: 10 })
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.initialStock).toMatchObject({ expiryDate: expected, unitCostMicro: null })
  })

  it('lee seriales con calendario 1904', async () => {
    const result = await parseProductWorkbook(await book([{ ...base, lotCode: 'LOTE-01', expiryDate: 0, qtyBase: 1 }], { date1904: true }))
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.initialStock?.expiryDate).toBe('1904-01-01')
  })

  it.each(['30/02/2028', '2028-02-30', 60])('rechaza fecha inexistente %s', async (expiryDate) => {
    const result = await parseRow({ lotCode: 'LOTE-01', expiryDate, qtyBase: 10 })
    expect(result.rows).toEqual([])
    expect(result.errors.some((e) => e.column === header('expiryDate') && /inválida/.test(e.message))).toBe(true)
  })

  it.each<Data>([
    { lotCode: 'LOTE-01' }, { expiryDate: '2028-12-31' }, { qtyBase: 10 },
    { lotCode: 'LOTE-01', expiryDate: '2028-12-31' },
    { lotCode: 'LOTE-01', expiryDate: '2028-12-31', qtyBase: 0 },
    { lotCode: 'LOTE-01', expiryDate: '2028-12-31', qtyBase: 1.5 }
  ])('rechaza stock inicial incompleto o cantidad inválida: %s', async (data) => {
    const result = await parseRow(data)
    expect(result.rows).toEqual([])
    expect(result.errors.length).toBeGreaterThan(0)
  })

  it.each(['Sí', 'SI', 'S', 'x', true, 1])('acepta genérico %s como verdadero', async (isGeneric) => {
    const result = await parseRow({ isGeneric })
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.product.isGeneric).toBe(true)
  })
  it.each(['No', 'N', '', false, 0])('acepta genérico %s como falso', async (isGeneric) => {
    expect((await parseRow({ isGeneric })).rows[0]?.product.isGeneric).toBe(false)
  })
  it('rechaza genérico desconocido', async () => {
    const result = await parseRow({ isGeneric: 'quizá' })
    expect(result.rows).toEqual([])
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('isGeneric'), message: expect.stringContaining('Sí o No') })
  })

  it('normaliza mayúsculas y tildes en condición y afectación', async () => {
    const result = await parseRow({ saleCondition: ' RECÉTA ', taxAffectation: 'EXONERÁDO' })
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.product).toMatchObject({ saleCondition: 'receta', taxAffectation: 'exonerado' })
  })
  it.each<Data>([{ saleCondition: 'sin receta' }, { taxAffectation: 'otro' }])('rechaza enumeraciones desconocidas: %s', async (data) => {
    const result = await parseRow(data)
    expect(result.rows).toEqual([])
    expect(result.errors.some((e) => /Valores válidos/.test(e.message))).toBe(true)
  })

  it.each<Data>([
    { unit2Name: 'blíster' }, { unit2Name: 'blíster', unit2Factor: 10 }, { unit2Name: 'blíster', unit2Price: 3 },
    { unit2Factor: 10 }, { unit2Price: 3 },
    { unit3Name: 'caja' }, { unit3Name: 'caja', unit3Factor: 100 }, { unit3Name: 'caja', unit3Price: 30 },
    { unit3Factor: 100 }, { unit3Price: 30 }
  ])('rechaza unidades adicionales incompletas: %s', async (data) => {
    const result = await parseRow(data)
    expect(result.rows).toEqual([])
    expect(result.errors.length).toBeGreaterThan(0)
  })

  it('traduce issues de units a las columnas correctas aun si no existe unidad 2', async () => {
    const result = await parseRow({ unit3Name: 'caja', unit3Factor: 1.5, unit3Price: -1 })
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('unit3Factor'), message: expect.any(String) })
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('unit3Price'), message: 'El precio no puede ser negativo' })
  })

  it('valida el esquema compartido: unidades repetidas y límites de texto', async () => {
    const result = await parseRow({ name: 'A'.repeat(121), unit2Name: 'TABLETA', unit2Factor: 1, unit2Price: 0 })
    expect(result.rows).toEqual([])
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('name'), message: 'El valor supera el máximo permitido (120).' })
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('unit2Name'), message: 'Unidad repetida' })
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('unit2Factor'), message: 'Ya existe una unidad con ese factor' })
  })

  it('señala duplicados de código interno y barras en la segunda aparición, incluso tras una fila inválida', async () => {
    const result = await parseProductWorkbook(await book([
      { ...base, internalCode: 'PAR-01', barcodes: '000123, 7751234567890' },
      { ...base, internalCode: 'PAR-01' },
      { ...base, barcodes: '7751234567890' },
      { ...base, name: 'X', internalCode: 'PAR-02' },
      { ...base, internalCode: 'PAR-02' }
    ]))
    expect(result.rows.map((r) => r.rowNumber)).toEqual([2])
    expect(result.errors).toContainEqual({ rowNumber: 3, column: header('internalCode'), message: expect.stringContaining('fila 2') })
    expect(result.errors).toContainEqual({ rowNumber: 4, column: header('barcodes'), message: expect.stringContaining('fila 2') })
    expect(result.errors).toContainEqual({ rowNumber: 6, column: header('internalCode'), message: expect.stringContaining('fila 5') })
    expect(result.errors.map((e) => e.rowNumber)).toEqual([...result.errors.map((e) => e.rowNumber)].sort((a, b) => a - b))
    expect(result.rows[0]?.product.barcodes[0]).toEqual({ barcode: '000123', unitName: 'tableta' })
  })

  it('rechaza códigos de barras repetidos dentro de una fila', async () => {
    const result = await parseRow({ barcodes: 'ABC123,ABC123' })
    expect(result.rows).toEqual([])
    expect(result.errors.some((e) => e.column === header('barcodes'))).toBe(true)
  })

  it('lee rich text, hyperlink y fórmulas usando exclusivamente el resultado guardado', async () => {
    const result = await parseRow({
      name: { richText: [{ text: 'Paracetamol ' }, { text: '500 mg', font: { bold: true } }] },
      dci: { text: 'Paracetamol', hyperlink: 'https://example.com' },
      basePrice: { formula: '999*999', result: 12.5 }, isGeneric: { formula: 'TRUE()', result: true }
    })
    expect(result.errors).toEqual([])
    expect(result.rows[0]?.product).toMatchObject({ name: 'Paracetamol 500 mg', dci: 'Paracetamol', isGeneric: true, units: [{ priceCents: 1250 }] })
  })

  it('una fórmula sin resultado guardado produce un error de celda', async () => {
    const result = await parseRow({ basePrice: { formula: '1+1' } })
    expect(result.rows).toEqual([])
    expect(result.errors).toContainEqual({ rowNumber: 2, column: header('basePrice'), message: expect.stringContaining('resultado guardado') })
  })

  it('un archivo no xlsx o corrupto lanza AppError VALIDACION', async () => {
    for (const data of [Buffer.from('No soy un archivo Excel'), Buffer.from('PK\u0003\u0004archivo roto')]) {
      await expect(parseProductWorkbook(data)).rejects.toBeInstanceOf(AppError)
      await expect(parseProductWorkbook(data)).rejects.toMatchObject({ code: 'VALIDACION', message: 'El archivo no es un Excel válido (.xlsx).' })
    }
  })
})
