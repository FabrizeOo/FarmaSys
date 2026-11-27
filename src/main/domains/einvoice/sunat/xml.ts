import { DOMParser, type Document, type Element } from '@xmldom/xmldom'

export const CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2'
export const CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2'
export const DS = 'http://www.w3.org/2000/09/xmldsig#'

export function escapeXml(value: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error('El comprobante contiene caracteres no permitidos.')
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)
}

/** Sin DTD ni entidades externas. Los XML de red se limitan antes de llegar aquí. */
export function parseXml(xml: string): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('La respuesta XML contiene declaraciones no permitidas.')
  return new DOMParser({ onError: () => { throw new Error('No se pudo leer el XML del comprobante.') } }).parseFromString(xml, 'application/xml')
}

export function elements(node: Document | Element, ns: string, name: string): Element[] {
  return Array.from(node.getElementsByTagNameNS(ns, name))
}

export function textOf(node: Document | Element, ns: string, name: string): string {
  return elements(node, ns, name)[0]?.textContent?.trim() ?? ''
}
