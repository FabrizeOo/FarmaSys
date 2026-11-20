import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Db } from '../../src/main/db/client'
import { seedDemoData } from '../../src/main/db/seed/seed'
import { login } from '../../src/main/domains/auth/service'
import { currentCashSession, openCashSession, previewCart, registerSale } from '../../src/main/domains/sales/service'
import { runOp, setCaptureEnabled } from '../../src/main/sync/capture'
import { SyncEngine, PULL_ORDER, type CloudCredentials } from '../../src/main/sync/engine'
import { saleInputSchema } from '../../src/shared/sales'
import type { Session } from '../../src/main/session'
import {
  adminClient, cloudEnv, createPersonAccount, createTerminalAccount, localDb, publicClient, resetCloud, sql, type TerminalAccount
} from './helpers'

const TODAY = '2026-11-19'
const count = (db: Db, q: string) => (db.$client.prepare(q).get() as { n: number }).n

describe.skipIf(!cloudEnv)('Sincronización real contra Supabase (proyecto de pruebas)', () => {
  const pc1 = localDb()
  const pc2 = localDb()
  let t1: TerminalAccount
  let t2: TerminalAccount
  let e1: SyncEngine
  let e2: SyncEngine
  let branchId: string
  let ownerId: string
  const creds = (t: TerminalAccount): CloudCredentials => ({
    url: cloudEnv!['SUPABASE_URL']!, publishableKey: cloudEnv!['SUPABASE_PUBLISHABLE_KEY']!, terminalEmail: t.email, terminalPassword: t.password
  })

  beforeAll(async () => {
    await resetCloud()
    seedDemoData(pc1.db, { today: TODAY })
    const l = pc1.db.$client
    branchId = (l.prepare('SELECT id FROM branches LIMIT 1').get() as { id: string }).id
    const terminalId = (l.prepare('SELECT id FROM terminals WHERE branch_id = ? LIMIT 1').get(branchId) as { id: string }).id
    ownerId = (l.prepare("SELECT id FROM profiles WHERE username = 'demo.admin'").get() as { id: string }).id
    const series = l.prepare('SELECT doc_type, series FROM document_series WHERE terminal_id = ?').all(terminalId)

    // Lo que hará la Edge Function `bootstrap`.
    const ownerAuth = await createPersonAccount('demo.admin', 'demo1234')
    t1 = await createTerminalAccount(terminalId, branchId)
    const { error } = await adminClient().rpc('admin_bootstrap_org', {
      p_ruc: '20999999001', p_name: 'Farmacia de prueba', p_owner_auth: ownerAuth, p_owner_profile: ownerId,
      p_terminal_id: terminalId, p_terminal_auth: t1.authId, p_branch_id: branchId, p_terminal_name: 'PC 1', p_fingerprint: 'pc1', p_series: series
    })
    if (error) throw error
    e1 = new SyncEngine(pc1.db, () => creds(t1))
    setCaptureEnabled(pc1.db, true)
  }, 120_000)

  afterAll(async () => {
    await e1?.close()
    await e2?.close()
    pc1.close()
    pc2.close()
  })

  it('la PC1 sube toda su historia (carga inicial) y activa la organización', async () => {
    const n = await e1.importAll()
    expect(n).toBeGreaterThan(10_000)
    await e1.finishBootstrap()
    // Sin salto de cursores: la PC baja la versión autoritativa (p. ej. su perfil ya vinculado a Auth).
    await e1.pullAll(PULL_ORDER)
    expect(pc1.db.$client.prepare('SELECT auth_user_id FROM profiles WHERE id = ?').get(ownerId)).not.toEqual({ auth_user_id: null })
    expect(e1.inboxCount()).toBe(0)
    const [cloud] = await sql<{ sales: string; items: string; mov: string }>(
      'SELECT (SELECT count(*) FROM public.sales) sales, (SELECT count(*) FROM public.sale_items) items, (SELECT count(*) FROM public.inventory_movements) mov'
    )
    expect(Number(cloud!.sales)).toBe(count(pc1.db, 'SELECT count(*) n FROM sales'))
    expect(Number(cloud!.items)).toBe(count(pc1.db, 'SELECT count(*) n FROM sale_items'))
    expect(Number(cloud!.mov)).toBe(count(pc1.db, 'SELECT count(*) n FROM inventory_movements'))
    const [org] = await sql<{ status: string }>('SELECT status FROM private.org')
    expect(org!.status).toBe('activa')
    // Los secretos y los ajustes de cada PC no subieron.
    const leaked = await sql("SELECT key FROM public.settings WHERE key LIKE 'secreto.%' OR key = 'impresora_tickets'")
    expect(leaked).toEqual([])
  }, 600_000)

  it('una PC nueva enrolada recibe series propias y descarga todo, con el mismo stock', async () => {
    const terminal2 = randomUUID()
    t2 = await createTerminalAccount(terminal2, branchId)
    const enroll = () => adminClient().rpc('admin_enroll_terminal', {
      p_terminal_id: terminal2, p_terminal_auth: t2.authId, p_branch_id: branchId, p_name: 'PC 2', p_fingerprint: 'pc2', p_enrolled_by: ownerId,
      p_scopes: ['general', 'compras', 'auditoria', 'costos']
    })
    const { data: series, error } = await enroll()
    if (error) throw error
    expect((series as { series: string }[]).map((s) => s.series)).toEqual(['B002', 'F002', 'BC02', 'FC02', 'NV02'])
    // Reintento tras una respuesta perdida: mismas series, sin duplicar.
    const again = await enroll()
    expect((again.data as { series: string }[]).map((s) => s.series).sort()).toEqual(['B002', 'BC02', 'F002', 'FC02', 'NV02'])
    e2 = new SyncEngine(pc2.db, () => creds(t2))
    await e2.pullAll(PULL_ORDER)
    expect(e2.inboxCount()).toBe(0)
    for (const t of ['sales', 'sale_items', 'products', 'lots', 'inventory_movements', 'profiles', 'movement_costs', 'purchases']) {
      expect(count(pc2.db, `SELECT count(*) n FROM ${t}`), t).toBe(count(pc1.db, `SELECT count(*) n FROM ${t}`))
    }
    const stock = (db: Db) => count(db, 'SELECT COALESCE(SUM(qty_base), 0) n FROM stock_balances')
    expect(stock(pc2.db)).toBe(stock(pc1.db))
    expect(count(pc2.db, "SELECT count(*) n FROM document_series WHERE series = 'B002'")).toBe(1)
    setCaptureEnabled(pc2.db, true)
  }, 600_000)

  it('una venta en la PC1 llega a la PC2 con su salida de stock', async () => {
    const db = pc1.db
    // Como en la app: el ingreso es una operación (el despachador IPC envuelve cada llamada).
    let session!: Session
    await runOp(db, { opType: 'auth.login', authorId: null, terminalId: null }, async () => { session = await login(db, 'demo.cajero', 'demo1234') }, () => session?.userId ?? null)
    const meta = (opType: string) => ({ opType, authorId: session.userId, terminalId: session.terminalId })
    if (!currentCashSession(db, session)) await runOp(db, meta('cash.open'), () => openCashSession(db, session, 0))
    const p = db.$client
      .prepare(
        `SELECT pr.id AS productId, u.id AS unitId, b.lot_id AS lotId FROM products pr
         JOIN product_units u ON u.product_id = pr.id AND u.factor = 1 AND u.price_cents > 0
         JOIN stock_balances b ON b.product_id = pr.id AND b.qty_base > 10 JOIN lots l ON l.id = b.lot_id AND l.expiry_date > ?
         WHERE pr.sale_condition = 'libre' AND pr.active = 1 ORDER BY l.expiry_date LIMIT 1`
      )
      .get(TODAY) as { productId: string; unitId: string; lotId: string }
    const lines = [{ productId: p.productId, unitId: p.unitId, qtyUnits: 2, lineDiscountCents: 0 }]
    const pv = previewCart(db, session, { docType: 'nota_venta', lines, globalDiscountCents: 0 })
    const input = saleInputSchema.parse({
      opId: randomUUID(), docType: 'nota_venta', customerId: null, customer: null, lines, globalDiscountCents: 0,
      payments: [{ method: 'efectivo', amountCents: pv.totalCents, receivedCents: null, reference: null }],
      prescription: null, discountApprovalId: null, controlledApprovalId: null
    })
    const saleId = await runOp(db, meta('sales.register'), () => registerSale(db, session as Session, input))
    const pushed = await e1.pushAll()
    expect(pushed.rejected, JSON.stringify(db.$client.prepare("SELECT op_type, last_error FROM outbox WHERE status = 'rechazada'").all())).toBe(0)
    expect(pushed.applied).toBeGreaterThanOrEqual(1)
    await e2.pullAll(PULL_ORDER)
    expect(count(pc2.db, `SELECT count(*) n FROM sales WHERE id = '${saleId}'`)).toBe(1)
    const bal = (d: Db) => count(d, `SELECT qty_base n FROM stock_balances WHERE lot_id = '${p.lotId}'`)
    expect(bal(pc2.db)).toBe(bal(pc1.db))
  }, 300_000)

  describe('lo que una PC alterada NO puede hacer', () => {
    const op = (op_type: string, author_id: string, rows: { t: string; r: Record<string, unknown> }[]) => ({ op_id: randomUUID(), op_type, author_id, rows })
    const push = async (ops: unknown[]) => {
      const client = await e2.ensureClient()
      const { data, error } = await client.rpc('sync_push', { p_ops: ops })
      if (error) throw error
      return data as { status: string; error?: string }[]
    }
    const row = async (tbl: string, where = '') => (await sql<{ r: Record<string, unknown> }>(`SELECT to_jsonb(t) r FROM public.${tbl} t ${where} LIMIT 1`))[0]!.r
    const profile = (u: string) => (pc1.db.$client.prepare('SELECT id FROM profiles WHERE username = ?').get(u) as { id: string }).id

    it('un cajero no puede guardar productos (permiso del tipo de operación)', async () => {
      const p = await row('products')
      const [r] = await push([op('products.save', profile('demo.cajero'), [{ t: 'products', r: { ...p, name: 'Hackeado' } }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/permiso/)
    })

    it('el almacenero edita productos pero no puede cambiar precios (guardia por columna)', async () => {
      const u = await row('product_units', 'WHERE price_cents > 0')
      const [r] = await push([op('products.save', profile('demo.almacen'), [{ t: 'product_units', r: { ...u, price_cents: 1 } }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/precios\.editar/)
    })

    it('perfiles, roles y permisos solo cambian con autorización en línea (aunque el autor diga ser el dueño)', async () => {
      const me = await row('profiles', `WHERE username = 'demo.cajero'`)
      const owner = await row('profiles', `WHERE username = 'demo.admin'`)
      const admin = await row('roles', `WHERE key = 'admin'`)
      const fakeAdmin = { ...me, id: randomUUID(), username: 'intruso', role_id: admin['id'], auth_user_id: null }
      const results = await push([
        op('auth.changePin', String(me['id']), [{ t: 'profiles', r: { ...me, role_id: admin['id'] } }]),
        op('auth.changePin', String(owner['id']), [{ t: 'profiles', r: { ...me, role_id: admin['id'] } }]),
        op('auth.changePin', String(owner['id']), [{ t: 'profiles', r: fakeAdmin }]),
        op('auth.changePassword', String(me['id']), [{ t: 'profiles', r: { ...owner, deleted_at: '2026-11-20T00:00:00.000Z' } }])
      ])
      for (const r of results) expect(r.status).toBe('pendiente')
      const [after] = await sql<{ n: string }>(
        `SELECT count(*) n FROM public.profiles WHERE username = 'intruso' OR (username = 'demo.cajero' AND role_id = $1) OR (username = 'demo.admin' AND deleted_at IS NOT NULL)`,
        [admin['id']]
      )
      expect(after!.n).toBe('0')
    })

    it('una venta sin líneas o con pagos que no cubren el total se rechaza', async () => {
      const series = (await sql<{ series: string }>(`SELECT series FROM private.series_owners WHERE terminal_id = $1 AND doc_type = 'nota_venta'`, [t2.terminalId]))[0]!.series
      const base = await row('sales', `WHERE doc_type = 'nota_venta'`)
      const sale = { ...base, id: randomUUID(), series, number: 1, terminal_id: t2.terminalId }
      const [r] = await push([op('sales.register', profile('demo.cajero'), [{ t: 'sales', r: sale }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/líneas/)
    })

    it('una PC de caja (solo alcance general) no puede descargar costos ni compras', async () => {
      const t3 = await createTerminalAccount(randomUUID(), branchId)
      const { error } = await adminClient().rpc('admin_enroll_terminal', {
        p_terminal_id: t3.terminalId, p_terminal_auth: t3.authId, p_branch_id: branchId, p_name: 'Caja 3', p_fingerprint: 'pc3', p_enrolled_by: ownerId, p_scopes: ['general']
      })
      if (error) throw error
      const caja = publicClient()
      await caja.auth.signInWithPassword({ email: t3.email, password: t3.password })
      expect((await caja.rpc('sync_pull', { p_scope: 'general', p_cursor: 0, p_limit: 1 })).error).toBeNull()
      for (const scope of ['costos', 'compras', 'auditoria']) {
        expect((await caja.rpc('sync_pull', { p_scope: scope, p_cursor: 0, p_limit: 1 })).error?.message).toMatch(/no está autorizada/)
      }
      await caja.auth.signOut()
    })

    it('una venta solo se anula en la PC que la emitió', async () => {
      const s = await row('sales', `WHERE doc_type <> 'nota_credito' AND terminal_id <> '${t2.terminalId}' AND NOT EXISTS (SELECT 1 FROM public.sale_voids v WHERE v.sale_id = t.id)`)
      const at = new Date().toISOString()
      const v = { id: randomUUID(), branch_id: branchId, created_at: at, updated_at: at, deleted_at: null, sale_id: s['id'], reason: 'Prueba',
        user_id: profile('demo.admin'), approval_id: null, terminal_id: t2.terminalId, cash_session_id: null, refund_cents: 0, refund_method: null,
        credit_note_sale_id: null, voided_at: at }
      const [r] = await push([op('sales.void', profile('demo.admin'), [{ t: 'sale_voids', r: v }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/PC que la emitió/)
    })

    it('cambiar el propio PIN solo toca el propio perfil (con autorización en línea de su autor)', async () => {
      const me = await row('profiles', `WHERE username = 'demo.cajero'`)
      const admin = await row('roles', `WHERE key = 'admin'`)
      const fresh = { ...me, id: randomUUID(), username: 'nuevo-admin', role_id: admin['id'] }
      const ops = [
        op('auth.changePin', String(me['id']), [{ t: 'profiles', r: { ...me, pin_hash: 'x', role_id: admin['id'] } }]),
        op('auth.changePin', String(fresh['id']), [{ t: 'profiles', r: fresh }])
      ]
      // Simula que el autor autorizó sus propias operaciones en línea (lo que hace admin-users/grant).
      for (const o of ops) await adminClient().rpc('admin_grant_privileged', { p_op_id: o.op_id, p_author: o.author_id, p_granted_by: randomUUID() })
      const res = await push(ops)
      expect(res.map((x) => x.status)).toEqual(['rechazada', 'rechazada'])
      expect(res[0]!.error).toMatch(/otras columnas/)
      expect(res[1]!.error).toMatch(/su propio PIN/)
    })

    it('una venta ya registrada no se puede alterar y no se aceptan filas de otra PC', async () => {
      const s = await row('sales')
      const [r] = await push([op('sales.register', profile('demo.cajero'), [{ t: 'sales', r: { ...s, total_cents: 1 } }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/solo inserción|otra PC/)
    })

    it('no se escribe en otra sucursal ni se reasigna una fila', async () => {
      const c = await row('customers')
      const [r] = await push([op('customers.save', profile('demo.cajero'), [{ t: 'customers', r: { ...c, branch_id: 'otra-sucursal' } }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/sucursal/)
    })

    it('no se emite en una serie que no es de esta PC', async () => {
      const s = await row('sales')
      const fake = { ...s, id: randomUUID(), number: 999999, terminal_id: t2.terminalId }
      const [r] = await push([op('sales.register', profile('demo.cajero'), [{ t: 'sales', r: fake }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/serie/)
    })

    it('un lote con id que no corresponde a su producto, código y vencimiento se rechaza', async () => {
      const l = await row('lots')
      const [r] = await push([op('inventory.initialStock', profile('demo.admin'), [{ t: 'lots', r: { ...l, id: randomUUID() } }])])
      expect(r!.status).toBe('rechazada')
      expect(r!.error).toMatch(/lots/)
    })

    it('una operación privilegiada sin autorización en línea queda pendiente, no se aplica', async () => {
      const me = await row('profiles', `WHERE username = 'demo.cajero'`)
      const [r] = await push([op('users.update', profile('demo.admin'), [{ t: 'profiles', r: { ...me, full_name: 'Cambiado' } }])])
      expect(r!.status).toBe('pendiente')
      const [after] = await sql<{ full_name: string }>(`SELECT full_name FROM public.profiles WHERE username = 'demo.cajero'`)
      expect(after!.full_name).not.toBe('Cambiado')
    })

    it('reenviar la misma operación no duplica; reutilizar su id con otro contenido se rechaza', async () => {
      const c = await row('customers')
      const o = op('customers.save', profile('demo.cajero'), [{ t: 'customers', r: { ...c, notes: 'Nota 1' } }])
      expect((await push([o]))[0]!.status).toBe('aplicada')
      expect((await push([o]))[0]).toMatchObject({ status: 'aplicada', duplicada: true })
      const [again] = await push([{ ...o, rows: [{ t: 'customers', r: { ...c, notes: 'Nota 2' } }] }])
      expect(again!.status).toBe('rechazada')
    })

    it('el mismo cliente registrado en dos PCs con ids distintos no frena la operación: se conserva el existente', async () => {
      const c = await row('customers', 'WHERE doc_number IS NOT NULL')
      const dup = { ...c, id: randomUUID(), name: 'Duplicado en otra PC' }
      const [r] = await push([op('customers.save', profile('demo.cajero'), [{ t: 'customers', r: dup }])])
      expect(r!.status).toBe('aplicada')
      const kept = await sql<{ name: string }>('SELECT name FROM public.customers WHERE doc_type = $1 AND doc_number = $2', [c['doc_type'], c['doc_number']])
      expect(kept.map((k) => k.name)).toEqual([c['name']])
      const conflicts = await sql<{ n: string }>('SELECT count(*) n FROM private.sync_conflicts WHERE row_id = $1', [dup.id])
      expect(conflicts[0]!.n).toBe('1')
    })

    it('un permiso retirado se puede restaurar (cambio más reciente y autorizado); una foto vieja no lo revive', async () => {
      const rp = await row('role_permissions', `WHERE deleted_at IS NULL AND permission = 'clientes.editar' AND role_id = (SELECT id FROM public.roles WHERE key = 'cajero')`)
      const admin = profile('demo.admin')
      const later = (min: number) => new Date(Date.now() + min * 60_000).toISOString()
      const grant = async (o: { op_id: string; author_id: string }) => adminClient().rpc('admin_grant_privileged', { p_op_id: o.op_id, p_author: o.author_id, p_granted_by: randomUUID() })
      const removeOp = op('roles.update', admin, [{ t: 'role_permissions', r: { ...rp, deleted_at: later(1), updated_at: later(1) } }])
      const staleOp = op('roles.update', admin, [{ t: 'role_permissions', r: { ...rp, deleted_at: null } }])
      const restoreOp = op('roles.update', admin, [{ t: 'role_permissions', r: { ...rp, deleted_at: null, updated_at: later(2) } }])
      for (const o of [removeOp, staleOp, restoreOp]) await grant(o)
      expect((await push([removeOp]))[0]!.status).toBe('aplicada')
      expect((await push([staleOp]))[0]!.status).toBe('aplicada')
      const [mid] = await sql<{ deleted_at: string | null }>('SELECT deleted_at FROM public.role_permissions WHERE id = $1', [rp['id']])
      expect(mid!.deleted_at).not.toBeNull()
      expect((await push([restoreOp]))[0]!.status).toBe('aplicada')
      const [end] = await sql<{ deleted_at: string | null }>('SELECT deleted_at FROM public.role_permissions WHERE id = $1', [rp['id']])
      expect(end!.deleted_at).toBeNull()
    })

    it('una persona (no una PC) y un visitante anónimo no pueden sincronizar ni leer el diario', async () => {
      const person = publicClient()
      await person.auth.signInWithPassword({ email: 'demo.admin@farmasys.invalid', password: 'demo1234' })
      const pushed = await person.rpc('sync_push', { p_ops: [] })
      expect(pushed.error?.message).toMatch(/PC enrolada/)
      const anon = publicClient()
      expect((await anon.rpc('sync_pull', { p_scope: 'general', p_cursor: 0 })).error).not.toBeNull()
      expect((await anon.from('products').select('id').limit(1)).data ?? []).toEqual([])
      const log = await person.from('change_log').select('seq').limit(1)
      expect(log.data ?? []).toEqual([])
      await person.auth.signOut()
    })

    it('el dueño (persona) sí puede leer sus datos directamente (RLS), sin el hash del PIN', async () => {
      const person = publicClient()
      await person.auth.signInWithPassword({ email: 'demo.admin@farmasys.invalid', password: 'demo1234' })
      const { data } = await person.from('products').select('id').limit(5)
      expect((data ?? []).length).toBeGreaterThan(0)
      const pin = await person.from('profiles').select('pin_hash').limit(1)
      expect(pin.error).not.toBeNull()
      await person.auth.signOut()
    })
  })
})
