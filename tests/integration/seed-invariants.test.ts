/**
 * Invariantes de negocio que la semilla (escrita por Codex) debe respetar.
 * Escrito por un autor distinto al de la semilla, a propósito.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type Db } from '../../src/main/db/client'
import { runMigrations } from '../../src/main/db/migrate'
import { seedDemoData } from '../../src/main/db/seed/seed'
import { wipeDemoData } from '../../src/main/db/seed/wipe'
import { boletaRequiresCustomerId, isValidRuc } from '../../src/shared/validators'

const TODAY = '2026-11-13'
const MIGRATIONS = join(import.meta.dirname, '../../src/main/db/migrations')

let dir: string
let db: Db
const all = <T>(sql: string, ...params: unknown[]) => db.$client.prepare(sql).all(...params) as T[]
const one = <T>(sql: string, ...params: unknown[]) => db.$client.prepare(sql).get(...params) as T

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'farmasys-seed-'))
  db = openDatabase(join(dir, 'test.db'))
  runMigrations(db, MIGRATIONS, (tag) => join(dir, `${tag}.bak`))
  seedDemoData(db, { today: TODAY, randomSeed: 2026 })
})

afterAll(() => {
  db.$client.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('volumen mínimo pedido en CLAUDE.md §8', () => {
  it('tiene 30 productos, 3 proveedores, 4 usuarios demo y ~60 días de ventas', () => {
    expect(one<{ n: number }>('SELECT COUNT(*) n FROM products').n).toBeGreaterThanOrEqual(30)
    expect(one<{ n: number }>('SELECT COUNT(*) n FROM suppliers').n).toBe(3)
    expect(one<{ n: number }>("SELECT COUNT(*) n FROM profiles WHERE username LIKE 'demo.%'").n).toBe(4)
    const days = one<{ n: number }>('SELECT COUNT(DISTINCT issue_date) n FROM sales').n
    expect(days).toBeGreaterThanOrEqual(55)
  })

  it('incluye lotes vencidos y lotes por vencer en 30 días', () => {
    const withStock = `SELECT l.expiry_date FROM lots l JOIN stock_balances b ON b.lot_id = l.id WHERE b.qty_base > 0`
    const expired = all<{ expiry_date: string }>(withStock).filter((r) => r.expiry_date < TODAY)
    const soon = all<{ expiry_date: string }>(withStock).filter((r) => r.expiry_date >= TODAY && r.expiry_date <= '2026-12-13')
    expect(expired.length).toBeGreaterThan(0)
    expect(soon.length).toBeGreaterThan(0)
  })
})

describe('inventario', () => {
  it('ningún lote tiene saldo negativo en ningún momento de la historia', () => {
    const rows = all<{ lot_id: string; branch_id: string; qty_base: number }>(
      'SELECT lot_id, branch_id, qty_base FROM inventory_movements ORDER BY occurred_at, created_at, id'
    )
    const running = new Map<string, number>()
    for (const r of rows) {
      const key = `${r.branch_id}|${r.lot_id}`
      const next = (running.get(key) ?? 0) + r.qty_base
      expect(next, `lote ${r.lot_id}`).toBeGreaterThanOrEqual(0)
      running.set(key, next)
    }
  })

  it('stock_balances coincide exactamente con la suma de movimientos', () => {
    const diff = all(
      `SELECT b.lot_id FROM stock_balances b
       LEFT JOIN (SELECT branch_id, lot_id, SUM(qty_base) s FROM inventory_movements GROUP BY branch_id, lot_id) m
         ON m.branch_id = b.branch_id AND m.lot_id = b.lot_id
       WHERE b.qty_base <> COALESCE(m.s, 0)`
    )
    expect(diff).toEqual([])
    const missing = one<{ n: number }>(
      `SELECT COUNT(*) n FROM (SELECT branch_id, lot_id FROM inventory_movements GROUP BY branch_id, lot_id) m
       WHERE NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.branch_id = m.branch_id AND b.lot_id = m.lot_id)`
    ).n
    expect(missing).toBe(0)
  })

  it('FEFO: nunca se vendió de un lote vencido a la fecha de la venta', () => {
    const bad = all(
      `SELECT s.id FROM sale_item_lots sil
       JOIN sale_items si ON si.id = sil.sale_item_id JOIN sales s ON s.id = si.sale_id
       JOIN lots l ON l.id = sil.lot_id WHERE l.expiry_date < s.issue_date`
    )
    expect(bad).toEqual([])
  })

  it('cada línea descuenta de lotes exactamente su cantidad, con un movimiento de venta por asignación', () => {
    const bad = all(
      `SELECT si.id FROM sale_items si
       LEFT JOIN (SELECT sale_item_id, SUM(qty_base) q FROM sale_item_lots GROUP BY sale_item_id) a ON a.sale_item_id = si.id
       WHERE si.qty_base <> COALESCE(a.q, 0) OR si.qty_base <> si.qty_units * si.unit_factor`
    )
    expect(bad).toEqual([])
    const movMismatch = all(
      `SELECT sil.id FROM sale_item_lots sil JOIN inventory_movements m ON m.id = sil.movement_id
       WHERE m.type <> 'venta' OR m.qty_base <> -sil.qty_base OR m.lot_id <> sil.lot_id`
    )
    expect(movMismatch).toEqual([])
  })

  it('las anulaciones devuelven el stock al mismo lote y en la misma cantidad', () => {
    const voids = all<{ sale_id: string }>('SELECT sale_id FROM sale_voids')
    expect(voids.length).toBeGreaterThan(0)
    for (const { sale_id } of voids) {
      const sold = all<{ lot_id: string; q: number }>(
        `SELECT sil.lot_id, SUM(sil.qty_base) q FROM sale_item_lots sil JOIN sale_items si ON si.id = sil.sale_item_id
         WHERE si.sale_id = ? GROUP BY sil.lot_id ORDER BY sil.lot_id`,
        sale_id
      )
      const returned = all<{ lot_id: string; q: number }>(
        `SELECT lot_id, SUM(qty_base) q FROM inventory_movements WHERE type = 'anulacion_venta' AND ref_id = ?
         GROUP BY lot_id ORDER BY lot_id`,
        sale_id
      )
      expect(returned).toEqual(sold)
    }
  })

  it('los triggers impiden editar o borrar el kardex', () => {
    expect(() => db.$client.prepare('UPDATE inventory_movements SET qty_base = qty_base + 1').run()).toThrow(
      /solo inserción/
    )
    expect(() => db.$client.prepare('DELETE FROM inventory_movements').run()).toThrow(/solo inserción/)
  })
})

describe('dinero', () => {
  it('cada línea cumple base + IGV = total y la venta suma sus líneas', () => {
    expect(all('SELECT id FROM sale_items WHERE base_cents + igv_cents <> total_cents')).toEqual([])
    const bad = all(
      `SELECT s.id FROM sales s JOIN (SELECT sale_id, SUM(total_cents) t, SUM(igv_cents) i FROM sale_items GROUP BY sale_id) x
         ON x.sale_id = s.id
       WHERE s.total_cents <> x.t OR s.igv_cents <> x.i
          OR s.op_gravadas_cents + s.op_exoneradas_cents + s.op_inafectas_cents + s.igv_cents <> s.total_cents`
    )
    expect(bad).toEqual([])
  })

  it('los pagos suman el total y el vuelto sale solo del efectivo recibido', () => {
    const bad = all(
      `SELECT s.id FROM sales s JOIN (SELECT sale_id, SUM(amount_cents) p FROM sale_payments GROUP BY sale_id) x
         ON x.sale_id = s.id WHERE x.p <> s.total_cents`
    )
    expect(bad).toEqual([])
    const change = all(
      `SELECT s.id FROM sales s
       LEFT JOIN (SELECT sale_id, SUM(COALESCE(received_cents, amount_cents) - amount_cents) c FROM sale_payments
                  WHERE method = 'efectivo' GROUP BY sale_id) e ON e.sale_id = s.id
       WHERE s.change_cents <> COALESCE(e.c, 0) OR s.change_cents < 0`
    )
    expect(change).toEqual([])
  })

  it('las líneas gravadas usan la tasa de la venta y las no gravadas no llevan IGV', () => {
    expect(all("SELECT id FROM sale_items WHERE tax_affectation <> 'gravado' AND igv_cents <> 0")).toEqual([])
    const codes = all<{ tax_affectation: string; sunat_affectation_code: string }>(
      'SELECT DISTINCT tax_affectation, sunat_affectation_code FROM sale_items'
    )
    const expected: Record<string, string> = { gravado: '10', exonerado: '20', inafecto: '30' }
    for (const c of codes) expect(c.sunat_affectation_code).toBe(expected[c.tax_affectation])
  })

  it('el arqueo de las cajas cerradas cumple diferencia = contado - esperado', () => {
    expect(all('SELECT id FROM cash_counts WHERE difference_cents <> counted_cents - expected_cents')).toEqual([])
    const open = one<{ n: number }>("SELECT COUNT(*) n FROM cash_sessions WHERE status = 'abierta'").n
    expect(open).toBeGreaterThanOrEqual(1)
  })
})

describe('comprobantes', () => {
  it('correlativos consecutivos por serie, sin huecos, y next_number = último + 1', () => {
    const series = all<{ doc_type: string; series: string; n: number; mx: number; mn: number }>(
      'SELECT doc_type, series, COUNT(*) n, MAX(number) mx, MIN(number) mn FROM sales GROUP BY doc_type, series'
    )
    for (const s of series) {
      expect(s.mn).toBe(1)
      expect(s.mx).toBe(s.n)
      const next = one<{ next_number: number } | undefined>(
        'SELECT next_number FROM document_series WHERE series = ?',
        s.series
      )
      expect(next?.next_number).toBe(s.mx + 1)
    }
  })

  it('boletas que superan S/700 identifican al cliente y facturas llevan RUC válido', () => {
    const boletas = all<{ total_cents: number; customer_doc_number: string | null }>(
      "SELECT total_cents, customer_doc_number FROM sales WHERE doc_type = 'boleta'"
    )
    for (const b of boletas) {
      if (boletaRequiresCustomerId(b.total_cents)) expect(b.customer_doc_number).toBeTruthy()
    }
    const facturas = all<{ customer_doc_number: string }>("SELECT customer_doc_number FROM sales WHERE doc_type = 'factura'")
    expect(facturas.length).toBeGreaterThan(0)
    for (const f of facturas) expect(isValidRuc(f.customer_doc_number)).toBe(true)
    for (const s of all<{ ruc: string }>('SELECT ruc FROM suppliers')) expect(isValidRuc(s.ruc)).toBe(true)
  })

  it('productos con receta tienen receta y los controlados tienen registro y aprobación del QF', () => {
    const rxWithout = all(
      `SELECT si.id FROM sale_items si WHERE si.sale_condition IN ('receta','controlado')
       AND NOT EXISTS (SELECT 1 FROM prescriptions p WHERE p.sale_id = si.sale_id)`
    )
    expect(rxWithout).toEqual([])
    const ctrlWithout = all(
      `SELECT si.id FROM sale_items si WHERE si.sale_condition = 'controlado'
       AND NOT EXISTS (SELECT 1 FROM controlled_records c JOIN approvals a ON a.id = c.approval_id
                       JOIN profiles p ON p.id = a.approver_id JOIN roles r ON r.id = p.role_id
                       WHERE c.sale_item_id = si.id AND r.key = 'quimico')`
    )
    expect(ctrlWithout).toEqual([])
  })
})

describe('borrado de datos de prueba', () => {
  it('rechaza sembrar dos veces', () => {
    expect(() => seedDemoData(db, { today: TODAY })).toThrow()
  })

  it('deja la base lista para producción: sin datos de negocio, con roles, sucursal y series en 1', () => {
    wipeDemoData(db)
    for (const t of ['sales', 'sale_items', 'inventory_movements', 'lots', 'products', 'suppliers', 'customers', 'cash_sessions', 'audit_log', 'stock_balances', 'outbox']) {
      expect(one<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`).n, t).toBe(0)
    }
    expect(one<{ n: number }>("SELECT COUNT(*) n FROM profiles WHERE username LIKE 'demo.%'").n).toBe(0)
    expect(one<{ n: number }>('SELECT COUNT(*) n FROM roles').n).toBe(4)
    expect(one<{ n: number }>('SELECT COUNT(*) n FROM branches').n).toBeGreaterThan(0)
    expect(all('SELECT id FROM document_series WHERE next_number <> 1')).toEqual([])
    expect(one<{ n: number }>("SELECT COUNT(*) n FROM local_meta WHERE key IN ('demo_data','allow_demo_wipe')").n).toBe(0)
  })

  it('después del borrado el kardex vuelve a estar protegido y se puede sembrar de nuevo', () => {
    seedDemoData(db, { today: TODAY, randomSeed: 7 })
    expect(() => db.$client.prepare('DELETE FROM inventory_movements').run()).toThrow(/solo inserción/)
  })
})

describe('protección append-only (todas las columnas)', () => {
  let d2: Db
  let dir2: string
  beforeAll(() => {
    dir2 = mkdtempSync(join(tmpdir(), 'farmasys-ao-'))
    d2 = openDatabase(join(dir2, 't.db'))
    runMigrations(d2, MIGRATIONS, (tag) => join(dir2, `${tag}.bak`))
    seedDemoData(d2, { today: TODAY })
  })
  afterAll(() => {
    d2.$client.close()
    rmSync(dir2, { recursive: true, force: true })
  })

  it.each([
    ['inventory_movements', "branch_id = 'otra'"],
    ['inventory_movements', "reason = 'x'"],
    ['sale_items', 'qty_units = qty_units + 1'],
    ['sales', "customer_name = 'otro'"],
    ['sales', "cash_session_id = NULL"],
    ['sale_payments', 'amount_cents = amount_cents + 1'],
    ['sale_item_lots', 'qty_base = qty_base + 1'],
    ['audit_log', "action = 'x'"]
  ])('rechaza cambiar %s SET %s aunque también cambie synced_at', (table, set) => {
    expect(() =>
      d2.$client.prepare(`UPDATE ${table} SET ${set}, synced_at = '2030-01-01' WHERE rowid = (SELECT MIN(rowid) FROM ${table})`).run()
    ).toThrow()
  })

  it('permite marcar como sincronizado sin tocar nada más', () => {
    const r = d2.$client
      .prepare("UPDATE inventory_movements SET synced_at = '2030-01-01', updated_at = '2030-01-01' WHERE rowid = (SELECT MIN(rowid) FROM inventory_movements)")
      .run()
    expect(r.changes).toBe(1)
  })

  it('las aprobaciones offline recientes quedan en la cola de revisión', () => {
    const pending = d2.$client.prepare("SELECT COUNT(*) n FROM approvals WHERE status = 'offline_sin_verificar'").get() as { n: number }
    const wrong = d2.$client.prepare("SELECT COUNT(*) n FROM approvals WHERE method = 'pin_offline' AND status = 'verificada'").get() as { n: number }
    expect(pending.n).toBeGreaterThan(0)
    expect(wrong.n).toBe(0)
  })

  it('sembrar no altera los permisos de roles ya existentes', () => {
    const d3dir = mkdtempSync(join(tmpdir(), 'farmasys-roles-'))
    const d3 = openDatabase(join(d3dir, 't.db'))
    try {
      runMigrations(d3, MIGRATIONS, (tag) => join(d3dir, `${tag}.bak`))
      const now = new Date().toISOString()
      d3.$client.prepare("INSERT INTO roles (id, key, name, is_system, max_discount_bp, created_at, updated_at) VALUES ('r1','cajero','Cajero',1,0,?,?)").run(now, now)
      d3.$client.prepare("INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES ('p1','r1','ventas.registrar',?,?)").run(now, now)
      seedDemoData(d3, { today: TODAY })
      wipeDemoData(d3)
      const role = d3.$client.prepare("SELECT max_discount_bp FROM roles WHERE key = 'cajero'").get() as { max_discount_bp: number }
      const perms = d3.$client.prepare("SELECT permission FROM role_permissions WHERE role_id = 'r1'").all()
      expect(role.max_discount_bp).toBe(0)
      expect(perms).toEqual([{ permission: 'ventas.registrar' }])
    } finally {
      d3.$client.close()
      rmSync(d3dir, { recursive: true, force: true })
    }
  })
})

describe('reemplazos y cabeceras de devoluciones', () => {
  it('INSERT OR REPLACE no puede reescribir un movimiento de kardex', () => {
    const d = openDatabase(':memory:')
    runMigrations(d, MIGRATIONS, () => ':memory:')
    seedDemoData(d, { today: TODAY })
    const row = d.$client.prepare('SELECT * FROM inventory_movements LIMIT 1').get() as Record<string, unknown>
    const cols = Object.keys(row)
    const replaced: Record<string, unknown> = { ...row, qty_base: 999999 }
    expect(() =>
      d.$client
        .prepare(`INSERT OR REPLACE INTO inventory_movements (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
        .run(...cols.map((c) => replaced[c]))
    ).toThrow(/solo inserción/)
    expect(() => d.$client.prepare("UPDATE sale_returns SET refund_cents = 1 WHERE 1 = 0").run()).not.toThrow()
    const triggers = d.$client.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'sale_returns_%'").all()
    expect(triggers).toHaveLength(2)
    d.$client.close()
  })
})

describe('ronda 3 de revisión: cuentas reales, permisos y compras', () => {
  const fresh = () => {
    const d = openDatabase(':memory:')
    runMigrations(d, MIGRATIONS, () => ':memory:')
    return d
  }
  const now = new Date().toISOString()

  it('el borrado no elimina una cuenta real cuyo usuario empieza con "demo."', () => {
    const d = fresh()
    d.$client.prepare("INSERT INTO roles (id, key, name, is_system, created_at, updated_at) VALUES ('ra','admin','Admin',1,?,?)").run(now, now)
    d.$client.prepare("INSERT INTO profiles (id, username, full_name, role_id, active, created_at, updated_at) VALUES ('real','demo.owner','Dueño real','ra',1,?,?)").run(now, now)
    seedDemoData(d, { today: TODAY })
    wipeDemoData(d)
    expect(d.$client.prepare("SELECT id FROM profiles WHERE id = 'real'").get()).toBeTruthy()
    expect(d.$client.prepare("SELECT COUNT(*) n FROM profiles").get()).toEqual({ n: 1 })
    d.$client.close()
  })

  it('las credenciales offline reflejan los permisos reales del rol', () => {
    const d = fresh()
    d.$client.prepare("INSERT INTO roles (id, key, name, is_system, created_at, updated_at) VALUES ('rc','cajero','Cajero',1,?,?)").run(now, now)
    d.$client.prepare("INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES ('p','rc','productos.ver',?,?)").run(now, now)
    seedDemoData(d, { today: TODAY })
    const row = d.$client
      .prepare("SELECT lc.permissions_snapshot s FROM local_credentials lc JOIN profiles p ON p.id = lc.profile_id WHERE p.role_id = 'rc'")
      .get() as { s: string }
    expect(JSON.parse(row.s)).toEqual(['productos.ver'])
    d.$client.close()
  })

  it('el IGV de cada compra solo grava las líneas gravadas', () => {
    const d = fresh()
    seedDemoData(d, { today: TODAY })
    const bad = d.$client
      .prepare(
        `SELECT p.id FROM purchases p
         JOIN (SELECT pi.purchase_id,
                 SUM(CASE WHEN pr.tax_affectation = 'gravado' THEN 0 ELSE c.line_total_cents END) exento, COUNT(*) lineas
               FROM purchase_items pi JOIN products pr ON pr.id = pi.product_id
               JOIN purchase_item_costs c ON c.purchase_item_id = pi.id GROUP BY pi.purchase_id) x ON x.purchase_id = p.id
         WHERE p.subtotal_cents + p.igv_cents <> p.total_cents
            OR ABS(p.igv_cents - (p.total_cents - x.exento) * 1800.0 / 11800) > x.lineas`
      )
      .all()
    expect(bad).toEqual([])
    d.$client.close()
  })
})
