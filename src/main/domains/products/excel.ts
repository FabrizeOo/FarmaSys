import ExcelJS from 'exceljs'
import type { z } from 'zod'
import {
  productInputSchema, initialStockLineSchema,
  type ParsedProductWorkbook, type ImportIssue, type InitialStockLine
} from '../../../shared/catalog'
import { isValidIsoDate } from '../../../shared/dates'
import { AppError } from '../../../shared/errors'
import { parseSoles } from '../../../shared/money'

export const PRODUCT_TEMPLATE_COLUMNS = [
  { key: 'internalCode', header: 'Código interno', required: false, help: 'Opcional; vacío genera un código automáticamente. Hasta 20 letras, números, puntos o guiones.', example: 'PAR500' },
  { key: 'name', header: 'Nombre comercial *', required: true, help: 'Nombre del producto, de 2 a 120 caracteres.', example: 'Paracetamol 500 mg' },
  { key: 'dci', header: 'DCI (principio activo)', required: false, help: 'Nombre del principio activo.', example: 'Paracetamol' },
  { key: 'concentration', header: 'Concentración', required: false, help: 'Cantidad de principio activo.', example: '500 mg' },
  { key: 'dosageForm', header: 'Forma farmacéutica', required: false, help: 'Texto libre: tableta, cápsula, jarabe, etc.', example: 'Tableta' },
  { key: 'presentation', header: 'Presentación', required: false, help: 'Descripción del envase o presentación.', example: 'Caja x100 tabletas (10 blísteres x10)' },
  { key: 'laboratoryName', header: 'Laboratorio', required: false, help: 'Nombre del laboratorio.', example: 'Laboratorio de ejemplo' },
  { key: 'categoryName', header: 'Categoría', required: false, help: 'Nombre de la categoría.', example: 'Analgésicos' },
  { key: 'sanitaryRegistration', header: 'Registro sanitario', required: false, help: 'Registro sanitario del producto.', example: '' },
  { key: 'digemidCode', header: 'Código DIGEMID', required: false, help: 'Código del producto en DIGEMID.', example: '' },
  { key: 'saleCondition', header: 'Condición de venta', required: false, help: 'Valores: libre, receta, controlado. Vacío = libre.', example: 'libre' },
  { key: 'taxAffectation', header: 'Afectación IGV', required: false, help: 'Valores: gravado, exonerado, inafecto. Vacío = gravado.', example: 'gravado' },
  { key: 'baseUnitName', header: 'Unidad mínima *', required: true, help: 'Unidad base del stock; su factor siempre es 1.', example: 'tableta' },
  { key: 'basePrice', header: 'Precio unidad mínima (S/) *', required: true, help: 'Precio en soles, obligatorio incluso si es 0. Máximo 2 decimales; punto o coma decimal, sin separadores de miles.', example: '0.50' },
  { key: 'unit2Name', header: 'Unidad 2', required: false, help: 'Segunda unidad opcional; exige su factor y precio.', example: 'blíster' },
  { key: 'unit2Factor', header: 'Factor unidad 2', required: false, help: 'Cantidad entera de unidades mínimas que contiene (no de unidades 2).', example: 10 },
  { key: 'unit2Price', header: 'Precio unidad 2 (S/)', required: false, help: 'Precio en soles; máximo 2 decimales, sin separadores de miles.', example: '4.50' },
  { key: 'unit3Name', header: 'Unidad 3', required: false, help: 'Tercera unidad opcional; exige su factor y precio.', example: 'caja' },
  { key: 'unit3Factor', header: 'Factor unidad 3', required: false, help: 'Cantidad entera de unidades mínimas que contiene (caja x100 = 100).', example: 100 },
  { key: 'unit3Price', header: 'Precio unidad 3 (S/)', required: false, help: 'Precio en soles; máximo 2 decimales, sin separadores de miles.', example: '40.00' },
  { key: 'barcodes', header: 'Códigos de barras (separados por coma; se asignan a la unidad mínima)', required: false, help: 'Hasta 20 códigos separados por coma, de 4 a 32 letras, números o guiones. Use formato Texto para conservar ceros iniciales.', example: '7750000000001' },
  { key: 'minStockBase', header: 'Stock mínimo (unidad mínima)', required: false, help: 'Entero mayor o igual a 0. Vacío = 0.', example: 20 },
  { key: 'shelfLocation', header: 'Ubicación', required: false, help: 'Estante o ubicación del producto.', example: 'A-01' },
  { key: 'isGeneric', header: 'Genérico (Sí/No)', required: false, help: 'Sí, Si, S, X, true o 1 = sí. No, N, false, 0 o vacío = no.', example: 'Sí' },
  { key: 'lotCode', header: 'Lote inicial', required: false, help: 'Si registra stock inicial, indique lote, vencimiento y cantidad juntos.', example: 'PAR-001' },
  { key: 'expiryDate', header: 'Vencimiento', required: false, help: 'Fecha real: dd/mm/aaaa, aaaa-mm-dd o fecha de Excel.', example: '31/12/2028' },
  { key: 'qtyBase', header: 'Cantidad inicial (unidad mínima)', required: false, help: 'Entero mayor que 0; exige lote y vencimiento.', example: 100 },
  { key: 'unitCostMicro', header: 'Costo unitario (S/ por unidad mínima)', required: false, help: 'Opcional; soles con hasta 4 decimales, sin separadores de miles. Vacío = costo desconocido.', example: '0.1234' }
] as const

type ColumnKey = (typeof PRODUCT_TEMPLATE_COLUMNS)[number]['key']
type Scalar = string | number | boolean | Date | null
const columnsByKey = new Map(PRODUCT_TEMPLATE_COLUMNS.map((c) => [c.key, c]))
const header = (key: ColumnKey): string => columnsByKey.get(key)!.header
const normalize = (text: string): string => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\*/g, '').toLowerCase().trim().replace(/\s+/g, ' ')
const blank = (value: Scalar): boolean => value === null || (typeof value === 'string' && value.trim() === '')
const text = (value: Scalar): string => value === null ? '' : value instanceof Date ? (Number.isFinite(value.getTime()) ? value.toISOString() : '') : String(value).trim()

export async function buildProductTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Productos', { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = PRODUCT_TEMPLATE_COLUMNS.map((c) => ({ key: c.key, header: c.header, width: Math.min(42, Math.max(19, c.header.length + 2)) }))
  sheet.getRow(1).font = { bold: true }
  sheet.getRow(1).alignment = { wrapText: true, vertical: 'middle' }
  sheet.getRow(1).height = 45
  sheet.addRow(PRODUCT_TEMPLATE_COLUMNS.map((c) => c.example))
  const lists: Partial<Record<ColumnKey, string>> = {
    saleCondition: 'libre,receta,controlado', taxAffectation: 'gravado,exonerado,inafecto', isGeneric: 'Sí,No'
  }
  PRODUCT_TEMPLATE_COLUMNS.forEach((c, index) => {
    const list = lists[c.key]
    if (!list) return
    for (let row = 2; row <= 5001; row++) {
      sheet.getCell(row, index + 1).dataValidation = {
        type: 'list', allowBlank: true, formulae: [`"${list}"`], showErrorMessage: true,
        errorTitle: 'Valor inválido', error: `Elija un valor de la lista: ${list}.`, errorStyle: 'stop'
      }
    }
  })
  const instructions = workbook.addWorksheet('Instrucciones')
  instructions.columns = [{ width: 48 }, { width: 105 }]
  instructions.addRow(['Cómo importar productos', 'Complete Productos desde la fila 2. La fila de ejemplo también se importa: reemplácela o elimínela. Las columnas con * son obligatorias.'])
  instructions.addRow(['Importante', 'No use separadores de miles: S/ 1.234 se rechaza como precio (tiene 3 decimales). Escriba 1234.00 para mil doscientos treinta y cuatro soles. No se evalúan fórmulas: solo se lee su resultado guardado.'])
  for (const c of PRODUCT_TEMPLATE_COLUMNS) instructions.addRow([c.header, c.help])
  instructions.getRow(1).font = { bold: true }
  instructions.eachRow((row) => { row.alignment = { wrapText: true, vertical: 'top' }; row.height = 45 })
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function scalar(value: ExcelJS.CellValue): Scalar {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || value instanceof Date) return value
  if ('formula' in value || 'sharedFormula' in value) {
    if (value.result === undefined || value.result === null) throw new Error('La fórmula no tiene un resultado guardado. Abra y guarde el archivo en Excel o reemplace la fórmula por un valor.')
    return scalar(value.result)
  }
  if ('richText' in value) return value.richText.map((part) => part.text).join('')
  if ('hyperlink' in value) return value.text
  throw new Error('La celda contiene un error de Excel o un valor no admitido.')
}

/** Expande notación científica de números sin multiplicar montos con punto flotante. */
function numberString(value: number): string {
  const source = String(value)
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(source)
  if (!match) return source
  const [, sign, whole = '', fraction = '', exponent = '0'] = match
  const digits = whole + fraction
  const point = whole.length + Number(exponent)
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

function money(value: Scalar, decimals: 2 | 4): number {
  const source = (typeof value === 'number' ? numberString(value) : text(value)).replace(/^S\/\s*/i, '').replace(',', '.')
  if (!new RegExp(`^-?\\d+(?:\\.\\d{1,${decimals}})?$`).test(source)) {
    throw new Error(`Indique un monto en soles con hasta ${decimals} decimales, sin separadores de miles.`)
  }
  if (decimals === 2) return parseSoles(source)
  const negative = source.startsWith('-')
  const [whole = '0', fraction = ''] = source.replace(/^-/, '').split('.')
  const micro = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  if (micro > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('El costo es demasiado alto.')
  return Number(negative ? -micro : micro)
}

function integer(value: Scalar): number {
  if (!/^-?\d+$/.test(text(value)) || !Number.isSafeInteger(Number(text(value)))) throw new Error('Indique un número entero válido.')
  return Number(text(value))
}

function expiry(value: Scalar, date1904: boolean): string {
  let iso: string
  if (value instanceof Date) {
    iso = Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : ''
  } else if (typeof value === 'number') {
    const day = Math.floor(value)
    // El serial 60 del calendario 1900 corresponde al inexistente 29/02/1900.
    if (!Number.isFinite(value) || day < 0 || day > 2_958_465 || (!date1904 && day === 60)) throw new Error('Fecha de vencimiento inválida.')
    const origin = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)
    iso = new Date(origin + (day - (!date1904 && day > 60 ? 1 : 0)) * 86_400_000).toISOString().slice(0, 10)
  } else {
    const source = text(value)
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(source)
    iso = match ? `${match[3]}-${match[2]}-${match[1]}` : source
  }
  if (!isValidIsoDate(iso)) throw new Error('Fecha de vencimiento inválida. Use dd/mm/aaaa o aaaa-mm-dd.')
  return iso
}

function issueMessage(issue: z.core.$ZodIssue): string {
  // Zod tiene algunos mensajes predeterminados en inglés; no se exponen al usuario.
  if (issue.message && !/^(Too |Invalid |Unrecognized )/.test(issue.message)) return issue.message
  if (issue.code === 'too_big') return `El valor supera el máximo permitido (${issue.maximum}).`
  if (issue.code === 'too_small') return `El valor no alcanza el mínimo permitido (${issue.minimum}).`
  if (issue.code === 'invalid_type') return 'El valor tiene un formato inválido.'
  return 'El valor no es válido para esta columna.'
}

export async function parseProductWorkbook(data: Buffer | ArrayBuffer, opts: { maxRows?: number } = {}): Promise<ParsedProductWorkbook> {
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(data as Parameters<typeof workbook.xlsx.load>[0])
  } catch {
    throw new AppError('VALIDACION', 'El archivo no es un Excel válido (.xlsx).')
  }
  const sheet = workbook.getWorksheet('Productos') ?? workbook.worksheets[0]
  const result: ParsedProductWorkbook = { rows: [], errors: [] }
  const positions = new Map<ColumnKey, number>()
  sheet?.getRow(1).eachCell((cell, index) => {
    let value: Scalar
    try { value = scalar(cell.value) } catch { return }
    const column = PRODUCT_TEMPLATE_COLUMNS.find((c) => normalize(c.header) === normalize(text(value)))
    if (column && !positions.has(column.key)) positions.set(column.key, index)
  })
  const missing = PRODUCT_TEMPLATE_COLUMNS.filter((c) => c.required && !positions.has(c.key))
  if (missing.length || !sheet) {
    result.errors.push({ rowNumber: 1, column: null, message: `Faltan columnas obligatorias: ${missing.map((c) => c.header).join(', ')}.` })
    return result
  }
  const dataRows: ExcelJS.Row[] = []
  sheet.eachRow((row, index) => {
    if (index === 1) return
    let hasData = false
    row.eachCell((cell) => {
      try { if (!blank(scalar(cell.value))) hasData = true } catch { hasData = true }
    })
    if (hasData) dataRows.push(row)
  })
  const maxRows = opts.maxRows ?? 5000
  if (dataRows.length > maxRows) return { rows: [], errors: [{ rowNumber: 1, column: null, message: `El archivo tiene más de ${maxRows} productos. Divídalo en archivos más pequeños.` }] }

  const codes = new Map<string, number>()
  const barcodes = new Map<string, number>()
  for (const row of dataRows) {
    const rowErrors: ImportIssue[] = []
    const add = (key: ColumnKey, message: string): void => { rowErrors.push({ rowNumber: row.number, column: header(key), message }) }
    const values = new Map<ColumnKey, Scalar>()
    for (const c of PRODUCT_TEMPLATE_COLUMNS) {
      const index = positions.get(c.key)
      try { values.set(c.key, index ? scalar(row.getCell(index).value) : null) }
      catch (error) { add(c.key, (error as Error).message); values.set(c.key, null) }
    }
    const get = (key: ColumnKey): Scalar => values.get(key) ?? null
    const read = <T>(key: ColumnKey, parser: (v: Scalar) => T, fallback: T): T => {
      try { return parser(get(key)) } catch (error) { add(key, (error as Error).message); return fallback }
    }
    const baseName = text(get('baseUnitName'))
    const units = [{ name: baseName, factor: 1, priceCents: read('basePrice', (v) => money(v, 2), NaN), isDefault: true, active: true }]
    const unitKeys: ColumnKey[][] = [['baseUnitName', 'basePrice', 'basePrice']]
    for (const number of [2, 3] as const) {
      const nameKey = `unit${number}Name` as const
      const factorKey = `unit${number}Factor` as const
      const priceKey = `unit${number}Price` as const
      if (blank(get(nameKey))) {
        if (!blank(get(factorKey)) || !blank(get(priceKey))) add(nameKey, 'Indique el nombre de la unidad para registrar su factor o precio.')
        continue
      }
      units.push({ name: text(get(nameKey)), factor: read(factorKey, integer, NaN), priceCents: read(priceKey, (v) => money(v, 2), NaN), isDefault: false, active: true })
      unitKeys.push([nameKey, factorKey, priceKey])
    }
    const generic = normalize(text(get('isGeneric')))
    const isGeneric = ['si', 's', 'x', 'true', '1'].includes(generic)
    if (!isGeneric && !['', 'no', 'n', 'false', '0'].includes(generic)) add('isGeneric', 'Indique Sí o No para Genérico.')
    const enumValue = (key: 'saleCondition' | 'taxAffectation', allowed: string[], defaultValue: string): string => {
      const value = normalize(text(get(key))) || defaultValue
      if (!allowed.includes(value)) add(key, `Valores válidos: ${allowed.join(', ')}.`)
      return value
    }
    const barcodeValues = text(get('barcodes')).split(',').map((v) => v.trim()).filter(Boolean)
    const code = text(get('internalCode'))
    const duplicate = (key: ColumnKey, value: string, seen: Map<string, number>): void => {
      const first = seen.get(value)
      if (first !== undefined) add(key, `El código "${value}" está repetido; apareció primero en la fila ${first}.`)
      else seen.set(value, row.number)
    }
    if (code) duplicate('internalCode', code, codes)
    for (const barcode of barcodeValues) duplicate('barcodes', barcode, barcodes)

    const product = productInputSchema.safeParse({
      ...Object.fromEntries(['dci', 'concentration', 'dosageForm', 'presentation', 'laboratoryName', 'categoryName', 'sanitaryRegistration', 'digemidCode', 'shelfLocation'].map((key) => [key, text(get(key as ColumnKey))])),
      internalCode: code, name: text(get('name')), baseUnitName: baseName,
      saleCondition: enumValue('saleCondition', ['libre', 'receta', 'controlado'], 'libre'),
      taxAffectation: enumValue('taxAffectation', ['gravado', 'exonerado', 'inafecto'], 'gravado'),
      minStockBase: blank(get('minStockBase')) ? 0 : read('minStockBase', integer, NaN),
      isGeneric, active: true, units, barcodes: barcodeValues.map((barcode) => ({ barcode, unitName: baseName }))
    })
    if (!product.success) for (const issue of product.error.issues) {
      let key = issue.path[0] as ColumnKey
      if (issue.path[0] === 'units') {
        const keys = unitKeys[Number(issue.path[1])] ?? unitKeys[0]!
        key = keys[issue.path[2] === 'factor' ? 1 : issue.path[2] === 'priceCents' ? 2 : 0]!
      }
      add(columnsByKey.has(key) ? key : 'name', issueMessage(issue))
    }
    const cost = blank(get('unitCostMicro')) ? null : read('unitCostMicro', (v) => money(v, 4), NaN)
    const hasStock = (['lotCode', 'expiryDate', 'qtyBase'] as const).some((key) => !blank(get(key)))
    let initialStock: InitialStockLine | null = null
    if (hasStock) {
      const stock = initialStockLineSchema.safeParse({
        lotCode: text(get('lotCode')),
        expiryDate: read('expiryDate', (v) => expiry(v, workbook.properties.date1904), ''),
        qtyBase: read('qtyBase', integer, NaN), unitCostMicro: cost
      })
      if (stock.success) initialStock = stock.data
      else for (const issue of stock.error.issues) add(issue.path[0] as ColumnKey, issueMessage(issue))
    } else {
      // Un costo aislado no crea stock, pero también debe respetar los límites del esquema.
      const checkedCost = initialStockLineSchema.shape.unitCostMicro.safeParse(cost)
      if (!checkedCost.success) for (const issue of checkedCost.error.issues) add('unitCostMicro', issueMessage(issue))
    }
    if (rowErrors.length === 0 && product.success) {
      result.rows.push({ rowNumber: row.number, product: product.data, initialStock })
    }
    result.errors.push(...rowErrors)
  }
  result.errors.sort((a, b) => a.rowNumber - b.rowNumber)
  return result
}
