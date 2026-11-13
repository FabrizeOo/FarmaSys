import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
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
