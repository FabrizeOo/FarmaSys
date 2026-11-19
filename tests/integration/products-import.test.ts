import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyImport, discardImport, storePreview } from '../../src/main/domains/products/import'
import { averageCostMicro } from '../../src/main/domains/inventory/ledger'
import type { ProductImportRow } from '../../src/shared/catalog'
import type { Permission } from '../../src/shared/permissions'
import { authDb, createProduct, expectStockMatchesLedger, inventorySnapshot, NOW, productData, session } from './helpers/catalog-db'

describe('importación independiente: savepoints, permisos y tokens', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { f = await authDb() })
  afterEach(() => f.close())
  const row = (rowNumber: number, code: string | null = null, stock = false): ProductImportRow => ({
    rowNumber, product: productData({ internalCode: code ?? '', name: `Producto fila ${rowNumber}` }),
    initialStock: stock ? { lotCode: `LOT-${rowNumber}`, expiryDate: '2027-02-01', qtyBase: 7, unitCostMicro: 12345 } : null
  })
  const preview = (rows: ProductImportRow[], user = session(), now = NOW) => storePreview(user, 'catalogo.xlsx', rows, [], now)
  const catalogSnapshot = () => Object.fromEntries(['products', 'product_units', 'product_barcodes', 'price_history', 'products_fts']
    .map((t) => [t, f.db.$client.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]))

  it('crea válidas antes/después de conflicto, informa fila fallida, carga stock y jamás edita existente', () => {
    const existing = createProduct(f.db, { internalCode: 'EXISTENTE', name: 'Nombre original' })
    const stored = f.db.$client.prepare('SELECT * FROM products WHERE id = ?').get(existing)
    const p = preview([row(2, 'NUEVO-A', true), row(3, 'existente'), row(4, 'NUEVO-B')])
    expect(p).toMatchObject({ validRows: 3, withInitialStock: 1, fileName: 'catalogo.xlsx', sample: expect.any(Array) })
    const result = applyImport(f.db, session(), p.token, NOW + 1)
    expect(result).toMatchObject({ created: 2, stockLoaded: 1, errors: [{ rowNumber: 3, column: null, message: expect.stringMatching(/no se modifican productos existentes/) }] })
    expect(f.db.$client.prepare('SELECT * FROM products WHERE id = ?').get(existing)).toEqual(stored)
    const loaded = f.db.$client.prepare("SELECT id FROM products WHERE internal_code = 'NUEVO-A'").get() as { id: string }
    expect(averageCostMicro(f.db, 'branch', loaded.id)).toBe(12345)
    expect(f.db.$client.prepare('SELECT qty_base FROM stock_balances WHERE product_id = ?').all(loaded.id)).toEqual([{ qty_base: 7 }])
    expect(f.db.$client.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'producto.importar'").get()).toEqual({ n: 1 })
    expectStockMatchesLedger(f.db)
    const before = { inventory: inventorySnapshot(f.db), catalog: catalogSnapshot() }
    expect(() => applyImport(f.db, session(), p.token, NOW + 2)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    expect({ inventory: inventorySnapshot(f.db), catalog: catalogSnapshot() }).toEqual(before)
  })

  it('conflicto de barcode al final de saveProduct revierte producto/unidades/precios/índice de esa fila y continúa', () => {
    createProduct(f.db, { barcodes: [{ barcode: '7751234567' }] })
    const bad = row(2, 'BAD')
    bad.product.barcodes = [{ barcode: '7751234567', unitName: null }]
    bad.product.laboratoryName = 'Laboratorio que debe revertirse'
    const result = applyImport(f.db, session(), preview([bad, row(3, 'GOOD')]).token, NOW)
    expect(result).toMatchObject({ created: 1, stockLoaded: 0, errors: [{ rowNumber: 2, message: expect.stringMatching(/ya pertenece/) }] })
    expect(f.db.$client.prepare("SELECT id FROM products WHERE internal_code = 'BAD'").get()).toBeUndefined()
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM products').get()).toEqual({ n: 2 })
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM product_units').get()).toEqual({ n: 2 })
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM price_history').get()).toEqual({ n: 2 })
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM products_fts').get()).toEqual({ n: 2 })
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM laboratories').get()).toEqual({ n: 0 })
  })

  it.each(['inventario.ajustar', 'costos.ver', 'precios.editar'] as const)('si falta %s revierte toda la fila fallida, pero importa otra compatible', (missing) => {
    const owner = session()
    const permissions = new Set<Permission>(owner.permissions); permissions.delete(missing)
    const restricted = session('owner', { permissions })
    const good = row(3, 'GOOD')
    good.product.units[0]!.priceCents = 0
    const result = applyImport(f.db, restricted, preview([row(2, 'BAD', true), good], restricted).token, NOW)
    expect(result).toMatchObject({ created: 1, stockLoaded: 0, errors: [{ rowNumber: 2, message: expect.any(String) }] })
    expect(f.db.$client.prepare('SELECT internal_code FROM products').all()).toEqual([{ internal_code: 'GOOD' }])
    for (const table of ['lots', 'inventory_movements', 'movement_costs', 'stock_balances']) expect(f.db.$client.prepare(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({ n: 0 })
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM product_units').get()).toEqual({ n: 1 })
    expect(f.db.$client.prepare('SELECT COUNT(*) n FROM price_history').get()).toEqual({ n: 1 })
  })

  it('token ajeno da NO_ENCONTRADO sin consumirlo para su dueño', () => {
    const p = preview([row(2)])
    const before = inventorySnapshot(f.db)
    expect(() => applyImport(f.db, session('cashier'), p.token, NOW)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    expect(inventorySnapshot(f.db)).toEqual(before)
    expect(applyImport(f.db, session(), p.token, NOW).created).toBe(1)
  })

  it.each([15 * 60000 - 1, 15 * 60000 + 1])('token a edad %s ms respeta el TTL', (age) => {
    const p = preview([row(2)])
    if (age < 15 * 60000) expect(applyImport(f.db, session(), p.token, NOW + age).created).toBe(1)
    else {
      expect(() => applyImport(f.db, session(), p.token, NOW + age)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
      expect(f.db.$client.prepare('SELECT COUNT(*) n FROM products').get()).toEqual({ n: 0 })
    }
  })

  it('descartar es del propietario e idempotente; preview posterior invalida solo el token previo del mismo usuario', () => {
    const first = preview([row(2)])
    discardImport(session('cashier'), first.token)
    expect(applyImport(f.db, session(), first.token, NOW).created).toBe(1)
    const second = preview([row(3)])
    discardImport(session(), second.token); discardImport(session(), second.token)
    expect(() => applyImport(f.db, session(), second.token, NOW)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    const old = preview([row(4)])
    const other = preview([], session('cashier'))
    const latest = preview([row(5)])
    expect(() => applyImport(f.db, session(), old.token, NOW)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    expect(applyImport(f.db, session(), latest.token, NOW).created).toBe(1)
    expect(applyImport(f.db, session('cashier'), other.token, NOW)).toEqual({ created: 0, stockLoaded: 0, errors: [] })
  })

  it('duplicados dentro del archivo usan savepoint por fila; la segunda falla y la tercera continúa', () => {
    const result = applyImport(f.db, session(), preview([row(2, 'REPETIDO'), row(3, 'repetido'), row(4, 'TERCERO')]).token, NOW)
    expect(result).toMatchObject({ created: 2, stockLoaded: 0, errors: [{ rowNumber: 3 }] })
    expect(f.db.$client.prepare('SELECT internal_code FROM products ORDER BY internal_code').all()).toEqual([{ internal_code: 'REPETIDO' }, { internal_code: 'TERCERO' }])
  })
})
