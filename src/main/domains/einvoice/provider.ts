import { createHash } from 'node:crypto'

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

export type SendResult =
  | { status: 'aceptado' | 'observado'; hash: string; message: string | null; xml: Buffer | null; cdr: Buffer | null }
  | { status: 'rechazado'; message: string; xml: Buffer | null; cdr: Buffer | null }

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

/**
 * SUNAT directo (SEE del contribuyente): genera el XML UBL 2.1, lo firma con el certificado digital y lo envía
 * por SOAP (billService) con usuario secundario SOL. Se implementa en la fase 11; mientras tanto falla con un
 * mensaje claro y el comprobante queda pendiente (no se pierde).
 */
export class SunatDirectProvider implements EInvoiceProvider {
  readonly name = 'sunat'
  constructor(private readonly environment: 'beta' | 'produccion') {}
  async send(): Promise<SendResult> {
    throw new Error(`El envío directo a SUNAT (${this.environment}) se habilita en la fase 11. El comprobante queda pendiente.`)
  }
}
