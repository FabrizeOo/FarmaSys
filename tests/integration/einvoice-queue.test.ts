import { randomUUID, createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { sales } from '../../src/main/db/schema/sales'
import { einvoiceDocuments } from '../../src/main/db/schema/einvoice'
import { openDatabase } from '../../src/main/db/client'
import { backoffMs, defaultProviders, einvoiceSummary, processQueue, recoverInFlight } from '../../src/main/domains/einvoice/queue'
import { SimulatedProvider, SunatDirectProvider, type EInvoiceDocument, type EInvoiceProvider, type SendResult } from '../../src/main/domains/einvoice/provider'
import { openCashSession, registerSale } from '../../src/main/domains/sales/service'
import { setSetting } from '../../src/main/services/settings'
import { saleInputSchema } from '../../src/shared/sales'
import { AT, createProduct, expectStockMatchesLedger, lot, move, NOW, salesDb, session, addBranch } from './helpers/catalog-db'

const accepted: SendResult = { status: 'aceptado', hash: 'hash-test', message: null, xml: null, cdr: null }
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}

describe('cola SUNAT: integración SQLite y proveedores adversariales', () => {
  let f: Awaited<ReturnType<typeof salesDb>>
  let productId: string
  let unitId: string
  const when = NOW + 60_000
  const db = () => f.db
  const sql = () => db().$client
  function issue() {
    const id = registerSale(db(), session(), saleInputSchema.parse({
      opId: randomUUID(), docType: 'boleta', customerId: null, customer: null,
      lines: [{ productId, unitId, qtyUnits: 1, lineDiscountCents: 0 }], globalDiscountCents: 0,
      payments: [{ method: 'efectivo', amountCents: 100, receivedCents: null, reference: null }],
      prescription: null, discountApprovalId: null, controlledApprovalId: null
    }), when)
    return (sql().prepare('SELECT id FROM einvoice_documents WHERE sale_id = ?').get(id) as { id: string }).id
  }
  const state = (id: string) => sql().prepare('SELECT status, attempts, next_attempt_at, last_error, hash, accepted_at FROM einvoice_documents WHERE id = ?').get(id)
  const provider = (send: EInvoiceProvider['send']): EInvoiceProvider => ({ name: 'test', send })

  beforeEach(async () => {
    f = await salesDb()
    productId = createProduct(db())
    unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(productId) as { id: string }).id
    move(db(), productId, lot(db(), productId), 100, 500_000)
    setSetting(db(), 'ruc', '20100070970', null, AT)
    openCashSession(db(), session(), 0, NOW)
  })
  afterEach(() => { if (f) { expectStockMatchesLedger(db()); f.close() } })

  it('proveedor simulado real acepta y persiste hash, intento y fecha; no reenvía aceptado', async () => {
    const id = issue()
    expect(await processQueue(db(), defaultProviders, when)).toBe(1)
    const docKey = '20100070970-03-B001-1'
    expect(state(id)).toMatchObject({ status: 'aceptado', attempts: 1, next_attempt_at: null,
      hash: createHash('sha256').update(docKey).digest('base64').slice(0, 28), last_error: 'Simulado: no se envió a SUNAT.' })
    expect(state(id)).toEqual(expect.objectContaining({ accepted_at: expect.any(String) }))
    expect(await processQueue(db(), defaultProviders, when + 86_400_000)).toBe(0)
  })

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 20])('backoffMs(%i) cumple calendario y tope documentados', (attempts) => {
    const expectedMinutes = [1, 1, 5, 15, 60, 180, 360, 360]
    expect(backoffMs(attempts)).toBe((expectedMinutes[attempts] ?? 360) * 60_000)
  })

  it('proveedor que lanza queda incierto y respeta exactamente el vencimiento de cada reintento', async () => {
    const id = issue()
    const send = vi.fn(async () => { throw new Error('SUNAT sin respuesta') })
    let now = when
    for (const [index, minutes] of [1, 5, 15, 60, 180, 360, 360].entries()) {
      expect(await processQueue(db(), () => provider(send), now)).toBe(1)
      const next = now + minutes * 60_000
      expect(state(id)).toMatchObject({ status: 'incierto', attempts: index + 1, last_error: 'SUNAT sin respuesta', next_attempt_at: new Date(next).toISOString() })
      expect(await processQueue(db(), () => provider(send), next - 1)).toBe(0)
      expect(send).toHaveBeenCalledTimes(index + 1)
      now = next
    }
  })

  it('error no Error y mensaje largo quedan persistidos sin propagar excepción', async () => {
    const id = issue()
    expect(await processQueue(db(), () => provider(async () => { throw 'X'.repeat(700) }), when)).toBe(1)
    expect(state(id)).toMatchObject({ status: 'incierto', last_error: 'X'.repeat(500) })
  })

  it('rechazado es terminal: ni tras backoff ni al recuperar se reintenta', async () => {
    const id = issue()
    const send = vi.fn(async (): Promise<SendResult> => ({ status: 'rechazado', message: 'RUC rechazado', xml: null, cdr: null }))
    expect(await processQueue(db(), () => provider(send), when)).toBe(1)
    expect(state(id)).toMatchObject({ status: 'rechazado', attempts: 1, last_error: 'RUC rechazado', next_attempt_at: null, accepted_at: null })
    recoverInFlight(db())
    expect(await processQueue(db(), () => provider(send), when + 7 * 86_400_000)).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('observado cuenta como aceptado, conserva mensaje/hash y no reintenta', async () => {
    const id = issue()
    const send = vi.fn(async (): Promise<SendResult> => ({ status: 'observado', message: 'Observación', hash: 'hash-observado', xml: null, cdr: null }))
    await processQueue(db(), () => provider(send), when)
    expect(state(id)).toMatchObject({ status: 'observado', hash: 'hash-observado', last_error: 'Observación', next_attempt_at: null })
    expect(einvoiceSummary(db(), 'branch', when)).toMatchObject({ aceptado: 1, overdue: 0 })
    expect(await processQueue(db(), () => provider(send), when + 86_400_000)).toBe(0)
  })

  it('notas de crédito bloqueadas no consumen el límite ni impiden enviar otras válidas', async () => {
    const originalDoc = issue()
    const originalSale = (sql().prepare('SELECT sale_id FROM einvoice_documents WHERE id = ?').get(originalDoc) as { sale_id: string }).sale_id
    sql().prepare("UPDATE einvoice_documents SET status = 'rechazado' WHERE id = ?").run(originalDoc)
    const sale = db().select().from(sales).where(eq(sales.id, originalSale)).get()!
    const document = db().select().from(einvoiceDocuments).where(eq(einvoiceDocuments.id, originalDoc)).get()!
    function note(number: number, parentId: string) {
      const saleId = randomUUID()
      const id = randomUUID()
      // Fixtures de la cola: INSERT conserva las guardias de inmutabilidad de las ventas.
      db().insert(sales).values({ ...sale, id: saleId, docType: 'nota_credito', series: 'BC01', number, refSaleId: parentId, opId: null }).run()
      db().insert(einvoiceDocuments).values({ ...document, id, saleId, docKey: `20100070970-07-BC01-${number}`, status: 'pendiente' }).run()
      return id
    }
    for (let i = 0; i < 21; i++) {
      note(i + 1, originalSale)
    }
    const acceptedOriginal = issue()
    const acceptedSale = (sql().prepare('SELECT sale_id FROM einvoice_documents WHERE id = ?').get(acceptedOriginal) as { sale_id: string }).sale_id
    sql().prepare("UPDATE einvoice_documents SET status = 'aceptado' WHERE id = ?").run(acceptedOriginal)
    const validNc = note(22, acceptedSale)
    const send = vi.fn(async () => accepted)
    expect(await processQueue(db(), () => provider(send), when, 1)).toBe(1)
    expect(state(validNc)).toMatchObject({ status: 'aceptado', attempts: 1 })
    expect(send).toHaveBeenCalledTimes(1)
    expect(sql().prepare("SELECT COUNT(*) AS n FROM einvoice_documents WHERE status = 'pendiente' AND attempts = 0").get()).toEqual({ n: 21 })
  })

  it('recoverInFlight recupera solo enviando, conserva intentos y permite reenvío inmediato', async () => {
    const inflight = issue()
    const rejected = issue()
    sql().prepare("UPDATE einvoice_documents SET status = 'enviando', attempts = 3, next_attempt_at = '2099-01-01T00:00:00.000Z' WHERE id = ?").run(inflight)
    sql().prepare("UPDATE einvoice_documents SET status = 'rechazado' WHERE id = ?").run(rejected)
    recoverInFlight(db())
    expect(state(inflight)).toMatchObject({ status: 'incierto', attempts: 3, next_attempt_at: null })
    expect(state(rejected)).toMatchObject({ status: 'rechazado', attempts: 0 })
    recoverInFlight(db())
    expect(await processQueue(db(), defaultProviders, when)).toBe(1)
    expect(state(inflight)).toMatchObject({ status: 'aceptado', attempts: 4 })
  })

  it('límite, next_attempt_at y borrado lógico excluyen documentos no elegibles', async () => {
    const ids = [issue(), issue(), issue(), issue()]
    sql().prepare('UPDATE einvoice_documents SET deleted_at = ? WHERE id = ?').run(AT, ids[2]!)
    sql().prepare('UPDATE einvoice_documents SET next_attempt_at = ? WHERE id = ?').run(new Date(when + 1000).toISOString(), ids[3]!)
    expect(await processQueue(db(), defaultProviders, when, 1)).toBe(1)
    expect(await processQueue(db(), defaultProviders, when, 1)).toBe(1)
    expect(await processQueue(db(), defaultProviders, when, 1)).toBe(0)
    expect(state(ids[2]!)).toMatchObject({ status: 'pendiente', attempts: 0 })
    expect(state(ids[3]!)).toMatchObject({ status: 'pendiente', attempts: 0 })
    expect(await processQueue(db(), defaultProviders, when + 1000)).toBe(1)
  })

  it('SUNAT directo beta/producción usa adapter real y conserva comprobante incierto', async () => {
    for (const mode of ['sunat_beta', 'sunat_produccion']) {
      setSetting(db(), 'sunat_modo', mode, null, AT)
      const id = issue()
      expect(await processQueue(db(), defaultProviders, when)).toBe(1)
      expect(state(id)).toMatchObject({ status: 'incierto', attempts: 1, last_error: expect.stringContaining(mode === 'sunat_beta' ? '(beta)' : '(produccion)') })
    }
    expect(defaultProviders({ provider: 'simulado', environment: 'beta' })).toBeInstanceOf(SimulatedProvider)
    expect(defaultProviders({ provider: 'sunat', environment: 'produccion' })).toBeInstanceOf(SunatDirectProvider)
  })

  it('dos processQueue concurrentes reclaman cada documento una sola vez aunque ambos lo hayan leído', async () => {
    const ids = [issue(), issue()]
    const otherConnection = openDatabase(sql().name)
    const entered = deferred()
    const release = deferred()
    const send = vi.fn(async (doc: EInvoiceDocument): Promise<SendResult> => {
      if (doc.number === 1) { entered.resolve(); await release.promise }
      return accepted
    })
    const first = processQueue(db(), () => provider(send), when)
    await entered.promise
    let secondCount: number
    try {
      expect(state(ids[0]!)).toMatchObject({ status: 'enviando', attempts: 1 })
      secondCount = await processQueue(otherConnection, () => provider(send), when)
    } finally { release.resolve(); await first; otherConnection.$client.close() }
    expect(secondCount).toBe(1)
    expect(send.mock.calls.map(([doc]) => doc.number).sort()).toEqual([1, 2])
    for (const id of ids) expect(state(id)).toMatchObject({ status: 'aceptado', attempts: 1 })
  })

  // Regresión (bug hallado por los tests de Codex, corregido).
  it('una cola con snapshot viejo debe respetar el backoff que acaba de programar la otra', async () => {
    const ids = [issue(), issue()]
    const otherConnection = openDatabase(sql().name)
    const entered = deferred()
    const release = deferred()
    const send = vi.fn(async (doc: EInvoiceDocument): Promise<SendResult> => {
      if (doc.number === 1) { entered.resolve(); await release.promise; return accepted }
      throw new Error('Timeout después de enviar')
    })
    const first = processQueue(db(), () => provider(send), when)
    await entered.promise
    try {
      expect(await processQueue(otherConnection, () => provider(send), when)).toBe(1)
      expect(state(ids[1]!)).toMatchObject({ status: 'incierto', attempts: 1, next_attempt_at: new Date(when + 60_000).toISOString() })
    } finally { release.resolve(); await first; otherConnection.$client.close() }
    expect(send.mock.calls.filter(([doc]) => doc.number === 2)).toHaveLength(1)
    expect(state(ids[1]!)).toMatchObject({ status: 'incierto', attempts: 1 })
  })

  it('einvoiceSummary cuenta estados/vencidos, aísla sucursal y excluye borrados', () => {
    addBranch(db())
    for (const [status, late, branch, deleted] of [
      ['pendiente', true, 'branch', false], ['enviando', true, 'branch', false], ['incierto', true, 'branch', false],
      ['pendiente', false, 'branch', false], ['aceptado', true, 'branch', false], ['observado', true, 'branch', false],
      ['rechazado', true, 'branch', false], ['anulado', true, 'branch', false], ['pendiente', true, 'other', false],
      ['pendiente', true, 'branch', true]
    ] as const) {
      const id = issue()
      sql().prepare('UPDATE einvoice_documents SET status = ?, deadline_at = ?, branch_id = ?, deleted_at = ? WHERE id = ?')
        .run(status, new Date(when + (late ? -1 : 1)).toISOString(), branch, deleted ? AT : null, id)
    }
    expect(einvoiceSummary(db(), 'branch', when)).toEqual({ pendiente: 3, incierto: 1, rechazado: 1, aceptado: 2, overdue: 3 })
    expect(einvoiceSummary(db(), 'other', when)).toEqual({ pendiente: 1, incierto: 0, rechazado: 0, aceptado: 0, overdue: 1 })
    expect(einvoiceSummary(db(), 'inexistente', when)).toEqual({ pendiente: 0, incierto: 0, rechazado: 0, aceptado: 0, overdue: 0 })
  })

  // Regresión (bug hallado por los tests de Codex, corregido).
  it('vencimiento con offset Lima debe compararse por instante, incluido el límite exacto', () => {
    const id = issue()
    // Formato real de deadline_at que genera registerSale: fin del día de Lima guardado en UTC.
    sql().prepare("UPDATE einvoice_documents SET deadline_at = '2026-11-17T04:59:59.999Z' WHERE id = ?").run(id)
    const deadline = Date.parse('2026-11-17T04:59:59.999Z')
    expect(einvoiceSummary(db(), 'branch', deadline - 1).overdue).toBe(0)
    expect(einvoiceSummary(db(), 'branch', deadline).overdue).toBe(0)
    expect(einvoiceSummary(db(), 'branch', deadline + 1).overdue).toBe(1)
  })
})
