import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { bool, commonColumns } from './common'

/** Sucursales (locales) de la farmacia. */
export const branches = sqliteTable(
  'branches',
  {
    ...commonColumns(),
    code: text().notNull(),
    name: text().notNull(),
    address: text(),
    district: text(),
    phone: text(),
    /** N.° de autorización sanitaria del establecimiento. */
    sanitaryAuthorization: text(),
    isMain: bool(),
    active: bool().default(true)
  },
  (t) => [uniqueIndex('branches_code_uq').on(t.code)]
)

/** Computadoras enroladas. Cada una tiene sus propias series de comprobantes. */
export const terminals = sqliteTable(
  'terminals',
  {
    ...commonColumns(),
    name: text().notNull(),
    hardwareFingerprint: text(),
    /** activa | requiere_reprovision | desactivada */
    status: text().notNull().default('activa'),
    enrolledAt: text().notNull(),
    lastSeenAt: text()
  },
  (t) => [index('terminals_branch_idx').on(t.branchId)]
)

/** Series y correlativos. La serie pertenece a una sola terminal (evita duplicados offline). */
export const documentSeries = sqliteTable(
  'document_series',
  {
    ...commonColumns(),
    terminalId: text()
      .notNull()
      .references(() => terminals.id),
    /** boleta | factura | nota_credito_boleta | nota_credito_factura | nota_venta */
    docType: text().notNull(),
    series: text().notNull(),
    nextNumber: integer().notNull().default(1),
    active: bool().default(true)
  },
  (t) => [uniqueIndex('document_series_type_series_uq').on(t.docType, t.series)]
)
