import { describe, expect, it } from 'vitest'
import { dashboardQuerySchema } from '../../src/shared/dashboard'

describe('dashboardQuerySchema', () => {
  it.each([
    ['inicio posterior al fin', '2026-11-14', '2026-11-13'],
    ['inicio inexistente', '2026-02-30', '2026-03-01'],
    ['fin inexistente', '2026-02-01', '2026-02-30'],
    ['29 de febrero no bisiesto', '2026-02-29', '2026-03-01'],
    ['mes inexistente', '2026-13-01', '2026-13-02'],
    ['día cero', '2026-01-00', '2026-01-01'],
    ['timestamp en vez de fecha', '2026-01-01T00:00:00Z', '2026-01-02'],
    ['367 días inclusivos', '2026-01-01', '2027-01-02']
  ])('rechaza %s', (_, from, to) => {
    expect(dashboardQuerySchema.safeParse({ from, to, branchId: null }).success).toBe(false)
  })

  it.each([
    ['un solo día', '2026-11-13', '2026-11-13'],
    ['366 días inclusivos', '2026-01-01', '2027-01-01'],
    ['año bisiesto completo', '2024-01-01', '2024-12-31'],
    ['29 de febrero válido', '2024-02-29', '2024-02-29']
  ])('acepta %s', (_, from, to) => {
    expect(dashboardQuerySchema.parse({ from, to, branchId: null })).toEqual({ from, to, branchId: null })
  })
})
