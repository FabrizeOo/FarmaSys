import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { cents, commonColumns } from './common'
import { terminals } from './org'
import { approvals, profiles } from './users'

/** Sesión de caja por (terminal, usuario). No se puede vender sin una sesión abierta. */
export const cashSessions = sqliteTable(
  'cash_sessions',
  {
    ...commonColumns(),
    terminalId: text()
      .notNull()
      .references(() => terminals.id),
    userId: text()
      .notNull()
      .references(() => profiles.id),
    /** abierta | cerrada */
    status: text().notNull().default('abierta'),
    openedAt: text().notNull(),
    openingCents: cents(),
    closedAt: text(),
    closedBy: text().references(() => profiles.id),
    closingNotes: text(),
    reopenedAt: text(),
    reopenApprovalId: text().references(() => approvals.id)
  },
  (t) => [index('cash_sessions_terminal_idx').on(t.terminalId, t.status)]
)

/** Ingresos y egresos manuales de caja (con motivo). */
export const cashMovements = sqliteTable(
  'cash_movements',
  {
    ...commonColumns(),
    sessionId: text()
      .notNull()
      .references(() => cashSessions.id),
    /** ingreso | egreso */
    type: text().notNull(),
    /** Método afectado (normalmente efectivo). */
    method: text().notNull().default('efectivo'),
    amountCents: cents(),
    reason: text().notNull(),
    userId: text()
      .notNull()
      .references(() => profiles.id),
    occurredAt: text().notNull(),
    /** Id de operación de la pantalla: reintentar no duplica el movimiento. */
    opId: text()
  },
  (t) => [index('cash_movements_session_idx').on(t.sessionId), uniqueIndex('cash_movements_op_uq').on(t.opId)]
)

/** Arqueo al cierre: esperado vs contado por método de pago. */
export const cashCounts = sqliteTable(
  'cash_counts',
  {
    ...commonColumns(),
    sessionId: text()
      .notNull()
      .references(() => cashSessions.id),
    method: text().notNull(),
    expectedCents: cents(),
    countedCents: cents(),
    differenceCents: cents(),
    notes: text()
  },
  (t) => [uniqueIndex('cash_counts_session_method_uq').on(t.sessionId, t.method)]
)
