import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { addDays } from '@shared/dates'
import { newId } from '@shared/ids'
import {
  CASH_METHODS,
  cashReopenApprovalPayload,
  type CashCloseInput,
  type CashHistoryQuery,
  type CashHistoryRow,
  type CashMethodLine,
  type CashMovementInput,
  type CashMovementRow,
  type CashReopenInput,
  type CashSessionSummary
} from '@shared/cash'
import { writeAudit } from '../../services/audit'
import { consumeApproval } from '../auth/approvals'
import { currentCashSession } from '../sales/service'

interface SessionRow {
  id: string
  branch_id: string
  terminal_id: string
  user_id: string
  status: 'abierta' | 'cerrada'
  opened_at: string
  opening_cents: number
  closed_at: string | null
  closed_by: string | null
  closing_notes: string | null
  reopened_at: string | null
  user_name: string
  terminal_name: string
  closed_by_name: string | null
}

function sessionRow(db: Db, branchId: string, id: string): SessionRow {
  const r = db.$client
    .prepare(
      `SELECT c.*, p.full_name AS user_name, t.name AS terminal_name, cb.full_name AS closed_by_name
       FROM cash_sessions c JOIN profiles p ON p.id = c.user_id JOIN terminals t ON t.id = c.terminal_id
       LEFT JOIN profiles cb ON cb.id = c.closed_by WHERE c.id = ? AND c.branch_id = ? AND c.deleted_at IS NULL`
    )
    .get(id, branchId) as SessionRow | undefined
  if (!r) throw new AppError('NO_ENCONTRADO', 'La caja no existe.')
  return r
}

/** Quién puede ver u operar una caja: su dueño o quien tiene caja.ver_todas. */
function assertOwnerOrAll(session: Session, row: SessionRow): void {
  if (row.user_id !== session.userId && !session.permissions.has('caja.ver_todas')) {
    throw new AppError('SIN_PERMISO', 'Solo puede ver u operar su propia caja.')
  }
}

const sumBy = (rows: { method: string; total: number }[], m: string) => rows.find((r) => r.method === m)?.total ?? 0

/**
 * Esperado por medio de pago = apertura (solo efectivo) + cobros de ventas de esta caja − devoluciones de anulaciones
 * hechas en esta caja (con los mismos medios del pago original) + ingresos − egresos.
 * Los pagos guardan el monto aplicado a la venta: el vuelto ya está descontado.
 */
export function cashSummary(db: Db, session: Session, sessionId: string): CashSessionSummary {
  const sql = db.$client
  const row = sessionRow(db, session.branchId, sessionId)
  assertOwnerOrAll(session, row)
  const sales = sql
    .prepare(
      `SELECT p.method, SUM(p.amount_cents) AS total FROM sale_payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.cash_session_id = ? AND s.doc_type <> 'nota_credito' AND p.deleted_at IS NULL GROUP BY p.method`
    )
    .all(sessionId) as { method: string; total: number }[]
  const refunds = sql
    .prepare(
      `SELECT p.method, SUM(p.amount_cents) AS total FROM sale_voids v JOIN sale_payments p ON p.sale_id = v.sale_id
       WHERE v.cash_session_id = ? AND p.deleted_at IS NULL GROUP BY p.method`
    )
    .all(sessionId) as { method: string; total: number }[]
  const moves = sql
    .prepare(
      `SELECT m.id, m.type, m.method, m.amount_cents, m.reason, m.occurred_at, p.full_name AS user_name
       FROM cash_movements m JOIN profiles p ON p.id = m.user_id WHERE m.session_id = ? AND m.deleted_at IS NULL ORDER BY m.occurred_at`
    )
    .all(sessionId) as { id: string; type: 'ingreso' | 'egreso'; method: string; amount_cents: number; reason: string; occurred_at: string; user_name: string }[]
  const counts = sql
    .prepare('SELECT method, counted_cents FROM cash_counts WHERE session_id = ? AND deleted_at IS NULL')
    .all(sessionId) as { method: string; counted_cents: number }[]
  const stats = sql
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(s.total_cents), 0) AS total,
              (SELECT COUNT(*) FROM sale_voids v WHERE v.cash_session_id = ?) AS voids
       FROM sales s WHERE s.cash_session_id = ? AND s.doc_type <> 'nota_credito'
         AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id)`
    )
    .get(sessionId, sessionId) as { n: number; total: number; voids: number }

  const closed = row.status === 'cerrada'
  const methods: CashMethodLine[] = CASH_METHODS.map((method) => {
    const ing = moves.filter((m) => m.method === method && m.type === 'ingreso').reduce((s, m) => s + m.amount_cents, 0)
    const egr = moves.filter((m) => m.method === method && m.type === 'egreso').reduce((s, m) => s + m.amount_cents, 0)
    const opening = method === 'efectivo' ? row.opening_cents : 0
    const expected = opening + sumBy(sales, method) - sumBy(refunds, method) + ing - egr
    const count = counts.find((c) => c.method === method)
    const counted = closed ? (count?.counted_cents ?? 0) : null
    return {
      method,
      openingCents: opening,
      salesCents: sumBy(sales, method),
      refundsCents: sumBy(refunds, method),
      ingresosCents: ing,
      egresosCents: egr,
      expectedCents: expected,
      countedCents: counted,
      differenceCents: counted === null ? null : counted - expected
    }
  })
  return {
    id: row.id,
    status: row.status,
    userId: row.user_id,
    userName: row.user_name,
    terminalName: row.terminal_name,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    closedByName: row.closed_by_name,
    closingNotes: row.closing_notes,
    reopenedAt: row.reopened_at,
    openingCents: row.opening_cents,
    salesCount: stats.n,
    voidsCount: stats.voids,
    salesTotalCents: stats.total,
    methods,
    movements: moves.map(
      (m): CashMovementRow => ({ id: m.id, type: m.type, amountCents: m.amount_cents, reason: m.reason, userName: m.user_name, occurredAt: m.occurred_at })
    ),
    differenceCents: closed ? methods.reduce((s, m) => s + (m.differenceCents ?? 0), 0) : null
  }
}

/** Ingreso o egreso de efectivo con motivo, en la caja abierta del usuario. */
export function addCashMovement(db: Db, session: Session, input: CashMovementInput, now = Date.now()): CashSessionSummary {
  const at = new Date(now).toISOString()
  return db.$client.transaction(() => {
    const cash = currentCashSession(db, session)
    if (!cash) throw new AppError('REGLA_NEGOCIO', 'No tiene una caja abierta.')
    // Reintento de la misma operación: no se duplica; con otro contenido es un conflicto.
    const dup = db.$client.prepare('SELECT session_id, type, amount_cents, reason, user_id FROM cash_movements WHERE op_id = ?').get(input.opId) as
      | { session_id: string; type: string; amount_cents: number; reason: string; user_id: string }
      | undefined
    if (dup) {
      if (dup.session_id !== cash.id || dup.type !== input.type || dup.amount_cents !== input.amountCents || dup.reason !== input.reason || dup.user_id !== session.userId) {
        throw new AppError('CONFLICTO', 'Este movimiento ya se registró con otros datos.')
      }
      return cashSummary(db, session, cash.id)
    }
    if (input.type === 'egreso') {
      const available = cashSummary(db, session, cash.id).methods.find((m) => m.method === 'efectivo')!.expectedCents
      if (input.amountCents > available) throw new AppError('REGLA_NEGOCIO', `No hay suficiente efectivo en caja: hay S/ ${(available / 100).toFixed(2)}.`)
    }
    const id = newId()
    db.$client
      .prepare(
        `INSERT INTO cash_movements (id, branch_id, created_at, updated_at, session_id, type, method, amount_cents, reason, user_id, occurred_at, op_id)
         VALUES (?, ?, ?, ?, ?, ?, 'efectivo', ?, ?, ?, ?, ?)`
      )
      .run(id, session.branchId, at, at, cash.id, input.type, input.amountCents, input.reason, session.userId, at, input.opId)
    writeAudit(db, { userId: session.userId, action: `caja.${input.type}`, entity: 'cash_movements', entityId: id, after: input, at })
    return cashSummary(db, session, cash.id)
  })()
}

/** Cierre con arqueo por medio de pago. Si hay diferencias, las observaciones son obligatorias. */
export function closeCashSession(db: Db, session: Session, input: CashCloseInput, now = Date.now()): CashSessionSummary {
  const at = new Date(now).toISOString()
  const sql = db.$client
  return sql.transaction(() => {
    const row = sessionRow(db, session.branchId, input.sessionId)
    assertOwnerOrAll(session, row)
    if (row.status !== 'abierta') throw new AppError('REGLA_NEGOCIO', 'La caja ya está cerrada.')
    const seen = new Set<string>()
    for (const c of input.counts) {
      if (seen.has(c.method)) throw new AppError('VALIDACION', 'Hay un medio de pago repetido en el arqueo.')
      seen.add(c.method)
    }
    if (!seen.has('efectivo')) throw new AppError('VALIDACION', 'Ingrese el efectivo contado.')
    if (input.counts.some((c) => c.method === 'efectivo' && c.countedCents < 0)) throw new AppError('VALIDACION', 'El efectivo contado no puede ser negativo.')
    const summary = cashSummary(db, session, row.id)
    const lines = summary.methods.map((m) => {
      const counted = input.counts.find((c) => c.method === m.method)?.countedCents
      // Un medio con esperado distinto de cero debe contarse (no se asume que cuadra).
      if (counted === undefined && m.expectedCents !== 0) throw new AppError('VALIDACION', `Ingrese el monto contado de ${m.method}.`)
      return { method: m.method, expected: m.expectedCents, counted: counted ?? 0 }
    })
    const hasDiff = lines.some((l) => l.counted !== l.expected)
    if (hasDiff && !input.notes) throw new AppError('VALIDACION', 'Hay diferencias en el arqueo: explíquelas en observaciones.')

    const upsert = sql.prepare(
      `INSERT INTO cash_counts (id, branch_id, created_at, updated_at, session_id, method, expected_cents, counted_cents, difference_cents, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, method) DO UPDATE SET expected_cents = excluded.expected_cents, counted_cents = excluded.counted_cents,
         difference_cents = excluded.difference_cents, notes = excluded.notes, updated_at = excluded.updated_at, deleted_at = NULL, synced_at = NULL`
    )
    // Al volver a cerrar (tras una reapertura) el arqueo anterior se reemplaza por completo.
    sql.prepare('UPDATE cash_counts SET deleted_at = ?, updated_at = ? WHERE session_id = ? AND deleted_at IS NULL').run(at, at, row.id)
    for (const l of lines) {
      if (l.expected === 0 && l.counted === 0) continue
      upsert.run(newId(), session.branchId, at, at, row.id, l.method, l.expected, l.counted, l.counted - l.expected, input.notes)
    }
    sql
      .prepare("UPDATE cash_sessions SET status = 'cerrada', closed_at = ?, closed_by = ?, closing_notes = ?, updated_at = ? WHERE id = ?")
      .run(at, session.userId, input.notes, at, row.id)
    writeAudit(db, {
      userId: session.userId,
      action: 'caja.cerrar',
      entity: 'cash_sessions',
      entityId: row.id,
      after: { lines, notes: input.notes, ownerId: row.user_id },
      at
    })
    return cashSummary(db, session, row.id)
  })()
}

/**
 * Reapertura con PIN de supervisor (caja.reabrir), sellada a caja + motivo. Solo la última caja de esa PC y usuario,
 * y solo si no tiene otra caja abierta allí. El arqueo anterior queda en la auditoría y se reemplaza al volver a cerrar.
 */
export function reopenCashSession(db: Db, session: Session, input: CashReopenInput, now = Date.now()): CashSessionSummary {
  const at = new Date(now).toISOString()
  const sql = db.$client
  return sql.transaction(() => {
    const row = sessionRow(db, session.branchId, input.sessionId)
    assertOwnerOrAll(session, row)
    if (row.status !== 'cerrada') throw new AppError('REGLA_NEGOCIO', 'La caja ya está abierta.')
    const later = sql
      .prepare('SELECT 1 FROM cash_sessions WHERE terminal_id = ? AND user_id = ? AND opened_at > ? AND deleted_at IS NULL LIMIT 1')
      .get(row.terminal_id, row.user_id, row.opened_at)
    if (later) throw new AppError('REGLA_NEGOCIO', 'Solo se puede reabrir la última caja de ese usuario en esa computadora.')
    const open = sql
      .prepare("SELECT 1 FROM cash_sessions WHERE terminal_id = ? AND user_id = ? AND status = 'abierta' AND deleted_at IS NULL")
      .get(row.terminal_id, row.user_id)
    if (open) throw new AppError('REGLA_NEGOCIO', 'Ese usuario ya tiene una caja abierta en esa computadora.')
    const before = cashSummary(db, session, row.id)
    const approval = consumeApproval(
      db,
      { approvalId: input.approvalId, action: 'caja.reabrir', payload: cashReopenApprovalPayload(input), requestedBy: session.userId, consumedRef: `cash_reopen:${row.id}:${at}` },
      now
    )
    sql
      .prepare("UPDATE cash_sessions SET status = 'abierta', reopened_at = ?, reopen_approval_id = ?, closed_at = NULL, closed_by = NULL, updated_at = ? WHERE id = ?")
      .run(at, input.approvalId, at, row.id)
    writeAudit(db, {
      userId: session.userId,
      action: 'caja.reabrir',
      entity: 'cash_sessions',
      entityId: row.id,
      before: { methods: before.methods, closedAt: before.closedAt, notes: before.closingNotes },
      after: { reason: input.reason.trim(), approverId: approval.approverId, approvalStatus: approval.status },
      at
    })
    return cashSummary(db, session, row.id)
  })()
}

/** Historial por día (Lima), usuario y PC. Sin caja.ver_todas solo las propias. */
export function cashHistory(db: Db, session: Session, q: CashHistoryQuery): CashHistoryRow[] {
  const all = session.permissions.has('caja.ver_todas')
  const userId = all ? q.userId : session.userId
  const from = new Date(`${q.from}T00:00:00-05:00`).toISOString()
  const to = new Date(`${addDays(q.to, 1)}T00:00:00-05:00`).toISOString()
  const rows = db.$client
    .prepare(
      `SELECT c.id, c.status, c.opened_at, c.closed_at, c.reopened_at, p.full_name AS user_name, t.name AS terminal_name,
              (SELECT COALESCE(SUM(s.total_cents), 0) FROM sales s WHERE s.cash_session_id = c.id AND s.doc_type <> 'nota_credito'
                 AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = s.id)) AS sales_total,
              (SELECT SUM(difference_cents) FROM cash_counts k WHERE k.session_id = c.id AND k.deleted_at IS NULL) AS diff
       FROM cash_sessions c JOIN profiles p ON p.id = c.user_id JOIN terminals t ON t.id = c.terminal_id
       WHERE c.branch_id = ? AND c.deleted_at IS NULL AND c.opened_at >= ? AND c.opened_at < ?
         AND (? IS NULL OR c.user_id = ?) AND (? IS NULL OR c.terminal_id = ?)
       ORDER BY c.opened_at DESC LIMIT 500`
    )
    .all(session.branchId, from, to, userId, userId, q.terminalId, q.terminalId) as {
    id: string
    status: 'abierta' | 'cerrada'
    opened_at: string
    closed_at: string | null
    reopened_at: string | null
    user_name: string
    terminal_name: string
    sales_total: number
    diff: number | null
  }[]
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    userName: r.user_name,
    terminalName: r.terminal_name,
    openedAt: r.opened_at,
    closedAt: r.closed_at,
    salesTotalCents: r.sales_total,
    differenceCents: r.status === 'cerrada' ? (r.diff ?? 0) : null,
    reopened: r.reopened_at !== null
  }))
}

