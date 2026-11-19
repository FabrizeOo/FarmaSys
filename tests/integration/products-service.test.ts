import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { productSearchSchema } from '../../src/shared/catalog'
import { ensureSearchIndex, equivalents, ftsQuery, getProduct, rebuildSearchIndex, reindexProduct, saveProduct, searchProducts, setProductActive } from '../../src/main/domains/products/service'
import { setSetting } from '../../src/main/services/settings'
import { newId } from '../../src/shared/ids'
import { AT, authDb, context, createProduct, editData, expectStockMatchesLedger, lot, move, productData, session, TODAY } from './helpers/catalog-db'

describe('catálogo independiente: precios, unidades, códigos y búsqueda real FTS5', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { f = await authDb() })
  afterEach(() => f.close())
  const get = (id: string) => getProduct(f.db, context(), id)
  const search = (q = '', filter = 'todos', withCosts = false) => searchProducts(f.db, context(withCosts), productSearchSchema.parse({ q, filter }))
  const save = (id: string, data = editData(f.db, id), canEditPrices = true) => saveProduct(f.db, session(), id, data, { canEditPrices, at: AT, priceReason: 'Revisión de precio' })
  const snapshot = () => Object.fromEntries(['products', 'product_units', 'product_barcodes', 'price_history', 'audit_log', 'laboratories', 'categories', 'products_fts']
    .map((t) => [t, f.db.$client.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]))

  it('crea códigos consecutivos, unidades, historial inicial y auditoría; editar precio registra antes/después', () => {
    const id = createProduct(f.db, { units: [{ name: 'tableta', factor: 1, priceCents: 100 }, { name: 'caja', factor: 10, priceCents: 850, isDefault: true }] })
    expect(get(id)).toMatchObject({ internalCode: 'P000001', basePriceCents: 100, defaultPriceCents: 850, hasMovements: false })
    expect(get(createProduct(f.db)).internalCode).toBe('P000002')
    expect(get(id).units.map((u) => [u.name, u.factor, u.priceCents, u.isBase, u.isDefault])).toEqual([
      ['tableta', 1, 100, true, false], ['caja', 10, 850, false, true]
    ])
    expect(get(id).priceHistory.map((h) => [h.oldPriceCents, h.newPriceCents]).sort((a, b) => a[1]! - b[1]!)).toEqual([[null, 100], [null, 850]])
    const data = editData(f.db, id)
    data.units[0]!.priceCents = 130
    save(id, data)
    expect(get(id).priceHistory).toContainEqual(expect.objectContaining({ oldPriceCents: 100, newPriceCents: 130, changedBy: 'Nombre owner', reason: 'Revisión de precio' }))
    const historySize = get(id).priceHistory.length
    save(id)
    expect(get(id).priceHistory).toHaveLength(historySize)
    expect(f.db.$client.prepare('SELECT action FROM audit_log WHERE entity_id = ? ORDER BY rowid').all(id)).toEqual([
      { action: 'producto.crear' }, { action: 'producto.editar' }, { action: 'producto.editar' }
    ])
  })

  it('sin precios.editar permite crear en cero y editar descripción, pero no crear/cambiar precios', () => {
    const zero = productData({ units: [{ name: 'unidad', factor: 1, priceCents: 0 }] })
    const id = saveProduct(f.db, session('cashier'), null, zero, { canEditPrices: false, at: AT })
    save(id, editData(f.db, id, { name: 'Nombre actualizado' }), false)
    expect(get(id).name).toBe('Nombre actualizado')
    const before = snapshot()
    const price = editData(f.db, id); price.units[0]!.priceCents = 1
    expect(() => save(id, price, false)).toThrowError(expect.objectContaining({ code: 'SIN_PERMISO' }))
    expect(() => saveProduct(f.db, session('cashier'), null, productData(), { canEditPrices: false, at: AT })).toThrowError(expect.objectContaining({ code: 'SIN_PERMISO' }))
    expect(snapshot()).toEqual(before)
  })

  it('no permite cambiar factor base aunque se agregue otra unidad de factor uno; quitar unidad solo desactiva', () => {
    const id = createProduct(f.db, { units: [{ name: 'tableta', factor: 1, priceCents: 100 }, { name: 'caja', factor: 10, priceCents: 900 }] })
    const data = editData(f.db, id)
    data.units[0]!.factor = 2
    data.units.push({ name: 'nueva base', factor: 1, priceCents: 50, active: true, isDefault: false })
    const before = snapshot()
    expect(() => save(id, data)).toThrowError(expect.objectContaining({ code: 'REGLA_NEGOCIO' }))
    expect(snapshot()).toEqual(before)
    const box = get(id).units.find((u) => u.factor === 10)!
    save(id, editData(f.db, id, { units: [get(id).units[0]!] }))
    expect(get(id).units.find((u) => u.id === box.id)).toMatchObject({ active: false, factor: 10 })
    expect(f.db.$client.prepare('SELECT deleted_at FROM product_units WHERE id = ?').get(box.id)).toEqual({ deleted_at: null })
  })

  it.each(['venta', 'compra'] as const)('factor usado en %s queda congelado sin tocar documentos históricos', (kind) => {
    const id = createProduct(f.db, { units: [{ name: 'tableta', factor: 1, priceCents: 100 }, { name: 'caja', factor: 10, priceCents: 900 }] })
    const box = get(id).units.find((u) => u.factor === 10)!
    const sql = f.db.$client
    const ref = newId()
    if (kind === 'venta') {
      sql.prepare(`INSERT INTO sales (id, branch_id, created_at, updated_at, terminal_id, doc_type, series, number, issued_at, issue_date, igv_rate_bp, user_id)
        VALUES (?, 'branch', ?, ?, 'terminal', 'nota_venta', 'NV01', 1, ?, ?, 1800, 'owner')`).run(ref, AT, AT, AT, TODAY)
      sql.prepare(`INSERT INTO sale_items (id, created_at, updated_at, sale_id, line_no, product_id, unit_id, product_name, unit_name, unit_factor, qty_units, qty_base,
        tax_affectation, sunat_affectation_code, igv_rate_bp, sale_condition) VALUES (?, ?, ?, ?, 1, ?, ?, 'Producto', 'caja', 10, 1, 10, 'gravado', '10', 1800, 'libre')`).run(newId(), AT, AT, ref, id, box.id)
    } else {
      const supplier = newId()
      sql.prepare("INSERT INTO suppliers (id, created_at, updated_at, ruc, business_name) VALUES (?, ?, ?, '20100070970', 'Proveedor prueba')").run(supplier, AT, AT)
      sql.prepare(`INSERT INTO purchases (id, created_at, updated_at, supplier_id, doc_type, doc_number, issue_date, received_at, user_id)
        VALUES (?, ?, ?, ?, 'factura', '1', ?, ?, 'owner')`).run(ref, AT, AT, supplier, TODAY, AT)
      sql.prepare(`INSERT INTO purchase_items (id, created_at, updated_at, purchase_id, line_no, product_id, unit_id, unit_factor, qty_units, qty_base, lot_id, lot_code, expiry_date)
        VALUES (?, ?, ?, ?, 1, ?, ?, 10, 1, 10, ?, 'LOT-1', '2027-01-01')`).run(newId(), AT, AT, ref, id, box.id, lot(f.db, id))
    }
    const before = snapshot()
    const data = editData(f.db, id)
    data.units.find((u) => u.id === box.id)!.factor = 20
    expect(() => save(id, data)).toThrowError(expect.objectContaining({ code: 'REGLA_NEGOCIO' }))
    expect(snapshot()).toEqual(before)
  })

  it('código de barras ajeno da CONFLICTO y rollback; retirarlo permite reactivarlo en otro producto', () => {
    const a = createProduct(f.db, { barcodes: [{ barcode: '7750001234567', unitName: 'tableta' }] })
    const b = createProduct(f.db)
    const before = snapshot()
    expect(() => save(b, editData(f.db, b, { name: 'No debe persistir', laboratoryName: 'Tampoco persiste', barcodes: [{ barcode: '7750001234567' }] }))).toThrowError(expect.objectContaining({ code: 'CONFLICTO' }))
    expect(snapshot()).toEqual(before)
    save(a, editData(f.db, a, { barcodes: [] }))
    save(b, editData(f.db, b, { barcodes: [{ barcode: '7750001234567', unitName: 'tableta' }] }))
    expect(get(a).barcodes).toEqual([])
    expect(get(b).barcodes).toEqual([{ barcode: '7750001234567', unitName: 'tableta' }])
    expect(f.db.$client.prepare('SELECT product_id, deleted_at FROM product_barcodes WHERE barcode = ?').get('7750001234567')).toEqual({ product_id: b, deleted_at: null })
    expect(search('7750001234567').map((x) => x.id)).toEqual([b])
  })

  it('código interno no distingue mayúsculas y un duplicado no deja unidades, índice ni auditoría', () => {
    createProduct(f.db, { internalCode: 'AbC.123' })
    const before = snapshot()
    expect(() => createProduct(f.db, { internalCode: 'aBc.123' })).toThrowError(expect.objectContaining({ code: 'CONFLICTO' }))
    expect(snapshot()).toEqual(before)
  })

  it.each([
    ['parac', 'Paracetamol Genérico', null, null],
    ['acetil', 'Analgésico', 'Ácido acetilsalicílico', null],
    ['medifar', 'Otro nombre', null, 'Medifarma'],
    ['acido', 'Ácido fólico', null, null]
  ])('FTS encuentra %s por nombre/DCI/laboratorio y elimina tildes', (q, name, dci, laboratoryName) => {
    const id = createProduct(f.db, { name, dci, laboratoryName })
    createProduct(f.db, { name: 'Ibuprofeno', dci: 'Ibuprofeno' })
    expect(search(q).map((r) => r.id)).toEqual([id])
  })

  it.each(['"parac"', '(parac*)', 'parac***', '"', '*', '()', 'parac OR ibuprofeno', 'NEAR(parac ibuprofeno)', 'name:parac', "'; DROP TABLE products; --"])('FTS trata %s como texto, sin errores ni inyección de operadores', (q) => {
    createProduct(f.db)
    createProduct(f.db, { name: 'Ibuprofeno', dci: 'Ibuprofeno' })
    expect(() => search(q)).not.toThrow()
    if (q.includes('OR') || q.includes('NEAR')) expect(search(q)).toEqual([])
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM products').get()).toEqual({ n: 2 })
    const safe = ftsQuery(q)
    if (safe !== null) expect(safe).toMatch(/^("[\p{L}\p{N}]+"\*)( "[\p{L}\p{N}]+"\*){0,7}$/u)
  })

  it('búsqueda por código interno exacto sin distinguir mayúsculas y barcode con guion', () => {
    const id = createProduct(f.db, { internalCode: 'SKU.X-42', barcodes: [{ barcode: 'ABC-1234' }] })
    expect(search('sku.x-42').map((r) => r.id)).toEqual([id])
    expect(search('ABC-1234').map((r) => r.id)).toEqual([id])
  })

  // BUG P1: bm25 es negativo y el hit exacto tiene rank=0; MIN(rank) / ORDER BY rank invierten la prioridad.
  it('BUG corregido P1: código de barras exacto aparece primero aunque otro nombre tenga mayor relevancia FTS', () => {
    const exact = createProduct(f.db, { name: 'Zeta medicamento', barcodes: [{ barcode: '77512345' }] })
    createProduct(f.db, { name: '77512345 77512345 77512345' })
    expect(search('77512345')[0]?.id).toBe(exact)
  })

  it('filtros usan saldo vendible y fecha Lima; inactivos y costos solo cuando se piden', () => {
    setSetting(f.db, 'expiry_alert_days', [7], null, AT)
    const low = createProduct(f.db, { name: 'Bajo', minStockBase: 5 })
    const expiredOnly = createProduct(f.db, { name: 'Vencido', minStockBase: 1 })
    const zero = createProduct(f.db, { name: 'Vacío' })
    const far = createProduct(f.db, { name: 'Lejano' })
    const inactive = createProduct(f.db, { name: 'Inactivo', minStockBase: 9, active: false })
    move(f.db, low, lot(f.db, low, 'TODAY', TODAY), 2, 30000)
    move(f.db, expiredOnly, lot(f.db, expiredOnly, 'OLD', '2026-11-12'), 100, 10000)
    move(f.db, far, lot(f.db, far, 'FAR', '2026-11-21'), 10, 10000)
    expect(search('', 'stock_bajo').map((r) => r.id).sort()).toEqual([low, expiredOnly].sort())
    expect(search('', 'sin_stock').map((r) => r.id).sort()).toEqual([expiredOnly, zero].sort())
    expect(search('', 'por_vencer').map((r) => r.id)).toEqual([low])
    expect(search('', 'vencidos').map((r) => r.id)).toEqual([expiredOnly])
    expect(search('', 'inactivos').map((r) => r.id)).toEqual([inactive])
    expect(search().map((r) => r.id)).not.toContain(inactive)
    for (const row of search()) expect(row).not.toHaveProperty('avgCostMicro')
    expect(search('', 'todos', true).find((r) => r.id === low)).toMatchObject({ avgCostMicro: 30000, sellableBase: 2, expiredBase: 0 })
    expect(getProduct(f.db, context(true), low)).toMatchObject({ avgCostMicro: 30000, hasMovements: true })
    expect(get(low)).not.toHaveProperty('avgCostMicro')
    expectStockMatchesLedger(f.db)
  })

  it('equivalentes exige mismo DCI/concentración/forma, excluye propio e inactivos y ordena precio base', () => {
    const own = createProduct(f.db)
    const expensive = createProduct(f.db, { name: 'A caro', units: [{ name: 'tableta', factor: 1, priceCents: 200 }] })
    const cheap = createProduct(f.db, { name: 'Z barato', units: [{ name: 'tableta', factor: 1, priceCents: 50 }] })
    createProduct(f.db, { concentration: '1 g' }); createProduct(f.db, { dci: 'Ibuprofeno' }); createProduct(f.db, { dosageForm: 'Jarabe' }); createProduct(f.db, { active: false })
    expect(equivalents(f.db, context(), own).map((r) => r.id)).toEqual([cheap, expensive])
    expect(get(own).equivalents.map((r) => r.id)).toEqual([cheap, expensive])
  })

  it('desactivar/reactivar audita; reindex/rebuild/ensure reparan índice faltante sin duplicar', () => {
    const id = createProduct(f.db)
    setProductActive(f.db, session(), id, false, AT)
    expect(get(id).active).toBe(false)
    setProductActive(f.db, session(), id, true, AT)
    expect(get(id).active).toBe(true)
    expect(f.db.$client.prepare("SELECT action FROM audit_log WHERE action LIKE 'producto.%activar' ORDER BY rowid").all()).toEqual([{ action: 'producto.desactivar' }, { action: 'producto.activar' }])
    f.db.$client.prepare('DELETE FROM products_fts').run()
    expect(search('parac')).toEqual([])
    ensureSearchIndex(f.db)
    reindexProduct(f.db, id); reindexProduct(f.db, id); rebuildSearchIndex(f.db)
    expect(search('parac').map((r) => r.id)).toEqual([id])
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM products_fts').get()).toEqual({ n: 1 })
  })

  // BUG P2: ensureSearchIndex solo compara COUNT(*), no identidad/contenido del índice.
  it('BUG corregido P2: ensureSearchIndex repara contenido desfasado aun con igual número de filas', () => {
    const id = createProduct(f.db)
    f.db.$client.prepare("UPDATE products SET name = 'Ibuprofeno actualizado', dci = 'Ibuprofeno' WHERE id = ?").run(id)
    ensureSearchIndex(f.db)
    expect(search('ibuprofeno').map((r) => r.id)).toEqual([id])
    expect(search('parac')).toEqual([])
  })

  // BUG P3: GLOB 'P[0-9]*' acepta sufijos de texto; el máximo no numérico reinicia la secuencia a 1.
  it('BUG corregido P3: código manual P9ABCDEF no bloquea la generación automática después de P000001', () => {
    createProduct(f.db)
    createProduct(f.db, { internalCode: 'P9ABCDEF' })
    expect(get(createProduct(f.db)).internalCode).toBe('P000002')
  })
})
