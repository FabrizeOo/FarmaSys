import { eq, and, isNull, asc } from 'drizzle-orm'
import type { Db } from '../../../db/client'
import { sales, saleItems, salePayments, saleVoids } from '../../../db/schema/sales'
import { getSetting } from '../../../services/settings'
import { assertCents, sumCents, toDecimalString } from '@shared/money'
import { SUNAT_CUSTOMER_DOC_CODE, type CustomerDocType } from '@shared/sales'
import { CAC, CBC, DS, elements, escapeXml as x, parseXml, textOf } from './xml'

export const DOC_CODES = { factura: '01', boleta: '03', nota_credito: '07' } as const
export interface Issuer { ruc: string; businessName: string; tradeName: string; address: string }
export interface UblInput {
  sale: typeof sales.$inferSelect
  items: (typeof saleItems.$inferSelect)[]
  payments: (typeof salePayments.$inferSelect)[]
  issuer: Issuer
  reference: typeof sales.$inferSelect | null
}

/** Los datos fiscales del cliente, importes e IGV provienen del snapshot, nunca del maestro actual. */
export function loadUblInput(db: Db, saleId: string): UblInput {
  const sale = db.select().from(sales).where(and(eq(sales.id, saleId), isNull(sales.deletedAt))).get()
  if (!sale) throw new Error('No se encontró la venta para emitir el comprobante.')
  const voidRow = db.select().from(saleVoids).where(eq(saleVoids.creditNoteSaleId, saleId)).get()
  const refId = sale.refSaleId ?? voidRow?.saleId
  const reference = refId ? db.select().from(sales).where(eq(sales.id, refId)).get() ?? null : null
  return {
    sale,
    items: db.select().from(saleItems).where(and(eq(saleItems.saleId, saleId), isNull(saleItems.deletedAt))).orderBy(asc(saleItems.lineNo)).all(),
    payments: db.select().from(salePayments).where(and(eq(salePayments.saleId, saleId), isNull(salePayments.deletedAt))).all(),
    reference,
    issuer: {
      ruc: getSetting(db, 'ruc', ''), businessName: getSetting(db, 'razon_social', ''),
      tradeName: getSetting(db, 'nombre_comercial', '') ?? '', address: getSetting(db, 'direccion_fiscal', '')
    }
  }
}

const small = ['CERO', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE']
function words(n: number): string {
  if (n < 30) return small[n]!
  if (n < 100) return ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'][Math.floor(n / 10)]! + (n % 10 ? ` Y ${words(n % 10)}` : '')
  if (n === 100) return 'CIEN'
  if (n < 1000) return ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'][Math.floor(n / 100)]! + (n % 100 ? ` ${words(n % 100)}` : '')
  if (n < 1_000_000) return (n < 2000 ? 'MIL' : `${apocope(words(Math.floor(n / 1000)))} MIL`) + (n % 1000 ? ` ${words(n % 1000)}` : '')
  if (n < 1_000_000_000) return (n < 2_000_000 ? 'UN MILLÓN' : `${apocope(words(Math.floor(n / 1_000_000)))} MILLONES`) + (n % 1_000_000 ? ` ${words(n % 1_000_000)}` : '')
  throw new Error('El importe supera el límite de emisión de esta versión.')
}
function apocope(s: string): string { return s.replace(/VEINTIUNO$/, 'VEINTIÚN').replace(/UNO$/, 'UN') }
export function amountInWords(cents: number): string {
  assertCents(cents)
  if (cents < 0) throw new Error('El importe del comprobante debe ser positivo.')
  return `${apocope(words(Math.floor(cents / 100)))} CON ${String(cents % 100).padStart(2, '0')}/100 SOLES`
}

/** Precios unitarios netos con 10 decimales: la base redondeada por cantidad conserva cada céntimo. */
function unitPrice(cents: number, qty: number): string {
  const scale = 100_000_000n
  const q = BigInt(qty)
  const value = (BigInt(cents) * scale + q / 2n) / q
  return `${value / 10_000_000_000n}.${String(value % 10_000_000_000n).padStart(10, '0')}`
}
const money = (tag: string, cents: number) => `<cbc:${tag} currencyID="PEN">${toDecimalString(cents)}</cbc:${tag}>`
const schemes = { '10': ['1000', 'IGV', 'VAT'], '20': ['9997', 'EXO', 'VAT'], '30': ['9998', 'INA', 'FRE'] } as const
function taxCategory(code: keyof typeof schemes, rate: number, line: boolean): string {
  const [id, name, type] = schemes[code]
  return `<cac:TaxCategory>${line ? `<cbc:Percent>${toDecimalString(rate)}</cbc:Percent><cbc:TaxExemptionReasonCode>${code}</cbc:TaxExemptionReasonCode>` : ''}<cac:TaxScheme><cbc:ID>${id}</cbc:ID><cbc:Name>${name}</cbc:Name><cbc:TaxTypeCode>${type}</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory>`
}

export function documentKey(input: UblInput): string {
  const { sale: s, issuer } = input
  if (!(s.docType in DOC_CODES)) throw new Error('Este tipo de comprobante no se envía a SUNAT.')
  const code = DOC_CODES[s.docType as keyof typeof DOC_CODES]
  const key = `${issuer.ruc}-${code}-${s.series}-${s.number}`
  if (!/^\d{11}-(01|03|07)-[BF][A-Z0-9]{3}-[1-9]\d{0,7}$/.test(key)) throw new Error('Revise el RUC, la serie y el número del comprobante.')
  return key
}

export function qrFor(input: UblInput, hash: string): string {
  const { sale: s, issuer } = input
  return [issuer.ruc, DOC_CODES[s.docType as keyof typeof DOC_CODES], s.series, String(s.number), toDecimalString(s.igvCents),
    toDecimalString(s.totalCents), s.issueDate, s.customerDocType ? SUNAT_CUSTOMER_DOC_CODE[s.customerDocType as CustomerDocType] : '-',
    s.customerDocNumber || '-', hash].join('|') + '|'
}

export function assertArchivedDocument(xml: string, input: UblInput): void {
  const dom = parseXml(xml)
  const root = dom.documentElement
  const { sale: s, issuer } = input
  const nc = s.docType === 'nota_credito'
  const supplier = elements(dom, CAC, 'AccountingSupplierParty')[0]
  const total = elements(dom, CAC, 'LegalMonetaryTotal')[0]
  if (!root || root.localName !== (nc ? 'CreditNote' : 'Invoice') ||
    textOf(dom, CBC, 'ID') !== `${s.series}-${s.number}` || textOf(dom, CBC, 'IssueDate') !== s.issueDate ||
    (!nc && textOf(dom, CBC, 'InvoiceTypeCode') !== DOC_CODES[s.docType as keyof typeof DOC_CODES]) ||
    !supplier || textOf(supplier, CBC, 'ID') !== issuer.ruc || !total ||
    textOf(total, CBC, 'PayableAmount') !== toDecimalString(s.totalCents) || textOf(dom, CBC, 'TaxAmount') !== toDecimalString(s.igvCents)) {
    throw new Error('El XML archivado corresponde a otro comprobante o tiene importes diferentes. Recupere el archivo correcto.')
  }
}

export function generateUbl(input: UblInput): string {
  const { sale: s, items, issuer, reference: ref } = input
  documentKey(input)
  if (!issuer.businessName || !issuer.address) throw new Error('Complete la razón social y la dirección fiscal de la farmacia.')
  if (s.currency !== 'PEN' || !items.length) throw new Error('Revise la moneda y los productos del comprobante.')
  const nc = s.docType === 'nota_credito'
  if (nc && (!ref || !['boleta', 'factura'].includes(ref.docType) || ref.branchId !== s.branchId || ref.currency !== s.currency || !s.creditNoteReasonCode || !s.creditNoteReason || !s.series.startsWith(ref.series[0]!))) throw new Error('La nota de crédito necesita el comprobante original y su motivo.')
  if (s.docType === 'factura' && (s.customerDocType !== 'RUC' || !/^\d{11}$/.test(s.customerDocNumber ?? '') || !s.customerName || !s.customerAddress)) throw new Error('La factura necesita RUC, razón social y dirección del cliente.')
  for (const i of items) {
    if (!['10', '20', '30'].includes(i.sunatAffectationCode) || !Number.isSafeInteger(i.qtyUnits) || i.qtyUnits <= 0) throw new Error('Revise la cantidad y la afectación IGV de los productos.')
    for (const v of [i.baseCents, i.igvCents, i.totalCents, i.igvRateBp]) if (assertCents(v) < 0) throw new Error('Los importes del comprobante no pueden ser negativos.')
    if (sumCents([i.baseCents, i.igvCents]) !== i.totalCents || (i.sunatAffectationCode !== '10' && i.igvCents !== 0)) throw new Error('Los importes e impuestos del producto no cuadran.')
  }
  const bases = ['10', '20', '30'].map(code => sumCents(items.filter(i => i.sunatAffectationCode === code).map(i => i.baseCents)))
  if (sumCents(items.map(i => i.totalCents)) !== s.totalCents || sumCents(items.map(i => i.igvCents)) !== s.igvCents || bases[0] !== s.opGravadasCents || bases[1] !== s.opExoneradasCents || bases[2] !== s.opInafectasCents) throw new Error('Los totales del comprobante no cuadran con la venta guardada.')
  if (!nc && sumCents(input.payments.map(p => p.amountCents)) !== s.totalCents) throw new Error('Los pagos no cuadran con el total de la venta.')
  const root = nc ? 'CreditNote' : 'Invoice'
  const id = `${s.series}-${s.number}`
  const customerCode = SUNAT_CUSTOMER_DOC_CODE[s.customerDocType as CustomerDocType] ?? '0'
  const identity = (number: string, code: string) => `<cac:PartyIdentification><cbc:ID schemeID="${code}" schemeName="Documento de Identidad" schemeAgencyName="PE:SUNAT" schemeURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo06">${x(number)}</cbc:ID></cac:PartyIdentification>`
  const address = (value: string, establishment = false) => `<cac:RegistrationAddress>${establishment ? '<cbc:AddressTypeCode>0000</cbc:AddressTypeCode>' : ''}<cac:AddressLine><cbc:Line>${x(value)}</cbc:Line></cac:AddressLine><cac:Country><cbc:IdentificationCode>PE</cbc:IdentificationCode></cac:Country></cac:RegistrationAddress>`
  const headerTax = (Object.keys(schemes) as (keyof typeof schemes)[]).filter(code => items.some(i => i.sunatAffectationCode === code)).map(code => {
    const group = items.filter(i => i.sunatAffectationCode === code)
    return `<cac:TaxSubtotal>${money('TaxableAmount', sumCents(group.map(i => i.baseCents)))}${money('TaxAmount', sumCents(group.map(i => i.igvCents)))}${taxCategory(code, 0, false)}</cac:TaxSubtotal>`
  }).join('')
  const lineXml = items.map(i => {
    const tag = nc ? 'CreditNoteLine' : 'InvoiceLine'
    const qtyTag = nc ? 'CreditedQuantity' : 'InvoicedQuantity'
    const code = i.sunatAffectationCode as keyof typeof schemes
    return `<cac:${tag}><cbc:ID>${i.lineNo}</cbc:ID><cbc:${qtyTag} unitCode="NIU">${i.qtyUnits}</cbc:${qtyTag}>${money('LineExtensionAmount', i.baseCents)}<cac:PricingReference><cac:AlternativeConditionPrice><cbc:PriceAmount currencyID="PEN">${unitPrice(i.totalCents, i.qtyUnits)}</cbc:PriceAmount><cbc:PriceTypeCode>01</cbc:PriceTypeCode></cac:AlternativeConditionPrice></cac:PricingReference><cac:TaxTotal>${money('TaxAmount', i.igvCents)}<cac:TaxSubtotal>${money('TaxableAmount', i.baseCents)}${money('TaxAmount', i.igvCents)}${taxCategory(code, code === '10' ? i.igvRateBp : 0, true)}</cac:TaxSubtotal></cac:TaxTotal><cac:Item><cbc:Description>${x(i.productName)}</cbc:Description><cac:SellersItemIdentification><cbc:ID>${x(i.productId)}</cbc:ID></cac:SellersItemIdentification></cac:Item><cac:Price><cbc:PriceAmount currencyID="PEN">${unitPrice(i.baseCents, i.qtyUnits)}</cbc:PriceAmount></cac:Price></cac:${tag}>`
  }).join('')
  const totalTag = 'LegalMonetaryTotal'
  return `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="${CAC}" xmlns:cbc="${CBC}" xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2" xmlns:ds="${DS}"><ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent/></ext:UBLExtension></ext:UBLExtensions><cbc:UBLVersionID>2.1</cbc:UBLVersionID><cbc:CustomizationID>2.0</cbc:CustomizationID><cbc:ID>${id}</cbc:ID><cbc:IssueDate>${x(s.issueDate)}</cbc:IssueDate>${nc ? '' : `<cbc:InvoiceTypeCode listID="0101" listAgencyName="PE:SUNAT" listName="Tipo de Documento" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo01">${DOC_CODES[s.docType as keyof typeof DOC_CODES]}</cbc:InvoiceTypeCode>`}<cbc:Note languageLocaleID="1000">${amountInWords(s.totalCents)}</cbc:Note><cbc:DocumentCurrencyCode>PEN</cbc:DocumentCurrencyCode>${nc && ref ? `<cac:DiscrepancyResponse><cbc:ReferenceID>${x(ref.series)}-${ref.number}</cbc:ReferenceID><cbc:ResponseCode>${x(s.creditNoteReasonCode!)}</cbc:ResponseCode><cbc:Description>${x(s.creditNoteReason!)}</cbc:Description></cac:DiscrepancyResponse><cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${x(ref.series)}-${ref.number}</cbc:ID><cbc:DocumentTypeCode>${DOC_CODES[ref.docType as 'boleta' | 'factura']}</cbc:DocumentTypeCode></cac:InvoiceDocumentReference></cac:BillingReference>` : ''}<cac:Signature><cbc:ID>FarmaSys</cbc:ID><cac:SignatoryParty>${identity(issuer.ruc, '6')}<cac:PartyName><cbc:Name>${x(issuer.businessName)}</cbc:Name></cac:PartyName></cac:SignatoryParty><cac:DigitalSignatureAttachment><cac:ExternalReference><cbc:URI>#FarmaSys</cbc:URI></cac:ExternalReference></cac:DigitalSignatureAttachment></cac:Signature><cac:AccountingSupplierParty><cac:Party>${identity(issuer.ruc, '6')}<cac:PartyName><cbc:Name>${x(issuer.tradeName || issuer.businessName)}</cbc:Name></cac:PartyName><cac:PartyLegalEntity><cbc:RegistrationName>${x(issuer.businessName)}</cbc:RegistrationName>${address(issuer.address, true)}</cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cac:Party>${identity(s.customerDocNumber || '-', customerCode)}<cac:PartyLegalEntity><cbc:RegistrationName>${x(s.customerName || 'CLIENTE VARIOS')}</cbc:RegistrationName>${s.customerAddress ? address(s.customerAddress) : ''}</cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>${s.docType === 'factura' ? '<cac:PaymentTerms><cbc:ID>FormaPago</cbc:ID><cbc:PaymentMeansID>Contado</cbc:PaymentMeansID></cac:PaymentTerms>' : ''}<cac:TaxTotal>${money('TaxAmount', s.igvCents)}${headerTax}</cac:TaxTotal><cac:${totalTag}>${money('LineExtensionAmount', sumCents(bases))}${money('TaxInclusiveAmount', s.totalCents)}${money('PayableAmount', s.totalCents)}</cac:${totalTag}>${lineXml}</${root}>`
}
