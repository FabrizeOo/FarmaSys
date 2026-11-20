import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine } from '../../src/main/sync/engine'
import { runOp, withoutCapture } from '../../src/main/sync/capture'
import { setSetting } from '../../src/main/services/settings'
import { AT, createProduct, lot, move, NOW } from './helpers/catalog-db'
import { categoryRow, change, common, count, outbox, productRow, syncDb } from './helpers/sync-db'

describe('descarga local: aplicación adversarial sin red', () => {
  let f: Awaited<ReturnType<typeof syncDb>>
  let engine: SyncEngine
  const db = () => f.db
  const sql = () => db().$client
  const cursor = () => sql().prepare("SELECT cursor FROM sync_cursors WHERE scope = 'general'").get() as { cursor: number } | undefined
  const inbox = () => sql().prepare('SELECT tbl, row_id, data, attempts, error FROM sync_inbox ORDER BY seq').all() as {
    tbl: string; row_id: string; data: string; attempts: number; error: string
  }[]
  const category = (id: string) => sql().prepare('SELECT * FROM categories WHERE id = ?').get(id)
  const product = (id: string) => sql().prepare('SELECT * FROM products WHERE id = ?').get(id)
  const seed = <T>(fn: () => T) => withoutCapture(fn)
  const series = (nextNumber: number) => ({
    ...common('terminal:boleta'), branch_id: 'branch', terminal_id: 'terminal', doc_type: 'boleta',
    series: 'B001', next_number: nextNumber, active: true
  })
  const sale = (id: string, number: number) => ({
    ...common(id), branch_id: 'branch', terminal_id: 'terminal', cash_session_id: null, doc_type: 'boleta',
    series: 'B001', number, issued_at: AT, issue_date: '2026-11-13', currency: 'PEN', gross_cents: 118,
    discount_cents: 0, op_gravadas_cents: 100, op_exoneradas_cents: 0, op_inafectas_cents: 0,
    igv_cents: 18, total_cents: 118, igv_rate_bp: 1800, paid_cents: 118, change_cents: 0, user_id: 'owner'
  })
  const nextNumber = () => (sql().prepare("SELECT next_number FROM document_series WHERE id = 'terminal:boleta'").get() as { next_number: number }).next_number

  function inventory() {
    return seed(() => {
      const productId = createProduct(db())
      const lotId = lot(db(), productId, 'PRINCIPAL', '2027-12-31')
      move(db(), productId, lotId, 10, 500_000)
      return { productId, lotId }
    })
  }
  const movement = (id: string, p: { productId: string; lotId: string }, qty: number) => ({
    ...common(id), branch_id: 'branch', product_id: p.productId, lot_id: p.lotId,
    type: qty > 0 ? 'compra' : 'venta', qty_base: qty, occurred_at: AT,
    user_id: 'owner', terminal_id: 'terminal'
  })
  function expectBalance(lotId: string, expected: number) {
    const cached = sql().prepare("SELECT qty_base FROM stock_balances WHERE branch_id = 'branch' AND lot_id = ?").get(lotId) as { qty_base: number }
    const ledger = sql().prepare("SELECT COALESCE(SUM(qty_base), 0) AS qty FROM inventory_movements WHERE branch_id = 'branch' AND lot_id = ? AND deleted_at IS NULL").get(lotId) as { qty: number }
    expect(cached.qty_base).toBe(expected)
    expect(cached.qty_base).toBe(ledger.qty)
  }

  beforeEach(async () => {
    f = await syncDb()
    engine = new SyncEngine(db(), () => null, () => NOW)
    // Si accidentalmente se ejecutara una ruta de red, la prueba falla de inmediato.
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Estas pruebas no permiten red') }))
  })
  afterEach(() => {
    try {
      expect(vi.mocked(fetch)).not.toHaveBeenCalled()
      expect(count(db(), 'sync_capture')).toBe(0)
      expect(count(db(), 'sync_envelope')).toBe(0)
    } finally { vi.unstubAllGlobals(); f?.close() }
  })

  it('fila de solo inserción ya existente con contenido distinto se ignora sin fallar', () => {
    const p = inventory()
    const original = sql().prepare('SELECT * FROM inventory_movements').get() as Record<string, unknown>
    expect(engine.applyPage('general', [change(1, 'inventory_movements', {
      ...movement(String(original.id), p, 999), reason: 'No debe sobrescribir el kardex'
    })])).toBe(1)
    expect(sql().prepare('SELECT * FROM inventory_movements').get()).toEqual(original)
    expect(inbox()).toEqual([])
    expectBalance(p.lotId, 10)
    expect(cursor()).toEqual({ cursor: 1 })
  })

  it('venta append-only existente no cambia importes ni cliente al descargar otra versión', () => {
    engine.applyPage('general', [change(1, 'sales', sale('venta', 1))])
    const original = sql().prepare("SELECT * FROM sales WHERE id = 'venta'").get()
    expect(engine.applyPage('general', [change(2, 'sales', { ...sale('venta', 1), total_cents: 9999, customer_name: 'Alterado' })])).toBe(1)
    expect(sql().prepare("SELECT * FROM sales WHERE id = 'venta'").get()).toEqual(original)
    expect(inbox()).toEqual([])
  })

  it('producto antes de su categoría se conserva completo en inbox y el cursor avanza', () => {
    const row = productRow('producto-espera', 'categoria-futura')
    expect(engine.applyPage('general', [change(7, 'products', row)])).toBe(0)
    expect(product('producto-espera')).toBeUndefined()
    expect(cursor()).toEqual({ cursor: 7 })
    expect(inbox()).toHaveLength(1)
    expect(JSON.parse(inbox()[0]!.data)).toEqual(row)
    expect(inbox()[0]!.error).toMatch(/FOREIGN KEY/i)
    expect(inbox()[0]!.attempts).toBeGreaterThan(0)
  })

  it('la categoría llegada después permite reintentar el producto sin perderlo ni recapturarlo', () => {
    engine.applyPage('general', [change(7, 'products', productRow('producto-espera', 'categoria-futura'))])
    expect(engine.applyPage('general', [change(8, 'categories', categoryRow('categoria-futura'))])).toBe(2)
    expect(product('producto-espera')).toMatchObject({ category_id: 'categoria-futura', is_generic: 1, active: 1 })
    expect(inbox()).toEqual([])
    expect(cursor()).toEqual({ cursor: 8 })
    expect(engine.retryInbox()).toBe(0)
    expect(outbox(db())).toEqual([])
  })

  it('producto y categoría en orden inverso dentro de la misma página se aplican juntos', () => {
    expect(engine.applyPage('general', [
      change(1, 'products', productRow('hijo', 'padre')), change(2, 'categories', categoryRow('padre'))
    ])).toBe(2)
    expect(product('hijo')).toMatchObject({ category_id: 'padre' })
    expect(inbox()).toEqual([])
    expect(cursor()).toEqual({ cursor: 2 })
    expect(sql().pragma('foreign_key_check')).toEqual([])
  })

  it('página parcialmente válida aplica lo válido y retiene solo el hijo sin padre', () => {
    expect(engine.applyPage('general', [
      change(1, 'categories', categoryRow('valida')),
      change(2, 'products', productRow('sin-padre', 'no-descargada')),
      change(3, 'categories', categoryRow('tambien-valida'))
    ])).toBe(2)
    expect(category('valida')).toBeDefined()
    expect(category('tambien-valida')).toBeDefined()
    expect(inbox().map(r => r.row_id)).toEqual(['sin-padre'])
    expect(cursor()).toEqual({ cursor: 3 })
  })

  it('retryInbox explícito aplica el hijo tras sembrar su padre sin modificar el cursor', () => {
    engine.applyPage('general', [change(12, 'products', productRow('pendiente', 'padre'))])
    seed(() => sql().prepare('INSERT INTO categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('padre', 'Padre', AT, AT))
    expect(engine.retryInbox()).toBe(1)
    expect(product('pendiente')).toBeDefined()
    expect(inbox()).toEqual([])
    expect(cursor()).toEqual({ cursor: 12 })
    expect(outbox(db())).toEqual([])
  })

  it('una versión antigua retenida no reemplaza la versión más reciente del mismo producto', () => {
    engine.applyPage('general', [change(1, 'products', { ...productRow('versionado', 'padre'), name: 'Nombre antiguo' })])
    expect(inbox()).toHaveLength(1)
    engine.applyPage('general', [change(2, 'products', { ...productRow('versionado'), name: 'Nombre vigente' })])
    expect(product('versionado')).toMatchObject({ name: 'Nombre vigente', category_id: null })
    engine.applyPage('general', [change(3, 'categories', categoryRow('padre'))])
    expect(product('versionado')).toMatchObject({ name: 'Nombre vigente', category_id: null })
    expect(inbox()).toEqual([])
    expect(cursor()).toEqual({ cursor: 3 })
  })

  it.each([1, 7, 40])('document_series.next_number local 40 nunca baja al descargar %s', incoming => {
    seed(() => sql().prepare("UPDATE document_series SET next_number = 40 WHERE id = 'terminal:boleta'").run())
    engine.applyPage('general', [change(1, 'document_series', series(incoming))])
    expect(nextNumber()).toBe(40)
  })

  it('correlativo sí sube cuando la nube trae un número mayor', () => {
    engine.applyPage('general', [change(1, 'document_series', series(99))])
    expect(nextNumber()).toBe(99)
    expect(inbox()).toEqual([])
  })

  it('correlativo respeta MAX(number)+1 de ventas locales aun no subidas', () => {
    seed(() => sql().prepare(`INSERT INTO sales
      (id, branch_id, created_at, updated_at, terminal_id, doc_type, series, number, issued_at, issue_date, igv_rate_bp, user_id)
      VALUES ('local-no-subida', 'branch', ?, ?, 'terminal', 'boleta', 'B001', 80, ?, '2026-11-13', 1800, 'owner')`).run(AT, AT, AT))
    engine.applyPage('general', [change(1, 'document_series', series(2))])
    expect(nextNumber()).toBe(81)
    expect(outbox(db())).toEqual([])
  })

  it('correlativo respeta ventas que llegan después de la serie en la misma página', () => {
    engine.applyPage('general', [change(1, 'document_series', series(2)), change(2, 'sales', sale('venta-80', 80))])
    expect(sql().prepare("SELECT MAX(number) AS n FROM sales WHERE series = 'B001'").get()).toEqual({ n: 80 })
    // Regresión (corregido en fase 10): monotonicSeries consulta MAX antes de insertar las ventas posteriores de la página;
    // next_number queda en 2: puede intentar reutilizar un número ocupado y bloquear la emisión.
    expect(nextNumber()).toBe(81)
    expect(inbox()).toEqual([])
  })

  it('stock_balances se reconstruye por lote desde todas las entradas y salidas del kardex', () => {
    const p = inventory()
    const secondLot = seed(() => lot(db(), p.productId, 'SECUNDARIO', '2027-12-31'))
    seed(() => sql().prepare('UPDATE stock_balances SET qty_base = 999 WHERE lot_id = ?').run(p.lotId))
    expect(engine.applyPage('general', [
      change(1, 'inventory_movements', movement('salida', p, -3)),
      change(2, 'inventory_movements', movement('entrada', p, 2)),
      change(3, 'inventory_movements', movement('otro-lote', { ...p, lotId: secondLot }, 6))
    ])).toBe(3)
    expectBalance(p.lotId, 9)
    expectBalance(secondLot, 6)
    expect(inbox()).toEqual([])
    expect(outbox(db())).toEqual([])
  })

  it('repetir la descarga de un movimiento no duplica el kardex ni el saldo', () => {
    const p = inventory()
    const data = movement('repetida', p, -4)
    engine.applyPage('general', [change(1, 'inventory_movements', data)])
    engine.applyPage('general', [change(2, 'inventory_movements', data)])
    expect(count(db(), 'inventory_movements')).toBe(2)
    expectBalance(p.lotId, 6)
  })

  it('movimiento en inbox reconstruye el saldo cuando finalmente llega su lote', () => {
    const productId = seed(() => createProduct(db()))
    const p = { productId, lotId: 'lote-descargado' }
    expect(engine.applyPage('general', [change(1, 'inventory_movements', movement('mov-espera', p, 7))])).toBe(0)
    expect(count(db(), 'stock_balances')).toBe(0)
    expect(engine.applyPage('general', [change(2, 'lots', {
      ...common(p.lotId), product_id: productId, lot_code: 'NUEVO', lot_code_norm: 'NUEVO', expiry_date: '2027-12-31'
    })])).toBe(2)
    expectBalance(p.lotId, 7)
    expect(inbox()).toEqual([])
    expect(cursor()).toEqual({ cursor: 2 })
  })

  it('descarga dentro de runOp no se captura y restaura la captura para la escritura local', async () => {
    await runOp(db(), { opType: 'catalog.createCategory', authorId: 'owner', terminalId: 'terminal' }, () => {
      engine.applyPage('general', [change(1, 'categories', categoryRow('remota'))])
      sql().prepare("INSERT INTO categories (id, name, created_at, updated_at) VALUES ('local', 'Local', ?, ?)").run(AT, AT)
    })
    expect(outbox(db())).toHaveLength(1)
    expect(outbox(db())[0]!.payload.rows.map(r => r.r.id)).toEqual(['local'])
    expect(category('remota')).toBeDefined()
  })

  it('el servidor reemplaza cambios locales pendientes sin borrar su outbox', async () => {
    await runOp(db(), { opType: 'catalog.createCategory', authorId: 'owner', terminalId: 'terminal' }, () => {
      sql().prepare("INSERT INTO categories (id, name, created_at, updated_at) VALUES ('conflicto', 'Local pendiente', ?, ?)").run(AT, AT)
    })
    const pending = outbox(db())
    engine.applyPage('general', [change(1, 'categories', { ...categoryRow('conflicto'), name: 'Versión servidor' })])
    expect(category('conflicto')).toMatchObject({ name: 'Versión servidor' })
    expect(outbox(db())).toEqual(pending)
  })

  it('descarga convierte booleanos e ignora columnas ajenas y synced_at', () => {
    engine.applyPage('general', [change(1, 'products', {
      ...productRow('tipos'), active: false, is_generic: true, synced_at: 'no-confiable', columna_inexistente: 99
    })])
    expect(product('tipos')).toMatchObject({ active: 0, is_generic: 1, synced_at: null })
    expect(inbox()).toEqual([])
  })

  it('descarga JSON de auditoría como texto SQLite y recupera exactamente el objeto original', () => {
    const after = { lineas: [1, { autorizado: true }], observacion: null }
    engine.applyPage('auditoria', [change(1, 'audit_log', {
      ...common('audit-json'), action: 'prueba', entity: 'prueba', before: null, after, occurred_at: AT
    })])
    const saved = sql().prepare("SELECT before, after FROM audit_log WHERE id = 'audit-json'").get() as { before: null; after: string }
    expect(saved.before).toBeNull()
    expect(JSON.parse(saved.after)).toEqual(after)
    expect(inbox()).toEqual([])
  })

  it.each(['impresora_tickets', 'secreto.token', 'secreto.certificado', 'secreto.'])('ignora descarga de %s, tanto nueva como con id existente', key => {
    seed(() => setSetting(db(), key, 'valor-local', null, AT))
    const existing = sql().prepare('SELECT * FROM settings WHERE key = ?').get(key) as Record<string, unknown>
    expect(engine.applyPage('general', [
      change(1, 'settings', { ...common('secreto-remoto'), key, value: '"valor-remoto-nuevo"' }),
      change(2, 'settings', { ...common(String(existing.id)), key, value: '"valor-remoto-update"' })
    ])).toBe(2)
    expect(sql().prepare('SELECT * FROM settings WHERE key = ?').all(key)).toEqual([existing])
    expect(inbox()).toEqual([])
    expect(cursor()).toEqual({ cursor: 2 })
    expect(outbox(db())).toEqual([])
  })
})
