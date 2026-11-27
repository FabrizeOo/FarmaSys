import { unzipSync } from 'fflate'
import { CAC, CBC, elements, parseXml, textOf } from './xml'

export interface CdrResult { status: 'aceptado' | 'observado' | 'rechazado'; message: string | null; code: string }
export function classifyResponse(code: string, description: string, notes: string[] = []): CdrResult {
  if (!/^\d{1,4}$/.test(code)) throw new Error('SUNAT devolvió una respuesta sin código válido.')
  const n = Number(code)
  const message = [description, ...notes].filter(Boolean).join(' | ') || null
  if (n === 0) return { status: notes.length ? 'observado' : 'aceptado', message, code }
  if (n >= 2000 && n <= 3999) return { status: 'rechazado', message: `${code}: ${message ?? 'Comprobante rechazado por SUNAT.'}`, code }
  throw new Error(`SUNAT ${code}: ${description || 'No se confirmó la recepción; se reintentará.'}`)
}

export function parseCdrXml(xml: string, expectedDocumentId?: string): CdrResult {
  const doc = parseXml(xml)
  if (doc.documentElement?.localName !== 'ApplicationResponse' || doc.documentElement.namespaceURI !== 'urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2') throw new Error('SUNAT no devolvió una constancia de recepción válida.')
  const responses = elements(doc, CAC, 'DocumentResponse')
  if (responses.length !== 1) throw new Error('La constancia no identifica un único comprobante.')
  const response = elements(responses[0]!, CAC, 'Response')[0]
  if (!response) throw new Error('La constancia no contiene el resultado del envío.')
  const reference = elements(responses[0]!, CAC, 'DocumentReference')[0]
  if (expectedDocumentId && (!reference || textOf(reference, CBC, 'ID') !== expectedDocumentId)) throw new Error('La constancia recibida corresponde a otro comprobante.')
  return classifyResponse(textOf(response, CBC, 'ResponseCode'), textOf(response, CBC, 'Description'), elements(doc, CBC, 'Note').map(n => n.textContent?.trim() ?? '').filter(Boolean))
}

export function parseCdrZip(zip: Uint8Array, docKey: string): CdrResult {
  if (zip.length > 5_000_000) throw new Error('La constancia recibida es demasiado grande.')
  const expected = `R-${docKey}.xml`
  const files = unzipSync(zip, { filter: file => file.name.toLowerCase() === expected.toLowerCase() && file.originalSize <= 5_000_000 })
  const entry = Object.entries(files).find(([name]) => name.toLowerCase() === expected.toLowerCase())
  if (!entry) throw new Error('El ZIP recibido no contiene la constancia de este comprobante.')
  const bytes = entry[1]
  const start = Buffer.from(bytes.subarray(0, 150)).toString('ascii')
  const encoding = /encoding\s*=\s*["'](?:ISO-8859-1|windows-1252)["']/i.test(start) ? 'windows-1252' : 'utf-8'
  return parseCdrXml(new TextDecoder(encoding).decode(bytes), docKey.split('-').slice(2).join('-'))
}
