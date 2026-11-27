import { beforeAll, describe, expect, it, vi } from 'vitest'
import forge from 'node-forge'
import { SignedXml } from 'xml-crypto'
import { unzipSync, zipSync } from 'fflate'
import { generateUbl, amountInWords, documentKey, type UblInput } from '../../src/main/domains/einvoice/sunat/ubl'
import { signUbl, signedDigest } from '../../src/main/domains/einvoice/sunat/sign'
import { classifyResponse, parseCdrXml, parseCdrZip } from '../../src/main/domains/einvoice/sunat/cdr'
import { parseSoapResponse, sendBill, soapEnvelope, SUNAT_ENDPOINTS, zipBill } from '../../src/main/domains/einvoice/sunat/soap'
import { CAC, CBC, DS, elements, parseXml, textOf } from '../../src/main/domains/einvoice/sunat/xml'

function fixture(type: 'boleta' | 'factura' | 'nota_credito' = 'boleta'): UblInput {
  const common = { id: 'sale', branchId: 'branch', createdAt: '2026-11-26', updatedAt: '2026-11-26', deletedAt: null, syncedAt: null }
  const sale: UblInput['sale'] = { ...common, terminalId: 'pc', cashSessionId: 'cash', docType: type, series: type === 'boleta' ? 'B001' : 'F001', number: 1,
    issuedAt: '2026-11-26T15:00:00Z', issueDate: '2026-11-26', customerId: null, customerDocType: 'RUC', customerDocNumber: '20100070970',
    customerName: 'Cliente & asociados', customerAddress: 'Calle <principal>', currency: 'PEN', grossCents: 203, discountCents: 3,
    opGravadasCents: 86, opExoneradasCents: 50, opInafectasCents: 49, igvCents: 15, totalCents: 200,
    igvRateBp: 1800, paidCents: type === 'nota_credito' ? 0 : 200, changeCents: 0, userId: 'owner', refSaleId: null,
    creditNoteReasonCode: null, creditNoteReason: null, approvalId: null, opId: null }
  const items: UblInput['items'] = [
    ['10', 86, 15, 101], ['20', 50, 0, 50], ['30', 49, 0, 49]
  ].map(([code, base, tax, total], index) => ({ ...common, id: `item${index}`, saleId: 'sale', lineNo: index + 1,
    productId: `product${index}`, unitId: 'u', productName: 'Tableta <A> & "B"', unitName: 'tableta', unitFactor: 1,
    qtyUnits: 3, qtyBase: 3, unitPriceCents: 34, lineDiscountCents: 1, globalDiscountCents: 0,
    baseCents: base as number, igvCents: tax as number, totalCents: total as number, taxAffectation: ['gravado', 'exonerado', 'inafecto'][index]!,
    sunatAffectationCode: code as string, igvRateBp: 1800, saleCondition: 'libre' }))
  return { sale, items, issuer: { ruc: '20000000001', businessName: 'Farmacia & Salud', tradeName: 'Botica', address: 'Av. Prueba 123' }, reference: null,
    payments: [{ ...common, id: 'pay', saleId: 'sale', method: 'efectivo', amountCents: 200, receivedCents: 300, reference: null }] }
}

describe('SUNAT UBL 2.1 y dinero exacto', () => {
  it.each(['boleta', 'factura'] as const)('%s: estructura, leyenda, afectaciones y totales al céntimo', type => {
    const input = fixture(type)
    const dom = parseXml(generateUbl(input))
    expect(dom.documentElement?.namespaceURI).toBe('urn:oasis:names:specification:ubl:schema:xsd:Invoice-2')
    expect(textOf(dom, CBC, 'UBLVersionID')).toBe('2.1')
    expect(textOf(dom, CBC, 'InvoiceTypeCode')).toBe(type === 'boleta' ? '03' : '01')
    expect(elements(dom, CBC, 'Note')[0]?.getAttribute('languageLocaleID')).toBe('1000')
    expect(textOf(dom, CBC, 'Note')).toBe('DOS CON 00/100 SOLES')
    const total = elements(dom, CAC, 'LegalMonetaryTotal')[0]!
    expect(textOf(total, CBC, 'LineExtensionAmount')).toBe('1.85')
    expect(textOf(total, CBC, 'PayableAmount')).toBe('2.00')
    const lines = elements(dom, CAC, 'InvoiceLine')
    expect(lines).toHaveLength(3)
    expect(lines.map(l => textOf(l, CBC, 'TaxExemptionReasonCode'))).toEqual(['10', '20', '30'])
    expect(lines.map(l => textOf(l, CBC, 'LineExtensionAmount'))).toEqual(['0.86', '0.50', '0.49'])
    expect(lines.map(l => textOf(l, CBC, 'TaxAmount'))).toEqual(['0.15', '0.00', '0.00'])
    expect(lines.map(l => textOf(l, CBC, 'Percent'))).toEqual(['18.00', '0.00', '0.00'])
    expect(textOf(dom, CBC, 'Description')).toBe('Tableta <A> & "B"')
    // Los precios unitarios permiten 10 decimales; todos los totales tienen exactamente dos.
    expect(textOf(elements(lines[0]!, CAC, 'Price')[0]!, CBC, 'PriceAmount')).toBe('0.2866666667')
    const cents = (s: string) => BigInt(s.replace('.', ''))
    expect(lines.reduce((sum, l) => sum + cents(textOf(l, CBC, 'LineExtensionAmount')) + cents(textOf(l, CBC, 'TaxAmount')), 0n)).toBe(200n)
  })
  it('nota de crédito usa CreditNote, motivo 01 y referencia de boleta', () => {
    const input = fixture('nota_credito')
    input.reference = fixture().sale
    input.sale.series = 'BC01'
    input.sale.refSaleId = input.reference.id
    input.sale.creditNoteReasonCode = '01'
    input.sale.creditNoteReason = 'Anulación & devolución'
    const dom = parseXml(generateUbl(input))
    expect(dom.documentElement?.localName).toBe('CreditNote')
    expect(elements(dom, CAC, 'CreditNoteLine')).toHaveLength(3)
    expect(elements(dom, CBC, 'CreditedQuantity')).toHaveLength(3)
    const ref = elements(dom, CAC, 'InvoiceDocumentReference')[0]!
    expect(textOf(ref, CBC, 'ID')).toBe('B001-1')
    expect(textOf(ref, CBC, 'DocumentTypeCode')).toBe('03')
    expect(textOf(dom, CBC, 'ResponseCode')).toBe('01')
    expect(textOf(dom, CBC, 'PayableAmount')).toBe('2.00')
    expect(documentKey(input)).toBe('20000000001-07-BC01-1')
  })
  it('conserva tasa configurable del snapshot y detecta pagos o totales adulterados', () => {
    const input = fixture()
    input.items[0]!.igvRateBp = 1750
    expect(generateUbl(input)).toContain('<cbc:Percent>17.50</cbc:Percent>')
    input.sale.totalCents++
    expect(() => generateUbl(input)).toThrow('totales')
    input.sale.totalCents--
    input.payments[0]!.amountCents--
    expect(() => generateUbl(input)).toThrow('pagos')
    input.payments[0]!.amountCents++
    input.items[0]!.baseCents++
    expect(() => generateUbl(input)).toThrow('no cuadran')
  })
  it.each([[0, 'CERO CON 00/100 SOLES'], [101, 'UN CON 01/100 SOLES'], [123456, 'MIL DOSCIENTOS TREINTA Y CUATRO CON 56/100 SOLES'], [2100000, 'VEINTIÚN MIL CON 00/100 SOLES'], [100000000, 'UN MILLÓN CON 00/100 SOLES']])('leyenda %i', (n, expected) => expect(amountInWords(n as number)).toBe(expected))
  it('rechaza nombres de archivo inseguros y NC sin referencia', () => {
    const input = fixture()
    input.sale.series = '../x'
    expect(() => documentKey(input)).toThrow()
    expect(() => generateUbl(fixture('nota_credito'))).toThrow('original')
  })
})

describe('firma XML-DSig con PFX autofirmado', () => {
  let pfx: string
  let certificate: string
  beforeAll(() => {
    const keys = forge.pki.rsa.generateKeyPair(2048)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = '01'
    cert.validity.notBefore = new Date(Date.now() - 60_000)
    cert.validity.notAfter = new Date(Date.now() + 86_400_000)
    cert.setSubject([{ name: 'commonName', value: 'Prueba FarmaSys' }])
    cert.setIssuer(cert.subject.attributes)
    cert.sign(keys.privateKey, forge.md.sha256.create())
    certificate = forge.pki.certificateToPem(cert)
    pfx = forge.util.encode64(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, cert, 'clave')).getBytes())
  })
  it('verifica contra el certificado conocido, firma todo el XML y detecta alteración', () => {
    const signed = signUbl(generateUbl(fixture()), pfx, 'clave')
    const dom = parseXml(signed.xml)
    const sig = elements(dom, DS, 'Signature')[0]!
    expect(sig.parentNode?.localName).toBe('ExtensionContent')
    const verifier = new SignedXml({ publicCert: certificate, getCertFromKeyInfo: () => null })
    verifier.loadSignature(sig)
    expect(verifier.checkSignature(signed.xml)).toBe(true)
    expect(signed.hash).toBe(textOf(dom, DS, 'DigestValue'))
    expect(signedDigest(signed.xml)).toBe(signed.hash)
    expect(elements(dom, DS, 'Reference')[0]?.getAttribute('URI')).toBe('')
    expect(elements(dom, DS, 'CanonicalizationMethod')[0]?.getAttribute('Algorithm')).toBe('http://www.w3.org/TR/2001/REC-xml-c14n-20010315')
    expect(() => signedDigest(signed.xml.replace('2.00', '2.01'))).toThrow()
    expect(signed.xml).not.toContain('PRIVATE KEY')
  })
  it('error entendible si la clave del PFX es incorrecta', () => expect(() => signUbl(generateUbl(fixture()), pfx, 'otra')).toThrow('Revise su clave'))
})

function cdrXml(code = '0', notes = ''): string {
  return `<ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2" xmlns:cbc="${CBC}" xmlns:cac="${CAC}">${notes}<cac:DocumentResponse><cac:Response><cbc:ResponseCode>${code}</cbc:ResponseCode><cbc:Description>Resultado</cbc:Description></cac:Response><cac:DocumentReference><cbc:ID>B001-1</cbc:ID></cac:DocumentReference></cac:DocumentResponse></ApplicationResponse>`
}
describe('CDR, ZIP y SOAP sin conexión', () => {
  it('CDR aceptado, observado, rechazado y excepción reintentable', () => {
    expect(parseCdrXml(cdrXml())).toMatchObject({ status: 'aceptado', code: '0' })
    expect(parseCdrXml(cdrXml('0', '<cbc:Note>Observación</cbc:Note>'))).toMatchObject({ status: 'observado', message: 'Resultado | Observación' })
    expect(parseCdrXml(cdrXml('2335'))).toMatchObject({ status: 'rechazado' })
    for (const code of ['0100', '0999', '1999', '4000', 'abc', '']) expect(() => parseCdrXml(cdrXml(code))).toThrow()
    expect(classifyResponse('3999', 'Rechazo').status).toBe('rechazado')
  })
  it('ZIP contiene un único XML con el nombre exacto y CDR corresponde al comprobante', () => {
    const key = '20000000001-03-B001-1'
    const xml = generateUbl(fixture())
    const bill = zipBill(key, xml)
    expect(bill.fileName).toBe(`${key}.zip`)
    const files = unzipSync(bill.zip)
    expect(Object.keys(files)).toEqual([`${key}.xml`])
    expect(Buffer.from(files[`${key}.xml`]!).toString()).toBe(xml)
    expect(parseCdrZip(zipSync({ [`R-${key}.xml`]: Buffer.from(cdrXml()) }), key).status).toBe('aceptado')
    expect(() => parseCdrZip(zipSync({ [`R-${key}.xml`]: Buffer.from(cdrXml().replace('B001-1', 'B001-2')) }), key)).toThrow('otro comprobante')
    expect(() => parseCdrZip(zipSync({ 'otro.xml': Buffer.from(cdrXml()) }), key)).toThrow()
  })
  it('rechaza DTD, XML malformado y respuesta sin CDR', () => {
    expect(() => parseCdrXml('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///secret">]><x/>')).toThrow('declaraciones')
    expect(() => parseCdrXml('<x>')).toThrow()
    expect(() => parseSoapResponse('<html>Servicio caído</html>')).toThrow()
  })
  const fault = (code: string, message = 'Error') => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>${code}</faultcode><faultstring>${message}</faultstring></s:Fault></s:Body></s:Envelope>`
  it('SOAP: duplicado 1033, rechazo, excepción y caída de servidor', () => {
    expect(parseSoapResponse(fault('soap:Client.1033'))).toEqual({ kind: 'duplicate' })
    expect(parseSoapResponse(fault('soap:Client.2335'))).toMatchObject({ kind: 'rejected' })
    expect(() => parseSoapResponse(fault('soap:Client.0100'))).toThrow('0100')
    expect(() => parseSoapResponse(fault('soap:Server.2335'))).toThrow('temporalmente')
    expect(() => parseSoapResponse(fault('soap:Client.9999'))).toThrow()
  })
  it('WS-Security escapa credenciales y usa endpoint beta, timeout y SOAPAction', async () => {
    const body = soapEnvelope('20000000001', 'MODDATOS', 'a<&', 'archivo.zip', Buffer.from('zip'))
    expect(body).toContain('<wsse:Username>20000000001MODDATOS</wsse:Username>')
    expect(body).toContain('a&lt;&amp;')
    const zip = zipSync({ 'x.xml': Buffer.from(cdrXml()) })
    const response = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><applicationResponse>${Buffer.from(zip).toString('base64')}</applicationResponse></s:Body></s:Envelope>`
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(response))
    expect(await sendBill('beta', body, fetcher)).toEqual({ kind: 'cdr', zip: Buffer.from(zip) })
    expect(fetcher).toHaveBeenCalledWith(SUNAT_ENDPOINTS.beta, expect.objectContaining({ method: 'POST', body, redirect: 'error', signal: expect.any(AbortSignal) }))
    fetcher.mockResolvedValueOnce(new Response(fault('soap:Client.1033'), { status: 500 }))
    expect(await sendBill('produccion', body, fetcher)).toEqual({ kind: 'duplicate' })
    fetcher.mockResolvedValueOnce(new Response('Caído', { status: 503 }))
    await expect(sendBill('beta', body, fetcher)).rejects.toThrow('temporalmente')
  })
})
