import { zipSync } from 'fflate'
import { elements, escapeXml as x, parseXml, textOf } from './xml'
import { classifyResponse } from './cdr'

export const SUNAT_ENDPOINTS = {
  beta: 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService',
  produccion: 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService'
} as const
const SOAP = 'http://schemas.xmlsoap.org/soap/envelope/'
const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd'
export type SoapResult = { kind: 'cdr'; zip: Buffer } | { kind: 'duplicate' } | { kind: 'rejected'; message: string }
export type Fetch = typeof globalThis.fetch

export function zipBill(docKey: string, xml: string): { fileName: string; zip: Buffer } {
  if (!/^\d{11}-(01|03|07)-[BF][A-Z0-9]{3}-[1-9]\d{0,7}$/.test(docKey)) throw new Error('El nombre del comprobante no es válido.')
  return { fileName: `${docKey}.zip`, zip: Buffer.from(zipSync({ [`${docKey}.xml`]: Buffer.from(xml, 'utf8') })) }
}

export function soapEnvelope(ruc: string, user: string, password: string, fileName: string, zip: Buffer): string {
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="${SOAP}" xmlns:ser="http://service.sunat.gob.pe" xmlns:wsse="${WSSE}"><soapenv:Header><wsse:Security soapenv:mustUnderstand="1"><wsse:UsernameToken><wsse:Username>${x(ruc + user)}</wsse:Username><wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">${x(password)}</wsse:Password></wsse:UsernameToken></wsse:Security></soapenv:Header><soapenv:Body><ser:sendBill><fileName>${x(fileName)}</fileName><contentFile>${zip.toString('base64')}</contentFile></ser:sendBill></soapenv:Body></soapenv:Envelope>`
}

export function parseSoapResponse(xml: string): SoapResult {
  const doc = parseXml(xml)
  const fault = elements(doc, SOAP, 'Fault')[0]
  if (fault) {
    // SOAP 1.1 usa hijos sin namespace; algunos servidores heredan el namespace del sobre.
    const code = textOf(fault, '*', 'faultcode')
    const description = textOf(fault, '*', 'faultstring')
    if (/server|receiver/i.test(code)) throw new Error('SUNAT no está disponible temporalmente. Se reintentará el envío.')
    const match = /(?:^|[\s:.-])(\d{4})(?=$|[\s:.-])/.exec(code) ?? /^\s*(\d{4})\b/.exec(description)
    const number = match?.[1]
    if (number === '1033') return { kind: 'duplicate' }
    if (number && Number(number) >= 2000 && Number(number) <= 3999) {
      const result = classifyResponse(number, description)
      return { kind: 'rejected', message: result.message! }
    }
    // No persistir el sobre, credenciales ni posibles datos devueltos por un proxy.
    throw new Error(`SUNAT ${number ?? 'sin código'}: no se confirmó el envío. Revise la configuración y se reintentará.`)
  }
  if (doc.documentElement?.namespaceURI !== SOAP || !elements(doc, SOAP, 'Body').length) throw new Error('SUNAT devolvió una respuesta inesperada. Se reintentará.')
  const value = textOf(elements(doc, SOAP, 'Body')[0]!, '*', 'applicationResponse').replace(/\s/g, '')
  if (!value || value.length > 7_000_000 || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('SUNAT no devolvió una constancia de recepción válida.')
  return { kind: 'cdr', zip: Buffer.from(value, 'base64') }
}

export async function sendBill(environment: keyof typeof SUNAT_ENDPOINTS, envelope: string, fetcher: Fetch = globalThis.fetch): Promise<SoapResult> {
  const response = await fetcher(SUNAT_ENDPOINTS[environment], { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '"urn:sendBill"' }, body: envelope, signal: AbortSignal.timeout(30_000), redirect: 'error' })
  if (!response.body) throw new Error('SUNAT no devolvió una respuesta. Se reintentará.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.length
      if (length > 8_000_000) { await reader.cancel(); throw new Error('La respuesta de SUNAT supera el tamaño permitido.') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const xml = Buffer.concat(chunks).toString('utf8')
  // Los faults SOAP suelen llegar con HTTP 500; se deben leer antes de clasificar el HTTP.
  if (response.status >= 500 && !/<(?:[\w.-]+:)?Fault\b/.test(xml)) throw new Error('SUNAT no está disponible temporalmente. Se reintentará.')
  const result = parseSoapResponse(xml)
  if (!response.ok && result.kind === 'cdr') throw new Error('SUNAT no confirmó correctamente el envío. Se reintentará.')
  return result
}
