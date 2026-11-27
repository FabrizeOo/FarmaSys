import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'
import { unzipSync, zipSync } from 'fflate'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { configuredProviders, processQueue, recoverInFlight } from '../../src/main/domains/einvoice/queue'
import { generateUbl, loadUblInput } from '../../src/main/domains/einvoice/sunat/ubl'
import { signedDigest } from '../../src/main/domains/einvoice/sunat/sign'
import { CAC, CBC, elements, parseXml, textOf } from '../../src/main/domains/einvoice/sunat/xml'
import { setSetting } from '../../src/main/services/settings'
import { openCashSession, registerSale, voidSale } from '../../src/main/domains/sales/service'
import { saleInputSchema, saleVoidApprovalPayload } from '../../src/shared/sales'
import { approve, AT, createProduct, expectStockMatchesLedger, lot, move, NOW, salesDb, session } from './helpers/catalog-db'

const SOAP = 'http://schemas.xmlsoap.org/soap/envelope/'
const when = NOW + 60_000
let certificate: string
beforeAll(() => {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '02'
  cert.validity.notBefore = new Date(Date.now() - 60_000)
  cert.validity.notAfter = new Date(Date.now() + 86_400_000)
  cert.setSubject([{ name: 'commonName', value: '20000000001' }])
  cert.setIssuer(cert.subject.attributes)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  certificate = forge.util.encode64(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, cert, 'clave')).getBytes())
})

function responseFor(body: string, code = '0', notes = ''): Response {
  const request = parseXml(body)
  const key = textOf(request, '*', 'fileName').replace(/\.zip$/, '')
  const id = key.split('-').slice(2).join('-')
  const cdr = `<ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2" xmlns:cbc="${CBC}" xmlns:cac="${CAC}">${notes}<cac:DocumentResponse><cac:Response><cbc:ResponseCode>${code}</cbc:ResponseCode><cbc:Description>Resultado</cbc:Description></cac:Response><cac:DocumentReference><cbc:ID>${id}</cbc:ID></cac:DocumentReference></cac:DocumentResponse></ApplicationResponse>`
  const zip = zipSync({ [`R-${key}.xml`]: Buffer.from(cdr) })
  return new Response(`<s:Envelope xmlns:s="${SOAP}"><s:Body><sendBillResponse><applicationResponse>${Buffer.from(zip).toString('base64')}</applicationResponse></sendBillResponse></s:Body></s:Envelope>`)
}
const fault = (code: string) => new Response(`<s:Envelope xmlns:s="${SOAP}"><s:Body><s:Fault><faultcode>${code}</faultcode><faultstring>Error</faultstring></s:Fault></s:Body></s:Envelope>`, { status: 500 })
interface DocumentRow { id: string; status: string; xml_path: string | null; cdr_path: string | null; hash: string | null; qr_text: string | null; attempts: number; last_error: string | null; accepted_at: string | null }

describe('SEE directo con SQLite, disco y SOAP controlado', () => {
  let f: Awaited<ReturnType<typeof salesDb>>
  let dataDir: string
  let productId: string
  let unitId: string
  const db = () => f.db
  const sql = () => db().$client
  const secrets = (key: string) => ({ sunat_certificado: certificate, sunat_certificado_clave: 'clave', sunat_clave_sol: 'moddatos' })[key] ?? null
  const provider = (fetcher: typeof fetch) => configuredProviders({ db: db(), dataDir, readSecret: secrets, fetch: fetcher })
  const state = (saleId: string) => sql().prepare('SELECT * FROM einvoice_documents WHERE sale_id = ?').get(saleId) as DocumentRow
  function issue(at = when) {
    return registerSale(db(), session(), saleInputSchema.parse({ opId: randomUUID(), docType: 'boleta', customerId: null, customer: null,
      lines: [{ productId, unitId, qtyUnits: 3, lineDiscountCents: 0 }], globalDiscountCents: 0,
      payments: [{ method: 'efectivo', amountCents: 300, receivedCents: 500, reference: null }],
      prescription: null, discountApprovalId: null, controlledApprovalId: null }), at)
  }
  beforeEach(async () => {
    f = await salesDb()
    dataDir = await mkdtemp(join(tmpdir(), 'farmasys-einvoice-'))
    productId = createProduct(db())
    unitId = (sql().prepare('SELECT id FROM product_units WHERE product_id = ?').get(productId) as { id: string }).id
    move(db(), productId, lot(db(), productId), 100, 500_000)
    for (const [key, value] of Object.entries({ ruc: '20000000001', razon_social: 'Farmacia de prueba', nombre_comercial: 'Botica prueba', direccion_fiscal: 'Av. Lima 123', sunat_modo: 'sunat_beta', sunat_usuario_sol: 'MODDATOS' })) setSetting(db(), key, value, null, AT)
    openCashSession(db(), session(), 0, NOW)
  })
  afterEach(async () => {
    if (f) { expectStockMatchesLedger(db()); f.close() }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  })

  it.each([['0', '', 'aceptado'], ['0', '<cbc:Note>Revise los datos</cbc:Note>', 'observado'], ['2335', '', 'rechazado']])('CDR %s %s persiste %s, XML, ZIP, DigestValue y QR', async (code, note, status) => {
    const saleId = issue()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => responseFor(String(init?.body), code, note))
    expect(await processQueue(db(), provider(fetcher), when)).toBe(1)
    const row = state(saleId)
    expect(row.status).toBe(status)
    const xml = await readFile(row.xml_path!, 'utf8')
    expect(signedDigest(xml)).toBe(row.hash)
    expect(row.xml_path).toBe(join(dataDir, 'comprobantes', 'beta', '20000000001-03-B001-1.xml'))
    expect(row.cdr_path).toBe(join(dataDir, 'comprobantes', 'beta', 'R-20000000001-03-B001-1.zip'))
    expect(Object.keys(unzipSync(await readFile(row.cdr_path!)))).toEqual(['R-20000000001-03-B001-1.xml'])
    expect(row.qr_text).toBe(`20000000001|03|B001|1|0.46|3.00|2026-11-13|-|-|${row.hash}|`)
    expect(await processQueue(db(), provider(fetcher), when + 86_400_000)).toBe(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('timeout conserva venta y XML; el reintento reutiliza los mismos bytes aunque cambie el emisor o el certificado', async () => {
    const saleId = issue()
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Tiempo de espera agotado')).mockImplementation(async (_url, init) => responseFor(String(init?.body)))
    await processQueue(db(), provider(fetcher), when)
    const first = state(saleId)
    expect(first.status).toBe('incierto')
    expect(first.hash).toBeTruthy()
    expect(sql().prepare('SELECT total_cents FROM sales WHERE id = ?').get(saleId)).toEqual({ total_cents: 300 })
    const bytes = await readFile(first.xml_path!)
    setSetting(db(), 'razon_social', 'Nuevo nombre')
    setSetting(db(), 'igv_rate_bp', 1000)
    const providers = configuredProviders({ db: db(), dataDir, readSecret: key => key === 'sunat_clave_sol' ? 'moddatos' : null, fetch: fetcher })
    await processQueue(db(), providers, when + 60_000)
    expect(state(saleId)).toMatchObject({ status: 'aceptado', hash: first.hash, attempts: 2 })
    expect(await readFile(first.xml_path!)).toEqual(bytes)
    const requests = fetcher.mock.calls.map(([, init]) => {
      const zip = Buffer.from(textOf(parseXml(String(init?.body)), '*', 'contentFile'), 'base64')
      return unzipSync(zip)['20000000001-03-B001-1.xml']
    })
    expect(requests[0]).toEqual(requests[1])
  })
  it.each(['soap:Client.1033', 'soap:Client.2335', 'soap:Client.0100', 'soap:Server.2335'])('fault %s y reintentos conservan la firma', async code => {
    const saleId = issue()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => fault(code))
    await processQueue(db(), provider(fetcher), when)
    expect(state(saleId)).toMatchObject({ status: code.endsWith('1033') ? 'aceptado' : code.includes('Client.2335') ? 'rechazado' : 'incierto', hash: expect.any(String), xml_path: expect.any(String) })
    if (code.endsWith('1033')) {
      await processQueue(db(), provider(fetcher), when + 86_400_000)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(state(saleId).cdr_path).toBeNull()
    }
  })
  it('CDR de excepción se archiva y se reintenta en lugar de cerrar el documento', async () => {
    const saleId = issue()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => responseFor(String(init?.body), '0100'))
    await processQueue(db(), provider(fetcher), when)
    expect(state(saleId)).toMatchObject({ status: 'incierto', cdr_path: expect.any(String), hash: expect.any(String) })
    fetcher.mockImplementation(async (_url, init) => responseFor(String(init?.body)))
    await processQueue(db(), provider(fetcher), when + 60_000)
    expect(state(saleId).status).toBe('aceptado')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('recupera CDR archivado tras cierre inesperado sin reenviar', async () => {
    const saleId = issue()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => responseFor(String(init?.body)))
    await processQueue(db(), provider(fetcher), when)
    sql().prepare("UPDATE einvoice_documents SET status = 'enviando' WHERE sale_id = ?").run(saleId)
    recoverInFlight(db())
    await processQueue(db(), provider(fetcher), when + 60_000)
    expect(state(saleId).status).toBe('aceptado')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('no regenera un XML extraviado después de enviarlo', async () => {
    const saleId = issue()
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('Sin conexión'))
    await processQueue(db(), provider(fetcher), when)
    await rm(state(saleId).xml_path!)
    await processQueue(db(), provider(fetcher), when + 60_000)
    expect(state(saleId)).toMatchObject({ status: 'incierto', last_error: expect.stringContaining('Recupere el archivo') })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('un XML firmado de otra venta nunca reemplaza la huella archivada ni se envía', async () => {
    const first = issue()
    const second = issue()
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('Sin conexión'))
    await processQueue(db(), provider(fetcher), when)
    const original = state(first)
    await writeFile(original.xml_path!, await readFile(state(second).xml_path!))
    await processQueue(db(), provider(fetcher), when + 60_000)
    expect(state(first)).toMatchObject({ status: 'incierto', hash: original.hash, last_error: expect.stringContaining('firma del XML archivado cambió') })
    // Solo reintenta el segundo; el primero se detiene antes de la red.
    expect(fetcher).toHaveBeenCalledTimes(3)
    // Incluso si el cierre ocurrió antes del checkpoint de la huella, se comprueba la identidad.
    sql().prepare('UPDATE einvoice_documents SET hash = NULL WHERE sale_id = ?').run(first)
    await processQueue(db(), provider(fetcher), when + 6 * 60_000)
    expect(state(first)).toMatchObject({ status: 'incierto', hash: null, last_error: expect.stringContaining('otro comprobante') })
  })
  it('la NC espera al original ante timeout y recién se envía al confirmar su aceptación', async () => {
    const saleId = issue()
    const reason = 'Devolución completa de la compra'
    const approvalId = await approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), session(), when)
    voidSale(db(), session(), { saleId, reason, approvalId }, when)
    const { credit_note_sale_id: ncId } = sql().prepare('SELECT credit_note_sale_id FROM sale_voids WHERE sale_id = ?').get(saleId) as { credit_note_sale_id: string }
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Sin respuesta')).mockImplementation(async (_url, init) => responseFor(String(init?.body)))
    expect(await processQueue(db(), provider(fetcher), when)).toBe(1)
    expect(state(saleId).status).toBe('incierto')
    expect(state(ncId)).toMatchObject({ status: 'pendiente', attempts: 0 })
    expect(await processQueue(db(), provider(fetcher), when + 59_999)).toBe(0)
    expect(await processQueue(db(), provider(fetcher), when + 60_000)).toBe(1)
    expect(await processQueue(db(), provider(fetcher), when + 60_001)).toBe(1)
    expect(state(ncId).status).toBe('aceptado')
    expect(fetcher.mock.calls.map(([, init]) => textOf(parseXml(String(init?.body)), '*', 'fileName'))).toEqual([
      '20000000001-03-B001-1.zip', '20000000001-03-B001-1.zip', '20000000001-07-BC01-1.zip'
    ])
  })
  it('sales.void genera NC real con snapshot original aunque cambien cliente e IGV', async () => {
    const saleId = issue()
    const reason = 'Devolución completa de la compra'
    const approvalId = await approve(db(), 'venta.anular', saleVoidApprovalPayload({ saleId, reason }), session(), when)
    voidSale(db(), session(), { saleId, reason, approvalId }, when)
    const row = sql().prepare('SELECT credit_note_sale_id FROM sale_voids WHERE sale_id = ?').get(saleId) as { credit_note_sale_id: string }
    setSetting(db(), 'igv_rate_bp', 1000)
    const input = loadUblInput(db(), row.credit_note_sale_id)
    expect(input.reference?.id).toBe(saleId)
    expect(input.sale.igvRateBp).toBe(1800)
    expect(input.payments).toEqual([])
    const xml = parseXml(generateUbl(input))
    expect(xml.documentElement?.localName).toBe('CreditNote')
    expect(textOf(xml, CBC, 'PayableAmount')).toBe('3.00')
    expect(textOf(elements(xml, CAC, 'InvoiceDocumentReference')[0]!, CBC, 'ID')).toBe('B001-1')
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => responseFor(String(init?.body)))
    expect(await processQueue(db(), provider(fetcher), when)).toBe(1)
    expect(await processQueue(db(), provider(fetcher), when + 1)).toBe(1)
    expect(state(row.credit_note_sale_id)).toMatchObject({ status: 'aceptado', xml_path: expect.stringContaining('20000000001-07-BC01-1.xml') })
  })

  it.skipIf(process.env['FARMASYS_SUNAT_BETA'] !== '1')('opcional: envío único contra SUNAT beta con MODDATOS', async ctx => {
    // La clave solicitada para esta prueba es moddatos; algunas guías de SUNAT la publican en mayúsculas.
    // Si cambia el servicio se hace visible el rechazo, sin ocultarlo como ausencia de internet.
    const saleId = issue(Date.now())
    let networkFailure = false
    const fetcher: typeof fetch = async (url, init) => {
      try { return await fetch(url, init) } catch (error) {
        if (error instanceof TypeError || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))) networkFailure = true
        throw error
      }
    }
    await processQueue(db(), provider(fetcher))
    if (networkFailure) ctx.skip()
    expect(['aceptado', 'observado']).toContain(state(saleId).status)
    expect(state(saleId)).toMatchObject({ hash: expect.any(String) })
    expect(state(saleId).cdr_path !== null || state(saleId).last_error?.includes('1033')).toBe(true)
  }, 45_000)
})
