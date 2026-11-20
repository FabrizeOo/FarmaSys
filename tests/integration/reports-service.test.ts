import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildReport, previewOf, reportCatalog, reportFilterOptions } from '../../src/main/domains/reports/service'
import { buildReportWorkbook } from '../../src/main/domains/reports/excel'
import { renderReportHtml } from '../../src/main/domains/reports/pdf'
import { dashboardData } from '../../src/main/domains/dashboard/service'
import { openCashSession } from '../../src/main/domains/sales/service'
import { setSetting } from '../../src/main/services/settings'
import type { Permission } from '../../src/shared/permissions'
import { AppError } from '../../src/shared/errors'
import { reportQuerySchema, type ReportDoc, type ReportId, type ReportQuery, type ReportTable } from '../../src/shared/reports'
import { AT, expectStockMatchesLedger, lot, move, NOW, salesSnapshot, session } from './helpers/catalog-db'
import { line, OLD, prescription, reportsDb, SALE_AT } from './helpers/reports-db'

// Catálogo esperado escrito independientemente de REPORTS/canRunReport.
const IDS: ReportId[] = ['ventas_detalle', 'ventas_producto', 'ventas_usuario', 'ventas_comprobante',
  'compras_proveedor', 'kardex_valorizado', 'vencidos_bajas', 'recetas', 'controlados', 'digemid_precios', 'registro_ventas']
const extraPermissions: [ReportId, Permission][] = [
  ['recetas', 'reportes.regulatorios'], ['controlados', 'reportes.regulatorios'], ['digemid_precios', 'reportes.regulatorios'],
  ['compras_proveedor', 'compras.ver'], ['kardex_valorizado', 'inventario.ver'], ['vencidos_bajas', 'inventario.ver']
]
const col = (t: ReportTable, h: string) => {
  const index = t.columns.findIndex(c => c.header === h)
  expect(index, `Columna requerida: ${h}`).toBeGreaterThanOrEqual(0)
  return index
}
const values = (t: ReportTable, h: string) => t.rows.map(r => r[col(t, h)])
const total = (t: ReportTable, h: string) => t.totals?.[col(t, h)]
const summary = (d: ReportDoc, label: string) => {
  const item = d.summary.find(s => s.label === label)
  expect(item, `Indicador requerido: ${label}`).toBeDefined()
  return item!.value
}
const customer = (docType: 'DNI' | 'RUC' | 'CE' | 'PASAPORTE' | 'SIN_DOC' = 'DNI', docNumber: string | null = '00123456') => ({
  docType, docNumber, name: 'Cliente de prueba', address: 'Lima', phone: null, email: null
})

describe('Reportes: integración adversarial independiente de la fase 9', () => {
  let f: Awaited<ReturnType<typeof reportsDb>>
  const db = () => f.db
  const sql = () => db().$client
  const query = (reportId: ReportId, patch: Partial<ReportQuery> = {}): ReportQuery => ({
    reportId, from: '2026-11-13', to: '2026-11-13', branchId: null, userId: null, supplierId: null, ...patch
  })
  const report = (id: ReportId, patch: Partial<ReportQuery> = {}, actor = session()) => buildReport(db(), actor, query(id, patch), NOW)
  const without = (...permissions: Permission[]) => session('owner', { permissions: new Set([...session().permissions].filter(p => !permissions.includes(p))) })
  beforeEach(async () => { f = await reportsDb() })
  afterEach(() => { if (f) { try { expectStockMatchesLedger(db()) } finally { f.close() } } })

  it.each(IDS)('cajero sin permisos no puede construir %s', id => {
    expect(() => report(id, {}, session('cashier'))).toThrow(AppError)
    expect(() => report(id, {}, session('cashier'))).toThrow(expect.objectContaining({ code: 'SIN_PERMISO' }))
  })
  it('catálogo no expone reportes al cajero y muestra los once al administrador', () => {
    expect(reportCatalog(session('cashier'))).toEqual([])
    expect(reportCatalog(session()).map(r => r.id).sort()).toEqual([...IDS].sort())
  })
  it.each(extraPermissions)('%s exige %s también en el servicio', (id, permission) => {
    const actor = without(permission)
    expect(reportCatalog(actor).map(r => r.id)).not.toContain(id)
    expect(() => report(id, {}, actor)).toThrow(expect.objectContaining({ code: 'SIN_PERMISO' }))
  })
  it('no administrador no puede consultar otra sucursal aunque tenga todos los permisos', () => {
    f.otherBranch()
    const actor = session('cashier', { permissions: session().permissions })
    expect(() => report('ventas_detalle', { branchId: 'other' }, actor)).toThrow(expect.objectContaining({ code: 'SIN_PERMISO' }))
  })
  it('administrador puede consultar otra sucursal sin mezclar ventas de la propia', () => {
    const other = f.otherBranch()
    const p = f.product()
    move(db(), p.productId, p.lotId, 10, 2_000_000, { at: OLD, branchId: 'other' })
    f.sell([line(p)], 1180)
    f.sell([line(p, 2)], 2360, SALE_AT, {}, other)
    const d = report('ventas_detalle', { branchId: 'other' })
    expect(d.branchName).toBe('Otra sucursal')
    expect(summary(d, 'Ventas válidas')).toBe(2360)
    expect(d.tables[0]!.rows).toHaveLength(1)
  })
  it('opciones de filtro respetan sucursal y permiso de proveedores', async () => {
    f.otherBranch()
    const p = await f.purchases()
    expect(reportFilterOptions(db(), session()).branches.map(b => b.id)).toEqual(['branch', 'other'])
    const options = reportFilterOptions(db(), session('cashier'))
    expect(options.branches.map(b => b.id)).toEqual(['branch'])
    expect(options.suppliers).toEqual([])
    expect(reportFilterOptions(db(), session()).suppliers).toContainEqual({ id: p.supplierId, name: 'Droguería A' })
  })
  it('ignora filtros no admitidos sin intentar resolver identificadores inexistentes', async () => {
    const p = f.product()
    f.sell([line(p)], 1180)
    await f.purchases()
    await f.controlled()
    const expected: Record<ReportId, [string, number]> = {
      ventas_detalle: ['Ventas válidas', 1416], ventas_producto: ['Venta total', 1416],
      ventas_usuario: ['Total vendido', 1416], ventas_comprobante: ['Ventas válidas', 1416],
      compras_proveedor: ['Total comprado', 1180], kardex_valorizado: ['Productos', 3],
      vencidos_bajas: ['Bajas del periodo', 0], recetas: ['Recetas atendidas', 1],
      controlados: ['Unidades dispensadas', 2], digemid_precios: ['Sin código DIGEMID', 3],
      registro_ventas: ['Importe total', 236]
    }
    for (const id of IDS) {
      const patch: Partial<ReportQuery> = {}
      if (!['ventas_detalle', 'ventas_producto'].includes(id)) patch.userId = 'usuario-inexistente'
      if (id !== 'compras_proveedor') patch.supplierId = 'proveedor-inexistente'
      const d = report(id, patch)
      expect(d.filters, id).toEqual([])
      expect(summary(d, expected[id][0]), id).toBe(expected[id][1])
    }
  })
  it('sin costos.ver elimina columnas y valores sensibles en los once reportes con datos', async () => {
    const p = f.product(1180, 7_654_321)
    f.sell([line(p)], 1180)
    const rx = f.product(100, 2_345_678, 10, { saleCondition: 'receta' })
    f.sell([line(rx)], 100, SALE_AT, { prescription })
    await f.controlled()
    await f.purchases()
    const expired = lot(db(), p.productId, 'VENCIDO', '2026-11-12')
    move(db(), p.productId, expired, 3, 7_654_321, { at: OLD })
    await f.writeOff(p.productId, expired, 'baja_vencimiento', 1)
    const sensitive = /costo|utilidad|margen|valor (inicial|entradas|salidas|final|vencido|a costo)/i
    for (const id of IDS) {
      const safe = report(id, {}, without('costos.ver'))
      expect(safe.withCosts, id).toBe(false)
      expect(safe.summary.some(s => sensitive.test(s.label)), id).toBe(false)
      safe.tables.forEach(t => {
        expect(t.columns.some(c => c.type === 'unitCost' || c.type === 'percent' || sensitive.test(c.header)), id).toBe(false)
        if (['compras_proveedor', 'kardex_valorizado', 'vencidos_bajas', 'recetas', 'controlados'].includes(id)) {
          expect(t.columns.some(c => c.type === 'money'), id).toBe(false)
        }
        for (const row of t.rows) expect(row.length, id).toBe(t.columns.length)
        if (t.totals) {
          expect(t.totals.length).toBe(t.columns.length)
        }
      })
      // Canarios calculados a mano: costo micro 7 654 321, costo redondeado 765 y utilidad 1000−765=235.
      const payload = [...safe.tables.flatMap(t => [...t.rows.flat(), ...(t.totals ?? [])]), ...safe.summary.map(s => s.value)]
      for (const secret of [7_654_321, 2_345_678, 765, 235]) expect(payload, id).not.toContain(secret)
      if (id === 'compras_proveedor') expect(safe.summary.some(s => s.type === 'money')).toBe(false)
    }
  })

  it('detalle conserva anulada, NC negativa y excluye ambas del total y dashboard', async () => {
    const p = f.product()
    f.sell([line(p, 2)], 2360)
    const id = f.sell([line(p)], 1180, '2026-11-13T16:00:00.000Z', { docType: 'boleta' })
    await f.cancel(id)
    const d = report('ventas_detalle')
    const t = d.tables[0]!
    expect(t.flags).toEqual(['anulada', null, 'negativa'])
    expect(values(t, 'Total')).toEqual([1180, 2360, -1180])
    expect(values(t, 'Op. gravadas')).toEqual([1000, 2000, -1000])
    expect(values(t, 'IGV')).toEqual([180, 360, -180])
    expect(total(t, 'Total')).toBe(2360)
    expect(summary(d, 'Ventas válidas')).toBe(2360)
    expect(summary(d, 'N.° de ventas')).toBe(1)
    expect(summary(d, 'Notas de crédito')).toBe(1)
    expect(summary(d, 'Ventas válidas')).toBe(dashboardData(db(), session(), { from: d.from, to: d.to, branchId: null }, NOW).range.salesCents)
  })
  it.each(['ventas_detalle', 'ventas_producto'] as const)('%s filtra por emisor sin incluir otros usuarios', id => {
    const p = f.product()
    f.sell([line(p)], 1180)
    openCashSession(db(), session('cashier'), 0, Date.parse(OLD))
    f.sell([line(p, 2)], 2360, SALE_AT, {}, session('cashier'))
    const d = report(id, { userId: 'cashier' })
    expect(d.filters).toEqual([{ label: 'Usuario', value: 'Nombre cashier' }])
    expect(total(d.tables[0]!, id === 'ventas_detalle' ? 'Total' : 'Venta (con IGV)')).toBe(2360)
  })
  it('ventas por producto calcula neto, costo total final, utilidad y margen en bp', () => {
    const taxed = f.product(1180, 2_000_000)
    const missing = f.product(500, null, 10, { taxAffectation: 'exonerado' })
    const id = f.sell([line(taxed, 3), line(missing, 2)], 4540)
    sql().prepare(`UPDATE sale_item_costs SET cost_micro_final = 4500000 WHERE sale_item_id IN
      (SELECT id FROM sale_items WHERE sale_id = ? AND product_id = ?)`).run(id, taxed.productId)
    const d = report('ventas_producto')
    const t = d.tables[0]!
    expect(values(t, 'Venta sin IGV')).toEqual([3000, 1000])
    expect(values(t, 'Costo')).toEqual([450, null])
    expect(values(t, 'Utilidad')).toEqual([2550, null])
    expect(values(t, 'Margen')).toEqual([8500, null])
    expect(d.notes.join(' ')).toMatch(/1 línea.*sin costo.*no entran/)
    expect(summary(d, 'Utilidad bruta')).toBe(2550)
    for (const h of ['Venta (con IGV)', 'Venta sin IGV', 'Costo', 'Utilidad']) {
      expect(total(t, h)).toBe(values(t, h).reduce<number>((s, v) => s + (typeof v === 'number' ? v : 0), 0))
    }
  })
  it('una línea sin costo del mismo producto no infla la utilidad ni el denominador del margen', () => {
    const p = f.product()
    f.sell([line(p)], 1180)
    const missing = f.sell([line(p, 2)], 2360)
    sql().prepare('DELETE FROM sale_item_costs WHERE sale_item_id IN (SELECT id FROM sale_items WHERE sale_id = ?)').run(missing)
    const t = report('ventas_producto').tables[0]!
    expect(values(t, 'Venta sin IGV')).toEqual([3000])
    expect(values(t, 'Costo')).toEqual([200])
    expect(values(t, 'Utilidad')).toEqual([800])
    expect(values(t, 'Margen')).toEqual([8000])
    expect(total(t, 'Margen')).toBe(8000)
  })
  it('redondea la utilidad por producto después de restar el costo fraccionario', () => {
    const p = f.product(200, 1_005_000, 10, { taxAffectation: 'exonerado' })
    f.sell([line(p)], 200)
    const d = report('ventas_producto')
    // Regresión (corregido en fase 9): antes restaba el costo ya redondeado (101) de 200 y devolvía 99.
    // La utilidad exacta es 99.5 céntimos → 100 half away from zero; subestima utilidad y margen.
    expect(values(d.tables[0]!, 'Utilidad')).toEqual([100])
    expect(summary(d, 'Utilidad bruta')).toBe(100)
  })
  it('ventas por usuario cuenta anulaciones en emisión y calcula ticket sobre ventas válidas', async () => {
    const p = f.product(101, 0, 100, { taxAffectation: 'exonerado' })
    f.sell([line(p)], 101)
    f.sell([line(p, 2)], 202)
    openCashSession(db(), session('cashier'), 0, Date.parse(OLD))
    const id = f.sell([line(p)], 101, SALE_AT, { docType: 'boleta' }, session('cashier'))
    await f.cancel(id, '2026-11-14T18:00:00.000Z')
    const t = report('ventas_usuario').tables[0]!
    expect(t.rows).toEqual([
      ['Nombre owner', 2, 303, 152, 0, 0, 303], ['Nombre cashier', 0, 0, 0, 1, 101, 0]
    ])
    expect(total(t, 'Total vendido')).toBe(303)
    expect(total(t, 'Ticket promedio')).toBe(152)
    expect(report('ventas_usuario', { from: '2026-11-14', to: '2026-11-14' }).tables[0]!.rows).toEqual([])
  })
  it('utilidad por usuario conserva medio céntimo hasta calcular la diferencia', () => {
    const p = f.product(200, 1_005_000, 10, { taxAffectation: 'exonerado' })
    f.sell([line(p)], 200)
    const t = report('ventas_usuario').tables[0]!
    // Regresión (corregido en fase 9): antes redondeaba primero el costo: 200−101=99 en lugar de
    // redondear 200−100.5=99.5 a 100. El reporte contradice la utilidad del dashboard.
    expect(values(t, 'Utilidad bruta')).toEqual([100])
    expect(total(t, 'Utilidad bruta')).toBe(100)
  })
  it('utilidad por usuario sin costos conocidos queda en blanco y se avisa (no S/ 0.00)', () => {
    const p = f.product(200, null, 10, { taxAffectation: 'exonerado' })
    f.sell([line(p)], 200)
    const d = report('ventas_usuario')
    expect(values(d.tables[0]!, 'Utilidad bruta')).toEqual([null])
    expect(total(d.tables[0]!, 'Utilidad bruta')).toBeNull()
    const byProduct = report('ventas_producto')
    expect(total(byProduct.tables[0]!, 'Costo')).toBeNull()
    expect(total(byProduct.tables[0]!, 'Utilidad')).toBeNull()
    expect(summary(byProduct, 'Utilidad bruta')).toBe('Sin costos registrados')
    expect(d.notes.join(' ')).toMatch(/1 línea\(s\) vendida\(s\) sin costo/)
  })
  it('controlados conserva en el balance un producto reclasificado después de dispensarlo', async () => {
    const c = await f.controlled()
    sql().prepare("UPDATE products SET sale_condition = 'receta' WHERE id = ?").run(c.productId)
    const d = report('controlados')
    expect(d.tables[1]!.rows).toHaveLength(1)
    expect(summary(d, 'Productos controlados')).toBe(1)
  })
  it('por comprobante: rangos, NC, pago mixto y día de emisión sin duplicar cobros', async () => {
    const p = f.product(118)
    f.sell([line(p)], 118, SALE_AT, { docType: 'boleta', payments: [
      { method: 'efectivo', amountCents: 50, receivedCents: 100, reference: null },
      { method: 'yape', amountCents: 68, receivedCents: null, reference: 'Y-001' }
    ] })
    const id = f.sell([line(p)], 118, SALE_AT, { docType: 'boleta' })
    await f.cancel(id, '2026-11-14T18:00:00.000Z')
    f.sell([line(p, 2)], 236, '2026-11-14T05:00:00.000Z')
    const d = report('ventas_comprobante', { to: '2026-11-14' })
    const series = d.tables[0]!
    expect(series.rows.find(r => r[1] === 'B001')).toEqual(['Boleta', 'B001', '00000001', '00000002', 2, 1, 118])
    expect(series.rows.find(r => r[1] === 'BC01')).toEqual(['Nota de crédito', 'BC01', '00000001', '00000001', 1, null, -118])
    expect(total(series, 'Importe')).toBe(354)
    const methods = d.tables[1]!
    expect(methods.rows.find(r => r[0] === 'Efectivo')).toEqual(['Efectivo', 2, 286])
    expect(methods.rows.find(r => r[0] === 'Yape')).toEqual(['Yape', 1, 68])
    expect(total(methods, 'Importe')).toBe(354)
    expect(d.tables[2]!.rows).toEqual([['2026-11-13', 1, 118, 1], ['2026-11-14', 1, 236, 0]])
  })
  it('registro 14.1 mantiene anulada positiva y NC con referencia; suma céntimos y ordena', async () => {
    const p = f.product(118)
    f.sell([line(p)], 118) // interna: no debe figurar
    const boleta = f.sell([line(p, 2)], 236, SALE_AT, { docType: 'boleta', customer: customer() })
    f.sell([line(p)], 118, SALE_AT, { docType: 'factura', customer: customer('RUC', '20100070970') })
    await f.cancel(boleta)
    const d = report('registro_ventas')
    const t = d.tables[1]!
    expect(values(t, 'Tipo (tabla 10)')).toEqual(['01', '03', '07'])
    expect(values(t, 'Tipo doc. identidad (tabla 2)')).toEqual(['6', '1', '1'])
    expect(values(t, 'Importe total')).toEqual([118, 236, -236])
    expect(values(t, 'Base imponible gravada')).toEqual([100, 200, -200])
    expect(t.flags).toEqual([null, null, 'negativa'])
    expect(values(t, 'Ref. fecha')).toEqual([null, null, '2026-11-13'])
    expect(values(t, 'Ref. tipo')).toEqual([null, null, '03'])
    expect(values(t, 'Ref. serie')).toEqual([null, null, 'B001'])
    expect(values(t, 'Ref. número')).toEqual([null, null, '00000001'])
    for (const h of ['Base imponible gravada', 'IGV', 'Importe total']) {
      expect(total(t, h)).toBe(values(t, h).reduce<number>((s, v) => s + Number(v), 0))
    }
    expect(total(t, 'Importe total')).toBe(118)
    expect(total(d.tables[0]!, 'Importe total')).toBe(118)
    expect(summary(d, 'Importe total')).toBe(118)
  })
  it('registro ordena primero fecha, luego tipo, serie y número aunque se emitan al revés', () => {
    const p = f.product(118)
    f.sell([line(p)], 118, '2026-11-14T17:00:00.000Z', { docType: 'boleta' })
    f.sell([line(p)], 118, SALE_AT, { docType: 'boleta' })
    const t = report('registro_ventas', { to: '2026-11-14' }).tables[1]!
    expect(values(t, 'Fecha de emisión')).toEqual(['2026-11-13', '2026-11-14'])
    expect(values(t, 'Número')).toEqual(['00000002', '00000001'])
  })
  it.each([['CE', '000123456', '4'], ['PASAPORTE', 'AB12345', '7'], ['SIN_DOC', null, '0']] as const)(
    'registro mapea documento %s al código %s de tabla 2', (type, number, code) => {
      const p = f.product(118)
      f.sell([line(p)], 118, SALE_AT, { docType: 'boleta', customer: customer(type, number) })
      expect(values(report('registro_ventas').tables[1]!, 'Tipo doc. identidad (tabla 2)')).toEqual([code])
    }
  )
  it('compras excluye borrador, tacha anulada y conserva saldo tras pago parcial', async () => {
    await f.purchases()
    const d = report('compras_proveedor')
    const t = d.tables[1]!
    expect(t.rows).toHaveLength(2)
    expect(t.flags).toEqual([null, 'anulada'])
    expect(values(t, 'Total')).toEqual([1180, 1180])
    expect(values(t, 'Saldo por pagar')).toEqual([800, 0])
    expect(total(t, 'Total')).toBe(1180)
    expect(total(t, 'Saldo por pagar')).toBe(800)
    expect(summary(d, 'Compras confirmadas')).toBe(1)
    expect(summary(d, 'Saldo por pagar')).toBe(800)
    expect(values(d.tables[0]!, 'Anuladas')).toEqual([1])
    // El sufijo interno que libera la clave única al anular nunca se muestra (revisión Codex fase 9).
    expect((values(t, 'Número') as string[]).every(n => !n.includes('~'))).toBe(true)
  })
  it('sin cuentas_pagar.gestionar las compras no muestran saldos con proveedores', async () => {
    await f.purchases()
    const d = report('compras_proveedor', {}, without('cuentas_pagar.gestionar'))
    for (const t of d.tables) expect(t.columns.map(c => c.header)).not.toContain('Saldo por pagar')
    expect(d.summary.map(x => x.label)).not.toContain('Saldo por pagar')
    expect(values(d.tables[1]!, 'Total')).toEqual([1180, 1180])
  })
  it('compras admite filtro de proveedor y devuelve vacío para otro proveedor real', async () => {
    const p = await f.purchases()
    expect(report('compras_proveedor', { supplierId: p.supplierId }).filters).toEqual([{ label: 'Proveedor', value: 'Droguería A' }])
    sql().prepare(`INSERT INTO suppliers (id, ruc, business_name, created_at, updated_at)
      VALUES ('supplier-empty', '20600000005', 'Otro proveedor', ?, ?)`).run(AT, AT)
    expect(report('compras_proveedor', { supplierId: 'supplier-empty' }).tables[0]!.rows).toEqual([])
  })
  it('kardex separa medianoche Lima, costo ponderado y conserva la identidad de valores', () => {
    const p = f.product(118, null, 0)
    move(db(), p.productId, p.lotId, 10, 1_000_000, { at: '2026-11-13T04:59:59.999Z' })
    move(db(), p.productId, p.lotId, 10, 3_000_000, { at: '2026-11-13T05:00:00.000Z' })
    move(db(), p.productId, p.lotId, -5, null, { at: '2026-11-14T04:59:59.999Z' })
    move(db(), p.productId, p.lotId, 7, 9_000_000, { at: '2026-11-14T05:00:00.000Z' })
    const t = report('kardex_valorizado').tables[0]!
    const expected: Record<string, number> = { 'Saldo inicial': 10, 'Valor inicial': 1000, Entradas: 10,
      'Valor entradas': 3000, Salidas: 5, 'Valor salidas': 1000, 'Saldo final': 15, 'Costo promedio': 2_000_000, 'Valor final': 3000 }
    for (const [h, v] of Object.entries(expected)) expect(values(t, h)).toEqual([v])
    expect(Number(total(t, 'Valor inicial')) + Number(total(t, 'Valor entradas')) - Number(total(t, 'Valor salidas'))).toBe(total(t, 'Valor final'))
  })
  it('kardex sin costo muestra valores en blanco y nota; no confunde con costo cero', () => {
    const unknown = f.product(118, null, 4)
    const free = f.product(118, 0, 5)
    const d = report('kardex_valorizado')
    const t = d.tables[0]!
    expect(values(t, 'Valor inicial')).toEqual([null, 0])
    expect(values(t, 'Valor final')).toEqual([null, 0])
    expect(values(t, 'Saldo final')).toEqual([4, 5])
    expect(d.notes.join(' ')).toMatch(/1 producto.*sin costo.*blanco/)
    expect(unknown.productId).not.toBe(free.productId)
  })
  it('vencidos respeta stock positivo y horizonte configurable inclusive', () => {
    setSetting(db(), 'expiry_alert_days', [7, 15], null, AT)
    const p = f.product(118, 500_000, 0)
    for (const [code, expiry, qty] of [['VENCIDO', '2026-11-12', 3], ['HOY', '2026-11-13', 2],
      ['LIMITE', '2026-11-28', 1], ['LEJOS', '2026-11-29', 5], ['AGOTADO', '2026-11-12', 0]] as const) {
      const l = lot(db(), p.productId, code, expiry)
      if (qty) move(db(), p.productId, l, qty, 500_000, { at: OLD })
    }
    const d = report('vencidos_bajas')
    expect(values(d.tables[0]!, 'Lote')).toEqual(['VENCIDO'])
    expect(values(d.tables[0]!, 'Días')).toEqual([1])
    expect(values(d.tables[0]!, 'Valor a costo')).toEqual([150])
    expect(values(d.tables[1]!, 'Lote')).toEqual(['HOY', 'LIMITE'])
    expect(values(d.tables[1]!, 'Días')).toEqual([0, 15])
  })
  it('bajas y mermas incluyen autorización, motivo y solo movimientos del periodo local', async () => {
    const p = f.product(118, 500_000, 0)
    const expired = lot(db(), p.productId, 'VENCIDO', '2026-11-12')
    move(db(), p.productId, expired, 10, 500_000, { at: OLD })
    await f.writeOff(p.productId, expired, 'merma', 1, '2026-11-13T04:59:59.999Z')
    await f.writeOff(p.productId, expired, 'baja_vencimiento', 2, '2026-11-13T05:00:00.000Z')
    await f.writeOff(p.productId, expired, 'merma', 3, '2026-11-14T04:59:59.999Z')
    await f.writeOff(p.productId, expired, 'merma', 1, '2026-11-14T05:00:00.000Z')
    const t = report('vencidos_bajas').tables[2]!
    expect(values(t, 'Cantidad')).toEqual([2, 3])
    expect(values(t, 'Autorizó')).toEqual(['Nombre owner', 'Nombre owner'])
    expect(values(t, 'Motivo')).toEqual(['Envases deteriorados', 'Envases deteriorados'])
    expect(values(t, 'Valor a costo')).toEqual([100, 150])
    expect(total(t, 'Valor a costo')).toBe(250)
  })
  it('recetas conserva médico, CMP, paciente y venta anulada sin duplicar NC', async () => {
    const p = f.product(118, 200_000, 10, { saleCondition: 'receta', name: 'Con receta' })
    const id = f.sell([line(p, 2)], 236, SALE_AT, { docType: 'boleta', prescription })
    await f.cancel(id)
    const d = report('recetas')
    const t = d.tables[0]!
    expect(t.rows).toHaveLength(1)
    expect(t.flags).toEqual(['anulada'])
    expect(values(t, 'CMP')).toEqual(['00123'])
    expect(values(t, 'Paciente')).toEqual(['Juan Paciente'])
    expect(values(t, 'Productos dispensados')).toEqual(['Con receta × 2 tableta'])
    expect(summary(d, 'Recetas atendidas')).toBe(0)
    expect(summary(d, 'Anuladas')).toBe(1)
  })
  it('controlados registra por lote con aprobación QF y CQFP, además de receta especial', async () => {
    await f.controlled()
    const d = report('controlados')
    const t = d.tables[0]!
    expect(t.rows).toHaveLength(2)
    expect(values(t, 'Cantidad')).toEqual([1, 1])
    expect(new Set(values(t, 'Lote'))).toEqual(new Set(['CERCA', 'VIGENTE']))
    expect(values(t, 'Aprobó Q.F. (CQFP)')).toEqual(['Nombre supervisor (01234)', 'Nombre supervisor (01234)'])
    expect(values(t, 'Receta especial')).toEqual(['RX-001', 'RX-001'])
    expect(summary(d, 'Unidades dispensadas')).toBe(2)
    expect(values(d.tables[1]!, 'Saldo inicial')).toEqual([11])
    expect(values(d.tables[1]!, 'Egresos')).toEqual([2])
    expect(values(d.tables[1]!, 'Saldo final')).toEqual([9])
  })
  it('controlados anulados quedan tachados y devolución repone balance por producto', async () => {
    const p = await f.controlled()
    await f.cancel(p.saleId)
    const d = report('controlados')
    expect(d.tables[0]!.flags).toEqual(['anulada', 'anulada'])
    expect(summary(d, 'Dispensaciones')).toBe(0)
    expect(summary(d, 'Unidades dispensadas')).toBe(0)
    const t = d.tables[1]!
    expect(values(t, 'Saldo inicial')).toEqual([11])
    expect(values(t, 'Ingresos')).toEqual([2])
    expect(values(t, 'Egresos')).toEqual([2])
    expect(values(t, 'Saldo final')).toEqual([11])
  })

  function history(p: { productId: string; unitId: string }, oldPrice: number, newPrice: number, at: string) {
    sql().prepare(`INSERT INTO price_history (id, created_at, updated_at, product_id, unit_id, old_price_cents, new_price_cents, changed_by, reason, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'owner', 'Cambio de precio', ?)`).run(`hist-${at}-${p.unitId}`, at, at, p.productId, p.unitId, oldPrice, newPrice, at)
    sql().prepare('UPDATE product_units SET price_cents = ? WHERE id = ?').run(newPrice, p.unitId)
  }
  const month = { from: '2026-11-01', to: '2026-11-30' }
  it('DIGEMID toma old_price del primer cambio posterior al cierre, no del último', () => {
    const p = f.product(500, null, 0, { digemidCode: '000123' })
    history(p, 500, 1000, '2026-12-01T05:00:00.000Z')
    history(p, 1000, 2000, '2026-12-10T17:00:00.000Z')
    const d = report('digemid_precios', month)
    expect(values(d.tables[0]!, 'Precio unitario')).toEqual([500])
    expect(values(d.tables[0]!, 'CodProd')).toEqual(['000123'])
    expect(d.tables[0]!.plain).toBe(true)
  })
  it('DIGEMID incluye cambio justo antes de medianoche Lima al nuevo precio', () => {
    const p = f.product(500, null, 0, { digemidCode: '000123' })
    history(p, 500, 700, '2026-12-01T04:59:59.999Z')
    expect(values(report('digemid_precios', month).tables[0]!, 'Precio unitario')).toEqual([700])
  })
  it('DIGEMID separa producto sin código y excluye inactivo de ambas tablas', () => {
    const missing = f.product(118, null, 0, { name: 'Sin código' })
    const inactive = f.product(118, null, 0, { name: 'Inactivo', digemidCode: '002' })
    sql().prepare('UPDATE products SET active = 0 WHERE id = ?').run(inactive.productId)
    const d = report('digemid_precios', month)
    expect(d.tables[0]!.rows).toEqual([])
    expect(values(d.tables[1]!, 'Producto')).toEqual(['Sin código'])
    expect(summary(d, 'Sin código DIGEMID')).toBe(1)
    expect(sql().prepare('SELECT digemid_code FROM products WHERE id = ?').get(missing.productId)).toEqual({ digemid_code: null })
  })
  it('DIGEMID ignora unidades con precio 0 (no se venden) al elegir precio unitario y empaque', () => {
    f.product(0, null, 0, { digemidCode: '000888', units: [
      { name: 'tableta', factor: 1, priceCents: 0, isDefault: false },
      { name: 'blíster', factor: 10, priceCents: 500, isDefault: true },
      { name: 'caja', factor: 100, priceCents: 0, isDefault: false }
    ] })
    const d = report('digemid_precios', month)
    const t = d.tables[0]!
    expect(values(t, 'Precio unitario')).toEqual([50])
    expect(values(t, 'Unidades por empaque')).toEqual([10])
    expect(values(t, 'Precio por empaque')).toEqual([500])
    expect(d.tables[2]!.rows).toEqual([])
  })
  it('DIGEMID de un mes cerrado incluye producto y empaque desactivados después del cierre', () => {
    const p = f.product(500, null, 0, { digemidCode: '000777', units: [
      { name: 'tableta', factor: 1, priceCents: 50, isDefault: true }, { name: 'caja', factor: 10, priceCents: 450, isDefault: false }
    ] })
    const later = '2026-12-05T17:00:00.000Z'
    sql().prepare("UPDATE product_units SET active = 0, updated_at = ? WHERE product_id = ? AND name = 'caja'").run(later, p.productId)
    sql().prepare('UPDATE products SET active = 0, updated_at = ? WHERE id = ?').run(later, p.productId)
    const t = report('digemid_precios', month).tables[0]!
    expect(values(t, 'CodProd')).toEqual(['000777'])
    expect(values(t, 'Unidades por empaque')).toEqual([10])
    expect(values(t, 'Precio por empaque')).toEqual([450])
  })
  it('kardex y vencidos con todos los costos desconocidos no rompen: indicadores en texto y archivos generables', async () => {
    const p = f.product(118, null, 4)
    const expired = lot(db(), p.productId, 'VENCIDO-SC', '2026-11-01')
    move(db(), p.productId, expired, 2, null, { at: OLD })
    const k = report('kardex_valorizado')
    expect(summary(k, 'Valor final')).toBe('Sin costos registrados')
    const v = report('vencidos_bajas')
    expect(summary(v, 'Valor vencido')).toBe('Sin costos registrados')
    for (const d of [k, v]) {
      expect(() => renderReportHtml(d)).not.toThrow()
      await expect(buildReportWorkbook(d)).resolves.toBeInstanceOf(Buffer)
    }
  })
  it('kardex no inventa salidas por residuos de redondeo (todo se concilia en micro-céntimos)', () => {
    const p = f.product(118, null, 0)
    // 1 unidad a 0,4 céntimos antes del periodo y otra igual dentro: sin salidas.
    move(db(), p.productId, p.lotId, 1, 4_000, { at: '2026-11-12T17:00:00.000Z' })
    move(db(), p.productId, p.lotId, 1, 4_000, { at: '2026-11-13T17:00:00.000Z' })
    const t = report('kardex_valorizado').tables[0]!
    expect(values(t, 'Salidas')).toEqual([0])
    expect(values(t, 'Valor salidas')).toEqual([0])
    expect(values(t, 'Valor final')).toEqual([1])
  })
  it('DIGEMID prioriza precio base y reporta empaque mayor aunque tenga precio unitario distinto', () => {
    f.product(111, null, 0, { digemidCode: '0001', units: [
      { name: 'tableta', factor: 1, priceCents: 111, isDefault: true },
      { name: 'caja', factor: 10, priceCents: 999 }
    ] })
    const t = report('digemid_precios', month).tables[0]!
    expect(values(t, 'Precio unitario')).toEqual([111])
    expect(values(t, 'Precio por empaque')).toEqual([999])
    expect(values(t, 'Unidades por empaque')).toEqual([10])
  })
  it('DIGEMID usa empaque menor dividido por factor con empate half away from zero', () => {
    const p = f.product(111, null, 0, { digemidCode: '0001', units: [
      { name: 'tableta', factor: 1, priceCents: 111, isDefault: true },
      { name: 'blíster', factor: 2, priceCents: 101 }, { name: 'caja', factor: 10, priceCents: 999 }
    ] })
    sql().prepare('UPDATE product_units SET active = 0 WHERE id = ?').run(p.unitId)
    const t = report('digemid_precios', month).tables[0]!
    expect(values(t, 'Precio unitario')).toEqual([51]) // 101 / 2 = 50.5 → 51 céntimos.
    expect(values(t, 'Precio por empaque')).toEqual([999])
  })
  it('preview recorta cada tabla a 200 sin alterar documento, flags, totales ni summary', () => {
    const d = report('ventas_detalle')
    d.tables[0]!.rows = Array.from({ length: 205 }, (_, i) => [`Cliente ${i}`, i])
    d.tables[0]!.flags = d.tables[0]!.rows.map((_, i) => i % 2 ? 'anulada' : null)
    d.tables[0]!.totals = ['TOTAL', 20910]
    d.summary = [{ label: 'Total', value: 20910, type: 'money' }]
    d.tables.push({ ...d.tables[0]!, title: 'Corta', rows: [['A', 1]], flags: [null] })
    const before = structuredClone(d)
    const p = previewOf(d)
    expect(p.tables[0]!.rows).toEqual(d.tables[0]!.rows.slice(0, 200))
    expect(p.tables[0]!.totalRows).toBe(205)
    expect(p.tables[0]!.flags).toEqual(Array.from({ length: 200 }, (_, i) => i % 2 ? 'anulada' : null))
    expect(p.tables[0]!.totals).toEqual(['TOTAL', 20910])
    expect(p.summary).toEqual(before.summary)
    expect(p.tables[1]!.rows).toEqual([['A', 1]])
    expect(d).toEqual(before)
  })
  it('preview conserva exactamente 200 filas sin señalar un recorte inexistente', () => {
    const d = report('ventas_detalle')
    d.tables[0]!.rows = Array.from({ length: 200 }, (_, i) => [i])
    const p = previewOf(d)
    expect(p.tables[0]!.rows).toHaveLength(200)
    expect(p.tables[0]!.totalRows).toBeUndefined()
  })
  it('los once reportes y sus opciones no escriben en ninguna tabla', async () => {
    const p = f.product()
    f.sell([line(p)], 1180, SALE_AT, { docType: 'boleta' })
    await f.purchases()
    const before = salesSnapshot(db())
    for (const id of IDS) { previewOf(report(id)); reportCatalog(session()) }
    reportFilterOptions(db(), session())
    expect(salesSnapshot(db())).toEqual(before)
  })
})

describe('Consulta compartida: validación independiente', () => {
  it.each([
    { from: '2026-02-29' }, { to: '2026-13-01' }, { from: '2026-11-14' },
    { from: '2024-11-13', to: '2026-11-14' }, { reportId: 'reporte_inventado' }
  ])('rechaza consulta inválida %j', patch => {
    expect(reportQuerySchema.safeParse({ reportId: 'ventas_detalle', from: '2026-11-13', to: '2026-11-13', ...patch }).success).toBe(false)
  })
  it('admite día único y normaliza filtros omitidos a null', () => {
    expect(reportQuerySchema.parse({ reportId: 'ventas_detalle', from: '2026-11-13', to: '2026-11-13' })).toEqual({
      reportId: 'ventas_detalle', from: '2026-11-13', to: '2026-11-13', branchId: null, userId: null, supplierId: null
    })
  })
})
