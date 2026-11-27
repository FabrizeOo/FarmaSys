import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db } from '../../db/client'
import { getSetting } from '../../services/settings'
import { assertArchivedDocument, documentKey, generateUbl, loadUblInput, qrFor } from './sunat/ubl'
import { signUbl, signedDigest } from './sunat/sign'
import { sendBill, soapEnvelope, zipBill, type Fetch } from './sunat/soap'
import { parseCdrZip } from './sunat/cdr'

/** Lo que se envía al proveedor: el comprobante ya calculado (snapshot de la venta). */
export interface EInvoiceDocument {
  docKey: string
  docType: 'boleta' | 'factura' | 'nota_credito'
  series: string
  number: number
  issueDate: string
  /** Contenido completo (venta + líneas + emisor) para generar el XML UBL 2.1. */
  content: unknown
}

export interface DocumentArtifacts { xmlPath?: string; cdrPath?: string; qrText?: string; hash?: string }
export type SendResult = DocumentArtifacts & (
  | { status: 'aceptado' | 'observado'; hash: string; message: string | null; xml: Buffer | null; cdr: Buffer | null }
  | { status: 'rechazado'; message: string; xml: Buffer | null; cdr: Buffer | null }
)

/**
 * Interfaz común (adapter): cambiar de proveedor no toca el resto del sistema.
 * Un error lanzado (red, SUNAT caída) deja el comprobante "incierto" y se reintenta con espera creciente.
 */
export interface EInvoiceProvider {
  readonly name: string
  send(doc: EInvoiceDocument): Promise<SendResult>
}

/** Proveedor simulado: acepta todo sin enviar nada (pruebas y modo sin SUNAT configurado). */
export class SimulatedProvider implements EInvoiceProvider {
  readonly name = 'simulado'
  async send(doc: EInvoiceDocument): Promise<SendResult> {
    const hash = createHash('sha256').update(doc.docKey).digest('base64').slice(0, 28)
    return { status: 'aceptado', hash, message: 'Simulado: no se envió a SUNAT.', xml: null, cdr: null }
  }
}

export interface SunatDependencies {
  db: Db
  dataDir: string
  /** Se inyecta desde Electron: el núcleo no importa Electron ni safeStorage. */
  readSecret: (key: string) => string | null
  fetch?: Fetch
}

/** SEE del contribuyente: XML firmado inmutable, archivo local y envío directo por SOAP. */
export class SunatDirectProvider implements EInvoiceProvider {
  readonly name = 'sunat'
  constructor(private readonly environment: 'beta' | 'produccion', private readonly deps?: SunatDependencies) {}
  async send(doc: EInvoiceDocument): Promise<SendResult> {
    if (!this.deps) throw new Error(`Configure el certificado y el acceso a SUNAT (${this.environment}) para enviar el comprobante.`)
    const { db, dataDir, readSecret } = this.deps
    const saleId = (doc.content as { saleId?: string } | null)?.saleId
    if (!saleId) throw new Error('No se encontró la venta del comprobante.')
    const input = loadUblInput(db, saleId)
    if (documentKey(input) !== doc.docKey || input.sale.docType !== doc.docType || input.sale.series !== doc.series || input.sale.number !== doc.number || input.sale.issueDate !== doc.issueDate) throw new Error('El comprobante no coincide con la venta guardada. Revise los datos del emisor.')
    const dir = join(dataDir, 'comprobantes', this.environment)
    await mkdir(dir, { recursive: true })
    const xmlPath = join(dir, `${doc.docKey}.xml`)
    const cdrPath = join(dir, `R-${doc.docKey}.zip`)
    const previous = db.$client.prepare('SELECT hash FROM einvoice_documents WHERE sale_id = ?').get(saleId) as { hash: string | null } | undefined
    let xml: string
    try { xml = await readFile(xmlPath, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // Si ya hubo envío, perder el archivo nunca autoriza a firmar otro contenido bajo el mismo número.
      if (previous?.hash) throw new Error('No se encontró el XML firmado que ya se envió. Recupere el archivo antes de reintentar.')
      const pfx = readSecret('sunat_certificado')
      if (!pfx) throw new Error('Cargue el certificado digital de la farmacia para enviar a SUNAT.')
      xml = signUbl(generateUbl(input), pfx, readSecret('sunat_certificado_clave') ?? '').xml
      await saveFile(xmlPath, Buffer.from(xml, 'utf8'))
    }
    const hash = signedDigest(xml)
    if (previous?.hash && previous.hash !== hash) throw new Error('La firma del XML archivado cambió. Recupere el archivo original antes de reintentar.')
    assertArchivedDocument(xml, input)
    const qrText = qrFor(input, hash)
    const artifacts = { xmlPath, hash, qrText }
    // Checkpoint anterior a la red: un timeout conserva los archivos, la firma y el QR.
    db.$client.prepare('UPDATE einvoice_documents SET xml_path = ?, hash = ?, qr_text = ?, updated_at = ? WHERE sale_id = ?').run(xmlPath, hash, qrText, new Date().toISOString(), saleId)
    const resultFromCdr = async (cdr: Buffer): Promise<SendResult> => {
      // Conservar incluso CDR de excepción o inválido para diagnóstico sin mostrarlo en la interfaz.
      await saveFile(cdrPath, cdr)
      db.$client.prepare('UPDATE einvoice_documents SET cdr_path = ? WHERE sale_id = ?').run(cdrPath, saleId)
      const result = parseCdrZip(cdr, doc.docKey)
      return { ...artifacts, cdrPath, ...result, message: result.message ?? 'Comprobante aceptado por SUNAT.', xml: Buffer.from(xml, 'utf8'), cdr }
    }
    // Recupera una respuesta ya archivada si el proceso terminó antes de actualizar el estado.
    let savedCdr: Buffer | null = null
    try { savedCdr = await readFile(cdrPath) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (savedCdr) {
      try { parseCdrZip(savedCdr, doc.docKey); return await resultFromCdr(savedCdr) } catch { /* Una excepción anterior se vuelve a consultar mediante el mismo envío. */ }
    }
    const user = getSetting<string | null>(db, 'sunat_usuario_sol', null)
    const password = readSecret('sunat_clave_sol')
    if (!user || !password) throw new Error('Configure el usuario secundario SOL y su clave para enviar a SUNAT.')
    const bill = zipBill(doc.docKey, xml)
    const result = await sendBill(this.environment, soapEnvelope(input.issuer.ruc, user, password, bill.fileName, bill.zip), this.deps.fetch)
    if (result.kind === 'cdr') return resultFromCdr(result.zip)
    if (result.kind === 'duplicate') return { ...artifacts, status: 'aceptado', message: 'SUNAT indica que el comprobante ya fue presentado (1033). Conserve el XML y consulte su constancia.', xml: Buffer.from(xml), cdr: null }
    return { ...artifacts, status: 'rechazado', message: result.message, xml: Buffer.from(xml), cdr: null }
  }
}

async function saveFile(path: string, content: Buffer): Promise<void> {
  const temp = `${path}.tmp`
  await writeFile(temp, content, { mode: 0o600 })
  await rename(temp, path)
}
