import { expect, it, vi } from 'vitest'
vi.mock('../../src/renderer/lib/api', () => ({ call: vi.fn(), subscribe: vi.fn() }))
const { call } = await import(String('../../src/renderer/lib/api'))
const { resolveProductCode } = await import(String('../../src/renderer/components/products/ProductPicker'))
import type { ProductRow } from '../../src/shared/catalog'

it('Enter inmediato consulta el codigo actual y prioriza su coincidencia exacta', async () => {
  const fuzzy = { id: 'anterior', exactCodeMatch: false } as ProductRow
  const exact = { id: 'caja', matchedUnitId: 'unidad-caja', exactCodeMatch: true } as ProductRow
  vi.mocked(call).mockResolvedValueOnce([fuzzy, exact])
  expect(await resolveProductCode('7750000000001')).toBe(exact)
  expect(call).toHaveBeenLastCalledWith('products.search', { q: '7750000000001', limit: 20 })
})
it('un codigo sin coincidencia exacta nunca selecciona un resultado por prefijo', async () => {
  vi.mocked(call).mockResolvedValueOnce([{ id: 'otro', exactCodeMatch: false } as ProductRow])
  expect(await resolveProductCode('7750000000009')).toBeUndefined()
})
