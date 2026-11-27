import { afterEach, beforeEach, expect, it } from 'vitest'
import { searchProducts, getProduct } from '../../src/main/domains/products/service'
import { authDb, createProduct, context } from './helpers/catalog-db'
import { heldSaleInputSchema } from '../../src/shared/sales'

let f: Awaited<ReturnType<typeof authDb>>
beforeEach(async () => { f = await authDb() })
afterEach(() => f.close())

it('el codigo de caja conserva su unidad factor 100 en lugar de la tableta predeterminada', () => {
  const id = createProduct(f.db, {
    internalCode: 'PARA-01',
    units: [{ name: 'tableta', factor: 1, priceCents: 100, isDefault: true },
      { name: 'caja', factor: 100, priceCents: 9000 }],
    barcodes: [{ barcode: '7750000000001', unitName: 'caja' }, { barcode: '7750000000002', unitName: null }]
  })
  const caja = getProduct(f.db, context(), id).units.find((u) => u.factor === 100)!
  const search = (q: string) => searchProducts(f.db, context(), { q, limit: 20, filter: 'todos', categoryId: null })
  expect(search('7750000000001')[0]).toMatchObject({ id, matchedUnitId: caja.id, exactCodeMatch: true })
  expect(search('7750000000002')[0]).toMatchObject({ id, matchedUnitId: null, exactCodeMatch: true })
  expect(search('PARA-01')[0]).toMatchObject({ id, matchedUnitId: null, exactCodeMatch: true })
  expect(search('Paracetamol')[0]).toMatchObject({ id, matchedUnitId: null, exactCodeMatch: false })
  f.db.$client.prepare("UPDATE product_barcodes SET deleted_at = '2026-11-13' WHERE barcode = '7750000000001'").run()
  expect(search('7750000000001').every((r) => !r.exactCodeMatch && !r.matchedUnitId)).toBe(true)
})

it.each(['', 'cliente-guardado'])('la venta en espera conserva todos los datos del cliente con id=%s', (id) => {
  const customer = { id, docType: 'SIN_DOC', docNumber: null, name: 'Cliente temporal', address: 'Direccion', phone: '123', email: null }
  const parsed = heldSaleInputSchema.parse({ label: 'Venta', payload: { docType: 'boleta', customerId: id || null, customer, lines: [], globalDiscountCents: 0 } })
  expect(JSON.parse(JSON.stringify(parsed)).payload.customer).toEqual(customer)
})
