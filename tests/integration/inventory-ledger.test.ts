import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { allocateFefo, averageCostMicro, AverageCost, ensureLot, lotBalance, productLots, rebuildStockBalances } from '../../src/main/domains/inventory/ledger'
import { kardex } from '../../src/main/domains/inventory/service'
import { authDb, AT, TODAY, addBranch, createProduct, expectStockMatchesLedger, inventorySnapshot, lot, move } from './helpers/catalog-db'

describe('ledger independiente: integridad, FEFO y valoración', () => {
  let f: Awaited<ReturnType<typeof authDb>>
  let p: string
  let l: string
  beforeEach(async () => { f = await authDb(); p = createProduct(f.db); l = lot(f.db, p) })
  afterEach(() => f.close())

  it('mantiene SUM(movimientos) por sucursal/lote después de cada paso y reconstruye un caché corrupto', () => {
    addBranch(f.db)
    const second = lot(f.db, p, 'SECOND')
    const steps: [string, number, string][] = [[l, 20, 'branch'], [second, 5, 'branch'], [l, -7, 'branch'], [l, 4, 'other'], [second, -5, 'branch'], [l, 3, 'branch'], [l, -4, 'other']]
    for (const [id, qty, branchId] of steps) {
      move(f.db, p, id, qty, 12345, { branchId })
      expectStockMatchesLedger(f.db)
    }
    const before = f.db.$client.prepare('SELECT branch_id, lot_id, product_id, qty_base FROM stock_balances ORDER BY branch_id, lot_id').all()
    f.db.$client.prepare('UPDATE stock_balances SET qty_base = 999').run()
    rebuildStockBalances(f.db, AT)
    expectStockMatchesLedger(f.db)
    expect(f.db.$client.prepare('SELECT branch_id, lot_id, product_id, qty_base FROM stock_balances ORDER BY branch_id, lot_id').all()).toEqual(before)
  })

  it('una secuencia determinista de 80 entradas/salidas conserva el saldo incluso con rollbacks intercalados', () => {
    let balance = 0
    for (let i = 0; i < 80; i++) {
      const qty = i % 3 === 0 && balance > 0 ? -Math.min(balance, 7) : (i * 17) % 11 + 1
      move(f.db, p, l, qty, i + 100)
      balance += qty
      if (i % 9 === 0) {
        const before = inventorySnapshot(f.db)
        expect(() => move(f.db, p, l, -(balance + 1))).toThrowError(expect.objectContaining({ code: 'REGLA_NEGOCIO' }))
        expect(inventorySnapshot(f.db)).toEqual(before)
      }
      expect(lotBalance(f.db, 'branch', l)).toBe(balance)
      expectStockMatchesLedger(f.db)
    }
  })

  it.each([false, true])('sobresalida revierte absolutamente todo (lote con saldo previo: %s)', (seed) => {
    if (seed) move(f.db, p, l, 3, 25000)
    const before = inventorySnapshot(f.db)
    expect(() => f.db.$client.transaction(() => {
      move(f.db, p, l, 1, 90000)
      move(f.db, p, l, -99)
    })()).toThrowError(expect.objectContaining({ code: 'REGLA_NEGOCIO' }))
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it.each([0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rechaza cantidad de movimiento inválida %s sin escribir', (qty) => {
    const before = inventorySnapshot(f.db)
    expect(() => move(f.db, p, l, qty)).toThrowError(expect.objectContaining({ code: 'VALIDACION' }))
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it.each(['UPDATE inventory_movements SET qty_base = 999', "UPDATE inventory_movements SET deleted_at = '2026-11-13'", 'DELETE FROM inventory_movements'])('SQLite bloquea %s', (statement) => {
    move(f.db, p, l, 3, 10000)
    const before = inventorySnapshot(f.db)
    expect(() => f.db.$client.prepare(statement).run()).toThrow(/solo inserci/)
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it('identidad de lote normalizada, global entre sucursales y distinta por producto o vencimiento', () => {
    const a = ensureLot(f.db, p, ' ab-12 ', '2027-02-28', AT)
    expect(ensureLot(f.db, p, 'AB 12', '2027-02-28', AT)).toBe(a)
    expect(ensureLot(f.db, p, 'AB12', '2027-03-01', AT)).not.toBe(a)
    const other = createProduct(f.db)
    expect(ensureLot(f.db, other, 'AB12', '2027-02-28', AT)).not.toBe(a)
    const before = inventorySnapshot(f.db)
    expect(() => move(f.db, other, a, 1)).toThrowError(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    expect(inventorySnapshot(f.db)).toEqual(before)
  })

  it.each(['2027-02-29', '2026-13-01', 'ayer'])('no crea lote con fecha inválida %s', (date) => {
    expect(() => ensureLot(f.db, p, 'INVALID', date, AT)).toThrowError(expect.objectContaining({ code: 'VALIDACION' }))
  })

  it('FEFO reparte por vencimiento, vende HOY, excluye AYER y aísla sucursales', () => {
    addBranch(f.db)
    const yesterday = lot(f.db, p, 'OLD', '2026-11-12')
    const today = lot(f.db, p, 'TODAY', TODAY)
    const tomorrow = lot(f.db, p, 'NEXT', '2026-11-14')
    move(f.db, p, l, 5)
    move(f.db, p, tomorrow, 3)
    move(f.db, p, yesterday, 100)
    move(f.db, p, today, 2)
    move(f.db, p, today, 50, null, { branchId: 'other' })
    expect(allocateFefo(f.db, 'branch', p, 7, TODAY).map((x) => [x.lotId, x.qtyBase])).toEqual([[today, 2], [tomorrow, 3], [l, 2]])
    expect(() => allocateFefo(f.db, 'branch', p, 11, TODAY)).toThrow(/hay 10 disponible/)
    expect(productLots(f.db, 'branch', p, TODAY).find((x) => x.lotId === yesterday)).toMatchObject({ expired: true, daysToExpiry: -1 })
    expectStockMatchesLedger(f.db)
  })

  it.each([0, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('FEFO rechaza %s', (qty) => {
    expect(() => allocateFefo(f.db, 'branch', p, qty, TODAY)).toThrowError(expect.objectContaining({ code: 'VALIDACION' }))
  })

  it('productLots incluye cero solo al solicitarlo y FEFO ignora saldos negativos', () => {
    const zero = lot(f.db, p, 'ZERO', TODAY)
    move(f.db, p, l, -2, null, { allowNegative: true })
    expect(productLots(f.db, 'branch', p, TODAY).map((x) => x.lotId)).toEqual([l])
    expect(productLots(f.db, 'branch', p, TODAY, true).map((x) => x.lotId)).toContain(zero)
    expect(() => allocateFefo(f.db, 'branch', p, 1, TODAY)).toThrow(/hay 0 disponible/)
    expectStockMatchesLedger(f.db)
  })

  it('promedio manual perpetuo, salidas y entradas sin costo, cero y nueva entrada', () => {
    expect(averageCostMicro(f.db, 'branch', p)).toBeNull()
    move(f.db, p, l, 10, 10000)
    move(f.db, p, l, 20, 25000)
    expect(averageCostMicro(f.db, 'branch', p)).toBe(20000)
    expect(move(f.db, p, l, -5, 999999).unitCostMicro).toBe(20000)
    expect(move(f.db, p, l, 5).unitCostMicro).toBe(20000)
    move(f.db, p, l, -30)
    expect(lotBalance(f.db, 'branch', l)).toBe(0)
    move(f.db, p, l, 2, 70000)
    expect(averageCostMicro(f.db, 'branch', p)).toBe(70000)
  })

  it('solo allowNegative permite saldo negativo y una entrada posterior fija el nuevo promedio', () => {
    move(f.db, p, l, 2, 10000)
    expect(() => move(f.db, p, l, -3)).toThrow()
    move(f.db, p, l, -5, null, { allowNegative: true })
    move(f.db, p, l, 2, 20000, { allowNegative: true })
    expect(lotBalance(f.db, 'branch', l)).toBe(-1)
    move(f.db, p, l, 3, 50000)
    expect(averageCostMicro(f.db, 'branch', p)).toBe(50000)
    expectStockMatchesLedger(f.db)
  })

  it('multiplica valores mayores a MAX_SAFE_INTEGER con BigInt sin perder el residuo', () => {
    const state = new AverageCost()
    state.apply(9_999_999, 999_999_999_999)
    state.apply(3, 999_999_999_998)
    expect(state.value).toBe(9_999_999n * 999_999_999_999n + 3n * 999_999_999_998n)
    expect(state.avg).toBe(999_999_999_999)
    move(f.db, p, l, 9_999_999, 999_999_999_999)
    move(f.db, p, l, 3, 999_999_999_998)
    expect(averageCostMicro(f.db, 'branch', p)).toBe(999_999_999_999)
  })

  it('el costo definitivo de entrada prevalece incluso cuando vale cero; aísla la sucursal', () => {
    const m = move(f.db, p, l, 2, 10000)
    f.db.$client.prepare('UPDATE movement_costs SET unit_cost_micro_final = 30000 WHERE movement_id = ?').run(m.id)
    expect(averageCostMicro(f.db, 'branch', p)).toBe(30000)
    f.db.$client.prepare('UPDATE movement_costs SET unit_cost_micro_final = 0 WHERE movement_id = ?').run(m.id)
    expect(averageCostMicro(f.db, 'branch', p)).toBe(0)
    expect(averageCostMicro(f.db, 'other', p)).toBeNull()
  })

  // BUG L1: ledger.ts AverageCost.apply (salida): reemplaza valor acumulado por qty * promedio redondeado.
  it('BUG corregido L1: valor inicial + entradas - costo de salida conserva el valor del inventario', () => {
    move(f.db, p, l, 10000, 10000)
    move(f.db, p, l, 20000, 10001) // valor exacto 300020000 micro; promedio redondeado 10001.
    move(f.db, p, l, -10000)
    expectStockMatchesLedger(f.db)
    // Oráculo: suma exacta entradas menos costo registrado de salida, sin usar AverageCost.
    const expected = f.db.$client.prepare(`SELECT SUM(m.qty_base * c.unit_cost_micro_provisional) / 10000 AS cents
      FROM inventory_movements m JOIN movement_costs c ON c.movement_id = m.id WHERE m.product_id = ?`).get(p)
    expect(expected).toEqual({ cents: 20001 })
    const page = kardex(f.db, 'branch', { productId: p, lotId: null, from: null, to: null }, true)
    expect(page.rows.at(-1)?.valueCents).toBe(20001) // hoy devuelve 20002.
  })
})
