import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { json } from './common'

/**
 * Outbox: cada operación de negocio confirmada localmente se encola aquí en la MISMA transacción.
 * Pendiente de sincronizar = fila no confirmada (nunca se comparan horas). Solo local.
 */
export const outbox = sqliteTable(
  'outbox',
  {
    /** op_id: idempotencia en el servidor. */
    id: text().primaryKey(),
    opType: text().notNull(),
    payload: json().notNull(),
    payloadHash: text().notNull(),
    /** HMAC del payload con el secreto de la terminal (fase 10). */
    hmac: text(),
    /** pendiente | enviando | confirmada | rechazada */
    status: text().notNull().default('pendiente'),
    attempts: integer().notNull().default(0),
    nextAttemptAt: text(),
    lastError: text(),
    createdAt: text().notNull(),
    confirmedAt: text()
  },
  (t) => [index('outbox_status_idx').on(t.status, t.createdAt)]
)

/** Cursor de descarga por alcance (general, costos…). Solo local. */
export const syncCursors = sqliteTable('sync_cursors', {
  scope: text().primaryKey(),
  cursor: integer().notNull().default(0),
  updatedAt: text().notNull()
})

/**
 * Sobre de una operación en curso (una llamada IPC que escribe). Se registra ANTES de ejecutarla:
 * si la PC se apaga a mitad, al arrancar se empaqueta con su tipo y autor originales. Solo local.
 */
export const syncEnvelope = sqliteTable('sync_envelope', {
  opId: text().primaryKey(),
  opType: text().notNull(),
  authorId: text(),
  terminalId: text(),
  createdAt: text().notNull()
})

/**
 * Foto de cada fila escrita por una operación (la llenan triggers, en la misma transacción que el cambio).
 * Al terminar la operación se empaqueta en el outbox y se borra. Solo local.
 */
export const syncCapture = sqliteTable(
  'sync_capture',
  {
    seq: integer().primaryKey({ autoIncrement: true }),
    opId: text(),
    tbl: text().notNull(),
    rowId: text().notNull(),
    data: text().notNull()
  },
  (t) => [index('sync_capture_op_idx').on(t.opId, t.seq)]
)

/**
 * Bandeja de filas descargadas que todavía no se pudieron aplicar en esta PC (p. ej. llegó un producto antes que su
 * categoría). Se guardan COMPLETAS y se reintentan tras cada página: el cursor avanza sin perder nada. Solo local.
 */
export const syncInbox = sqliteTable(
  'sync_inbox',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    scope: text().notNull(),
    seq: integer().notNull(),
    tbl: text().notNull(),
    rowId: text().notNull(),
    data: text().notNull(),
    error: text().notNull(),
    attempts: integer().notNull().default(0),
    createdAt: text().notNull()
  },
  (t) => [index('sync_inbox_seq_idx').on(t.seq)]
)

/**
 * Última versión (seq del diario de la nube) aplicada de cada fila. Una foto más vieja (p. ej. reintentada desde la
 * bandeja) nunca pisa una más nueva. Solo local.
 */
export const syncRowVersions = sqliteTable(
  'sync_row_versions',
  {
    tbl: text().notNull(),
    rowId: text().notNull(),
    seq: integer().notNull()
  },
  (t) => [primaryKey({ columns: [t.tbl, t.rowId] })]
)
