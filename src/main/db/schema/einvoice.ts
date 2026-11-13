import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { commonColumns } from './common'
import { sales } from './sales'

/** Estado de emisión electrónica de un comprobante (boleta, factura, nota de crédito). */
export const einvoiceDocuments = sqliteTable(
  'einvoice_documents',
  {
    ...commonColumns(),
    saleId: text()
      .notNull()
      .references(() => sales.id),
    /** RUC-tipo-serie-número: clave documental única. */
    docKey: text().notNull(),
    /** Hash del contenido enviado: el mismo número nunca se envía con contenido distinto. */
    contentHash: text().notNull(),
    /** pendiente | enviando | incierto | aceptado | observado | rechazado | anulado */
    status: text().notNull().default('pendiente'),
    /** individual | resumen_diario */
    channel: text().notNull().default('individual'),
    provider: text().notNull(),
    /** beta | produccion */
    environment: text().notNull(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: text(),
    lastError: text(),
    /** Valor resumen (DigestValue) y cadena del QR, cuando existen. */
    hash: text(),
    qrText: text(),
    xmlPath: text(),
    cdrPath: text(),
    sentAt: text(),
    acceptedAt: text(),
    /** Plazo límite de envío según SUNAT. */
    deadlineAt: text()
  },
  (t) => [
    uniqueIndex('einvoice_doc_key_uq').on(t.docKey),
    uniqueIndex('einvoice_sale_uq').on(t.saleId),
    index('einvoice_status_idx').on(t.status, t.nextAttemptAt)
  ]
)
