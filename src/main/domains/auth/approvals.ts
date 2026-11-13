import { createHash } from 'node:crypto'
import { APPROVAL_ACTIONS, APPROVAL_TTL_MINUTES, approvalRequiresCqfp, canonicalJson, type ApprovalAction } from '@shared/auth'
import { AppError } from '@shared/errors'
import { newId } from '@shared/ids'
import type { Approver, PendingApproval } from '@shared/ipc/contract'
import type { Db } from '../../db/client'
import { writeAudit } from '../../services/audit'
import type { Session } from '../../session'
import { findProfile, isCloudMode, rolePermissions, verifyPin } from './service'

/** Hash del contenido exacto aprobado: si la operación cambia después, la aprobación ya no sirve. */
export function approvalPayloadHash(action: ApprovalAction, payload: unknown): string {
  return createHash('sha256').update(canonicalJson({ action, payload })).digest('hex')
}

/** Usuarios activos con PIN cuyo rol tiene el permiso que exige la acción. */
export function listApprovers(db: Db, action: ApprovalAction): Approver[] {
  const permission = APPROVAL_ACTIONS[action].permission
  const rows = db.$client
    .prepare(
      `SELECT p.id, p.full_name, r.name AS role_name FROM profiles p
       JOIN roles r ON r.id = p.role_id AND r.deleted_at IS NULL
       JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission = ? AND rp.deleted_at IS NULL
       WHERE p.active = 1 AND p.deleted_at IS NULL AND p.pin_hash IS NOT NULL
         AND (? = 0 OR (p.cqfp IS NOT NULL AND TRIM(p.cqfp) <> ''))
       ORDER BY p.full_name`
    )
    .all(permission, approvalRequiresCqfp(action) ? 1 : 0) as { id: string; full_name: string; role_name: string }[]
  return rows.map((r) => ({ id: r.id, fullName: r.full_name, roleLabel: r.role_name }))
}

export interface ApprovalRequest {
  action: ApprovalAction
  payload: unknown
  approverId: string
  pin: string
}

export interface GrantedApproval {
  approvalId: string
  status: 'verificada' | 'offline_sin_verificar'
  approverName: string
}

export async function requestApproval(db: Db, session: Session, req: ApprovalRequest, now = Date.now()): Promise<GrantedApproval> {
  const spec = APPROVAL_ACTIONS[req.action]
  const approver = findProfile(db, req.approverId)
  if (!approver || approver.active !== 1) throw new AppError('NO_ENCONTRADO', 'El supervisor elegido no está disponible.')
  if (!rolePermissions(db, approver.role_id).includes(spec.permission)) {
    throw new AppError('SIN_PERMISO', `${approver.full_name} no puede autorizar: ${spec.label.toLowerCase()}.`)
  }
  if (approvalRequiresCqfp(req.action) && !approver.cqfp?.trim()) {
    throw new AppError('SIN_PERMISO', 'Esta venta la debe aprobar un Químico Farmacéutico con su N.° de colegiatura (CQFP) registrado.')
  }
  await verifyPin(db, approver.id, req.pin, now)

  // Sin nube la base local es la autoridad: la aprobación queda verificada.
  // Con nube pero sin conexión (fase 10) el PIN local no prueba nada al servidor: va a la cola de revisión.
  const offline = isCloudMode(db)
  const status = offline ? 'offline_sin_verificar' : 'verificada'
  const method = offline ? 'pin_offline' : 'pin_local'
  const at = new Date(now).toISOString()
  const id = newId()
  db.$client.transaction(() => {
    db.$client
      .prepare(
        `INSERT INTO approvals (id, branch_id, created_at, updated_at, action, payload_hash, approver_id, requested_by, terminal_id, method, status, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, session.branchId, at, at, req.action, approvalPayloadHash(req.action, req.payload), approver.id, session.userId, session.terminalId, method, status, at)
    writeAudit(db, {
      userId: approver.id,
      action: 'aprobacion.otorgar',
      entity: 'approvals',
      entityId: id,
      after: { action: req.action, requestedBy: session.userId, status },
      at
    })
  })()
  return { approvalId: id, status, approverName: approver.full_name }
}

export interface ConsumeInput {
  approvalId: string
  action: ApprovalAction
  payload: unknown
  requestedBy: string
  consumedRef: string
}

/**
 * Usa una aprobación una sola vez. Llamar DENTRO de la transacción de la operación aprobada:
 * si la operación falla, la aprobación vuelve a quedar libre.
 */
export function consumeApproval(db: Db, input: ConsumeInput, now = Date.now()): { approverId: string; status: string } {
  const row = db.$client
    .prepare('SELECT action, payload_hash, approver_id, requested_by, status, approved_at, consumed_at FROM approvals WHERE id = ? AND deleted_at IS NULL')
    .get(input.approvalId) as
    | { action: string; payload_hash: string; approver_id: string; requested_by: string; status: string; approved_at: string; consumed_at: string | null }
    | undefined
  const invalid = (msg: string): never => {
    throw new AppError('REGLA_NEGOCIO', `${msg} Solicite la autorización nuevamente.`)
  }
  if (!row) return invalid('La autorización no existe.')
  if (row.action !== input.action) return invalid('La autorización corresponde a otra operación.')
  if (row.requested_by !== input.requestedBy) return invalid('La autorización fue pedida por otro usuario.')
  if (row.consumed_at) return invalid('La autorización ya fue usada.')
  if (row.status === 'rechazada') return invalid('La autorización fue rechazada.')
  if (now - Date.parse(row.approved_at) > APPROVAL_TTL_MINUTES * 60_000) return invalid('La autorización venció.')
  if (row.payload_hash !== approvalPayloadHash(input.action, input.payload)) {
    return invalid('Los datos cambiaron después de autorizar.')
  }
  const at = new Date(now).toISOString()
  const res = db.$client
    .prepare('UPDATE approvals SET consumed_at = ?, consumed_ref = ?, updated_at = ?, synced_at = NULL WHERE id = ? AND consumed_at IS NULL AND deleted_at IS NULL')
    .run(at, input.consumedRef, at, input.approvalId)
  if (res.changes !== 1) return invalid('La autorización ya fue usada.')
  return { approverId: row.approver_id, status: row.status }
}

/** Pendientes que este supervisor PUEDE revisar (no las que él mismo autorizó). */
export function pendingReviews(db: Db, branchId: string, reviewerId: string): PendingApproval[] {
  const rows = db.$client
    .prepare(
      `SELECT a.id, a.action, a.approved_at, a.consumed_ref, ap.full_name AS approver, rq.full_name AS requester
       FROM approvals a
       JOIN profiles ap ON ap.id = a.approver_id
       JOIN profiles rq ON rq.id = a.requested_by
       WHERE a.status = 'offline_sin_verificar' AND a.deleted_at IS NULL AND (a.branch_id = ? OR a.branch_id IS NULL)
         AND a.approver_id <> ?
       ORDER BY a.approved_at DESC LIMIT 500`
    )
    .all(branchId, reviewerId) as { id: string; action: string; approved_at: string; consumed_ref: string | null; approver: string; requester: string }[]
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    actionLabel: (APPROVAL_ACTIONS as Record<string, { label: string }>)[r.action]?.label ?? r.action,
    approvedAt: r.approved_at,
    approverName: r.approver,
    requesterName: r.requester,
    consumedRef: r.consumed_ref
  }))
}

export function reviewApproval(db: Db, session: Session, id: string, decision: 'revisada' | 'rechazada', notes: string): void {
  const row = db.$client.prepare('SELECT status, approver_id FROM approvals WHERE id = ?').get(id) as
    | { status: string; approver_id: string }
    | undefined
  if (!row) throw new AppError('NO_ENCONTRADO', 'La aprobación no existe.')
  if (row.status !== 'offline_sin_verificar') throw new AppError('CONFLICTO', 'Esta aprobación ya fue revisada.')
  if (row.approver_id === session.userId) {
    throw new AppError('REGLA_NEGOCIO', 'Otra persona debe revisar las aprobaciones que usted otorgó.')
  }
  const at = new Date().toISOString()
  db.$client.transaction(() => {
    db.$client
      .prepare(
        `UPDATE approvals SET status = ?, reviewed_by = ?, reviewed_at = ?, review_notes = ?, updated_at = ?, synced_at = NULL
         WHERE id = ? AND status = 'offline_sin_verificar'`
      )
      .run(decision, session.userId, at, notes, at, id)
    writeAudit(db, {
      userId: session.userId,
      action: 'aprobacion.revisar',
      entity: 'approvals',
      entityId: id,
      before: { status: row.status },
      after: { status: decision, notes },
      at
    })
  })()
}
