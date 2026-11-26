import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { productInputSchema } from '../../src/shared/catalog'
import { canonicalUnitName, unitKey } from '../../src/shared/units'
import { AppError } from '../../src/shared/errors'
import { saveProduct } from '../../src/main/domains/products/service'
import { AT, authDb, editData, session, TODAY } from './helpers/catalog-db'

describe('edición de unidades heredadas con SQLite real', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { f = await authDb() })
  afterEach(() => { f.close() })

  // Inserción directa: saveProduct y los esquemas actuales no deben normalizar el escenario heredado al prepararlo.
  function insertarProducto(nombre = 'Blister'): void {
    const sql = f.db.$client
    sql.prepare(`INSERT INTO products (id, created_at, updated_at, internal_code, name, base_unit_name)
      VALUES ('producto', ?, ?, 'LEGADO-01', 'Producto heredado', 'tableta')`).run(AT, AT)
    sql.prepare(`INSERT INTO product_units
      (id, created_at, updated_at, product_id, name, factor, price_cents, is_base, is_default, active, sort_order)
      VALUES ('base', ?, ?, 'producto', 'tableta', 1, 100, 1, 0, 1, 0)`).run(AT, AT)
    sql.prepare(`INSERT INTO product_units
      (id, created_at, updated_at, product_id, name, factor, price_cents, is_base, is_default, active, sort_order)
      VALUES ('activa', ?, ?, 'producto', ?, 10, 900, 0, 1, 1, 1)`).run(AT, AT, nombre)
    sql.prepare(`INSERT INTO product_barcodes (id, created_at, updated_at, product_id, unit_id, barcode)
      VALUES ('codigo', ?, ?, 'producto', 'activa', '7750000000001')`).run(AT, AT)
    sql.prepare(`INSERT INTO sales (id, branch_id, created_at, updated_at, terminal_id, doc_type, series, number, issued_at, issue_date, igv_rate_bp, user_id)
      VALUES ('venta', 'branch', ?, ?, 'terminal', 'nota_venta', 'NV01', 1, ?, ?, 1800, 'owner')`).run(AT, AT, AT, TODAY)
    sql.prepare(`INSERT INTO sale_items (id, created_at, updated_at, sale_id, line_no, product_id, unit_id, product_name, unit_name,
      unit_factor, qty_units, qty_base, tax_affectation, sunat_affectation_code, igv_rate_bp, sale_condition)
      VALUES ('detalle', ?, ?, 'venta', 1, 'producto', 'activa', 'Producto heredado', ?, 10, 1, 10, 'gravado', '10', 1800, 'libre')`).run(AT, AT, nombre)
  }

  function insertarColision(borrada: boolean): void {
    f.db.$client.prepare(`INSERT INTO product_units
      (id, created_at, updated_at, deleted_at, product_id, name, factor, price_cents, active, sort_order)
      VALUES ('colision', ?, ?, ?, 'producto', 'blíster', 20, 1700, 0, 2)`).run(AT, AT, borrada ? AT : null)
  }

  const guardar = (data: ReturnType<typeof editData>) => saveProduct(f.db, session(), 'producto', data, { canEditPrices: true, at: AT })
  const unidades = () => f.db.$client.prepare('SELECT id, name, factor, active, deleted_at FROM product_units ORDER BY id').all()
  const ventas = () => f.db.$client.prepare('SELECT * FROM sale_items ORDER BY id').all()
  const codigos = () => f.db.$client.prepare('SELECT id, unit_id, barcode, deleted_at FROM product_barcodes ORDER BY id').all()

  it.each([
    { estado: 'desactivada', borrada: false, conId: true },
    { estado: 'borrada', borrada: true, conId: true },
    { estado: 'desactivada', borrada: false, conId: false },
    { estado: 'borrada', borrada: true, conId: false }
  ])('con colisión $estado y envío con id=$conId conserva nombre, id y referencias de la activa', ({ borrada, conId }) => {
    insertarProducto()
    insertarColision(borrada)
    const antes = { unidades: unidades(), ventas: ventas(), codigos: codigos() }
    const data = editData(f.db, 'producto')
    data.name = 'Producto heredado editado'
    data.units = data.units.filter((u) => u.active)
    if (!conId) data.units = data.units.map(({ id: _id, ...u }) => u)
    expect(data.units.find((u) => u.factor === 10)?.name).toBe('blíster')
    expect(data.barcodes).toEqual([{ barcode: '7750000000001', unitName: 'blíster' }])

    expect(guardar(data)).toBe('producto')
    expect(f.db.$client.prepare("SELECT name FROM products WHERE id = 'producto'").get()).toEqual({ name: 'Producto heredado editado' })
    expect(unidades()).toEqual(antes.unidades)
    expect(ventas()).toEqual(antes.ventas)
    expect(codigos()).toEqual(antes.codigos)
    expect(f.db.$client.pragma('foreign_key_check')).toEqual([])
  })

  it('sin colisión guarda BLISTER como blíster con el mismo id y conserva ventas y códigos', () => {
    insertarProducto('BLISTER')
    const antes = { ventas: ventas(), codigos: codigos() }
    expect(canonicalUnitName('BLISTER')).toBe('blíster')
    expect(unitKey('Blister')).toBe(unitKey('blíster'))
    const data = editData(f.db, 'producto')
    expect(data.units.find((u) => u.id === 'activa')?.name).toBe('blíster')
    guardar(data)
    expect(f.db.$client.prepare("SELECT id, name, active FROM product_units WHERE id = 'activa'").get())
      .toEqual({ id: 'activa', name: 'blíster', active: 1 })
    expect(f.db.$client.prepare("SELECT COUNT(*) AS total FROM product_units WHERE product_id = 'producto'").get()).toEqual({ total: 2 })
    expect(ventas()).toEqual(antes.ventas)
    expect(codigos()).toEqual(antes.codigos)
  })

  it('una unidad nueva que normaliza al nombre exacto de una borrada devuelve CONFLICTO comprensible y revierte los cambios', () => {
    insertarProducto('caja')
    insertarColision(true)
    const tablas = ['products', 'product_units', 'product_barcodes', 'price_history', 'audit_log', 'products_fts']
    const snapshot = () => tablas.map((table) => f.db.$client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    const antes = snapshot()
    const data = editData(f.db, 'producto')
    data.name = 'Cambio que debe revertirse'
    data.units.push({ name: 'BLISTER', factor: 20, priceCents: 1700, active: true, isDefault: false })
    const parsed = productInputSchema.parse(data)
    expect(parsed.units.at(-1)?.name).toBe('blíster')
    let error: unknown
    try { guardar(parsed) } catch (caught) { error = caught }
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({
      code: 'CONFLICTO',
      message: expect.stringMatching(/unidad.*blíster.*eliminada/i),
      fields: { 'units.2.name': 'Nombre repetido' }
    })
    expect((error as AppError).message).not.toMatch(/SQLITE|UNIQUE constraint/i)
    expect(snapshot()).toEqual(antes)
  })

  it('el esquema permite la homónima desactivada y rechaza dos unidades activas equivalentes', () => {
    insertarProducto()
    insertarColision(false)
    const data = editData(f.db, 'producto')
    expect(data.units.map((u) => [u.name, u.active])).toEqual([['tableta', true], ['blíster', true], ['blíster', false]])
    const duplicadas = { ...data, units: data.units.map((u) => ({ ...u, active: true })) }
    const result = productInputSchema.safeParse(duplicadas)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ['units', 2, 'name'], message: 'Unidad repetida' }))
  })

  // Bug en src/main/domains/products/service.ts:515: la homónima desactivada sobrescribe la clave usada por saveBarcodes.
  it('al enviar también la unidad desactivada conserva el código de barras en la unidad activa', () => {
    insertarProducto()
    insertarColision(false)
    const antes = { ventas: ventas(), codigos: codigos() }
    guardar(editData(f.db, 'producto'))
    expect(ventas()).toEqual(antes.ventas)
    expect(codigos()).toEqual(antes.codigos)
  })
})
