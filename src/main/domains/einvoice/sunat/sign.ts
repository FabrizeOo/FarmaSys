import { createPrivateKey, X509Certificate } from 'node:crypto'
import forge from 'node-forge'
import { SignedXml } from 'xml-crypto'
import { DS, elements, parseXml, textOf } from './xml'

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'

export function signUbl(xml: string, pfxBase64: string, password: string): { xml: string; hash: string } {
  let key: string
  let certificate: string
  try {
    const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(pfxBase64)), false, password)
    const keys = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag!] ?? []),
      ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag!] ?? [])]
    const privateKey = keys.find(b => b.key)?.key
    if (!privateKey) throw new Error('Sin clave privada')
    key = forge.pki.privateKeyToPem(privateKey)
    const certs = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag!] ?? []
    const match = certs.find(b => b.cert && new X509Certificate(forge.pki.certificateToPem(b.cert)).checkPrivateKey(createPrivateKey(key)))?.cert
    if (!match) throw new Error('Sin certificado de la clave')
    certificate = forge.pki.certificateToPem(match)
    if (Date.now() < match.validity.notBefore.getTime() || Date.now() > match.validity.notAfter.getTime()) throw new Error('Vigencia')
  } catch {
    throw new Error('No se pudo abrir el certificado. Revise su clave, su vigencia y que incluya la clave privada.')
  }
  const signature = new SignedXml({ privateKey: key, publicCert: certificate,
    canonicalizationAlgorithm: C14N, signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256' })
  signature.addReference({ xpath: '/*', transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', C14N], digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256', isEmptyUri: true })
  signature.computeSignature(xml, { prefix: 'ds', attrs: { Id: 'FarmaSys' }, location: { reference: "//*[local-name()='ExtensionContent']", action: 'append' } })
  const signed = signature.getSignedXml()
  return { xml: signed, hash: signedDigest(signed) }
}

/** También valida los bytes archivados antes de reutilizarlos en un reintento. */
export function signedDigest(xml: string): string {
  const dom = parseXml(xml)
  const signatures = elements(dom, DS, 'Signature')
  const signature = signatures[0]
  if (!signature || signatures.length !== 1) throw new Error('El XML guardado no tiene una firma válida.')
  const cert = textOf(signature, DS, 'X509Certificate').replace(/\s/g, '')
  const verifier = new SignedXml({ publicCert: `-----BEGIN CERTIFICATE-----\n${cert}\n-----END CERTIFICATE-----`, getCertFromKeyInfo: () => null })
  verifier.loadSignature(signature)
  if (!verifier.checkSignature(xml) || elements(signature, DS, 'Reference').length !== 1 || elements(signature, DS, 'Reference')[0]?.getAttribute('URI') !== '') throw new Error('La firma del XML guardado no coincide con su contenido.')
  const hash = textOf(signature, DS, 'DigestValue')
  if (!hash) throw new Error('No se encontró el resumen de la firma del comprobante.')
  return hash
}
