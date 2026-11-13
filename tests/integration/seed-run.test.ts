import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { verifySync } from '@node-rs/argon2'
import { openDatabase, type Db } from '../../src/main/db/client'
import { runMigrations } from '../../src/main/db/migrate'
import { seedDemoData } from '../../src/main/db/seed/seed'
import { wipeDemoData } from '../../src/main/db/seed/wipe'
import { lotIdFor, normalizeLotCode } from '../../src/shared/ids'

let dir: string
let db: Db
const TODAY = '2026-11-13'
const all = <T>(sql: string) => db.$client.prepare(sql).all() as T[]
const count = (table: string) => (db.$client.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'farmasys-seed-run-'))
  db = openDatabase(join(dir, 'test.db'))
  runMigrations(db, join(import.meta.dirname, '../../src/main/db/migrations'), tag => join(dir, `${tag}.bak`))
})
afterEach(() => {
  db.$client.close()
  rmSync(dir, { force: true, recursive: true })
})

it('siembra rápido, aplica FEFO real y costos, conserva configuración y reproduce datos al resembrar', () => {
  const summary = seedDemoData(db, { today: TODAY })
  console.info('Siembra demo:', JSON.stringify(summary))
  expect(summary.elapsedMs).toBeLessThan(5000)
  expect(summary.products).toBeGreaterThanOrEqual(30)
  expect(summary.sales).toBeGreaterThanOrEqual(900)
  expect(summary.lots).toBe(count('lots'))
  expect(db.$client.pragma('foreign_key_check')).toEqual([])
  expect(all<{ n: number }>('SELECT COUNT(*) n FROM sales GROUP BY issue_date').every(r => r.n >= 15 && r.n <= 45)).toBe(true)
  for (const r of all<{ password_hash: string; pin_hash: string | null }>('SELECT c.password_hash, p.pin_hash FROM local_credentials c JOIN profiles p ON p.id = c.profile_id')) {
    expect(verifySync(r.password_hash, 'demo1234')).toBe(true)
    if (r.pin_hash) expect(verifySync(r.pin_hash, '1234')).toBe(true)
  }
  expect(all(`SELECT p.id FROM products p JOIN stock_balances b ON b.product_id = p.id
    GROUP BY p.id HAVING SUM(b.qty_base) < p.min_stock_base`).length).toBeGreaterThanOrEqual(2)
  expect(all('SELECT lot_id FROM stock_balances WHERE qty_base = 0').length).toBeGreaterThan(0)
  for (const l of all<{ id: string; product_id: string; lot_code: string; lot_code_norm: string; expiry_date: string }>('SELECT * FROM lots')) {
    expect(l.id).toBe(lotIdFor(l.product_id, l.lot_code, l.expiry_date))
    expect(l.lot_code_norm).toBe(normalizeLotCode(l.lot_code))
  }
  // Reproduce el libro mayor completo: ningún lote anterior disponible puede saltarse.
  const lots = all<{ id: string; product_id: string; expiry_date: string }>('SELECT * FROM lots')
  const balances = new Map<string, number>()
  const valuations = new Map<string, { qty: number; value: number }>()
  for (const m of all<{ id: string; lot_id: string; product_id: string; type: string; qty_base: number; occurred_at: string; cost: number }>(`SELECT m.*, c.unit_cost_micro_provisional cost FROM inventory_movements m
    JOIN movement_costs c ON c.movement_id = m.id ORDER BY m.occurred_at, m.created_at, m.id`)) {
    const valuation = valuations.get(m.product_id) ?? { qty: 0, value: 0 }
    if (m.type === 'venta') {
      const date = new Date(Date.parse(m.occurred_at) - 5 * 3600000).toISOString().slice(0, 10)
      const lot = lots.find(l => l.id === m.lot_id)!
      expect(lots.some(l => l.product_id === m.product_id && l.expiry_date >= date && l.expiry_date < lot.expiry_date && (balances.get(l.id) ?? 0) > 0)).toBe(false)
      // Varias asignaciones de una misma línea congelan el promedio anterior a la salida.
      expect(Math.abs(m.cost - Math.round(valuation.value / valuation.qty))).toBeLessThanOrEqual(1)
    }
    balances.set(m.lot_id, (balances.get(m.lot_id) ?? 0) + m.qty_base)
    valuation.qty += m.qty_base
    valuation.value += m.qty_base * m.cost
    valuations.set(m.product_id, valuation)
  }
  expect(all(`SELECT c.id FROM cash_counts c JOIN cash_sessions s ON s.id = c.session_id
    WHERE c.expected_cents <> (CASE WHEN c.method = 'efectivo' THEN s.opening_cents ELSE 0 END) +
      COALESCE((SELECT SUM(p.amount_cents) FROM sale_payments p JOIN sales v ON v.id = p.sale_id
        WHERE v.cash_session_id = s.id AND p.method = c.method), 0)`)).toEqual([])
  expect(all(`SELECT si.id FROM sale_items si JOIN sale_item_costs c ON c.sale_item_id = si.id
    WHERE c.cost_micro_provisional <> (SELECT SUM(-m.qty_base * mc.unit_cost_micro_provisional)
      FROM sale_item_lots sil JOIN inventory_movements m ON m.id = sil.movement_id
      JOIN movement_costs mc ON mc.movement_id = m.id WHERE sil.sale_item_id = si.id)`)).toEqual([])
  const digest = () => all('SELECT issue_date, COUNT(*) n, SUM(total_cents) total, SUM(discount_cents) discount FROM sales GROUP BY issue_date ORDER BY issue_date')
  const first = digest()
  const settings = all('SELECT * FROM settings ORDER BY key')
  const branches = all('SELECT * FROM branches')
  const terminals = all('SELECT * FROM terminals')
  const roles = all('SELECT * FROM roles')
  // Un perfil real debe sobrevivir con sus credenciales.
  db.$client.exec(`INSERT INTO profiles (id, username, full_name, role_id, created_at, updated_at)
    SELECT 'real-user', 'real.admin', 'Usuario real', id, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z' FROM roles WHERE key = 'admin'`)
  db.$client.exec(`INSERT INTO local_credentials (profile_id, password_hash, permissions_snapshot, role_key, valid_until, updated_at)
    VALUES ('real-user', 'real-hash', '[]', 'admin', '2030-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`)
  const wipe = wipeDemoData(db)
  expect(wipe.deleted.sales).toBe(summary.sales)
  expect(count('profiles')).toBe(1)
  expect(count('local_credentials')).toBe(1)
  expect(all('SELECT * FROM settings ORDER BY key')).toEqual(settings)
  expect(all('SELECT * FROM branches')).toEqual(branches)
  expect(all('SELECT * FROM terminals')).toEqual(terminals)
  expect(all('SELECT * FROM roles')).toEqual(roles)
  seedDemoData(db, { today: TODAY })
  expect(digest()).toEqual(first)
  expect(db.$client.pragma('foreign_key_check')).toEqual([])
}, 20000)

it('revierte toda la siembra o todo el borrado si una escritura falla', () => {
  db.$client.exec("CREATE TRIGGER fail_seed BEFORE INSERT ON sales BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END")
  expect(() => seedDemoData(db, { today: TODAY })).toThrow('fallo simulado')
  for (const t of ['products', 'profiles', 'branches', 'roles', 'purchases', 'settings', 'local_meta']) expect(count(t), t).toBe(0)
  db.$client.exec('DROP TRIGGER fail_seed')
  const summary = seedDemoData(db, { today: TODAY, randomSeed: 7 })
  db.$client.exec("CREATE TRIGGER fail_wipe BEFORE DELETE ON products BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END")
  expect(() => wipeDemoData(db)).toThrow('fallo simulado')
  expect(count('sales')).toBe(summary.sales)
  expect(count('inventory_movements')).toBe(summary.movements)
  expect(db.$client.prepare("SELECT value FROM local_meta WHERE key = 'allow_demo_wipe'").get()).toBeUndefined()
  expect(() => db.$client.exec('DELETE FROM inventory_movements')).toThrow(/solo inserción/)
  db.$client.exec('DROP TRIGGER fail_wipe')
  wipeDemoData(db)
  expect(wipeDemoData(db).totalDeleted).toBe(0)
  expect(db.$client.pragma('foreign_key_check')).toEqual([])
}, 20000)
