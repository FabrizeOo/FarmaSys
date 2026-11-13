import { addDays } from '@shared/dates'
import type { AuditPage } from '@shared/ipc/contract'
import type { Db } from '../../db/client'

export interface AuditQuery {
  limit: number
  offset: number
  search?: string | undefined
  /** Fechas de Lima (YYYY-MM-DD), inclusive. */
  from?: string | undefined
  to?: string | undefined
}

/** Medianoche de Lima (UTC-5, sin horario de verano) expresada en UTC. */
function limaMidnightUtc(date: string): string {
  return `${date}T05:00:00.000Z`
}

function parseJson(text: string | null): unknown {
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export function listAudit(db: Db, q: AuditQuery): AuditPage {
  const where: string[] = []
  const params: unknown[] = []
  if (q.from) {
    where.push('a.occurred_at >= ?')
    params.push(limaMidnightUtc(q.from))
  }
  if (q.to) {
    where.push('a.occurred_at < ?')
    params.push(limaMidnightUtc(addDays(q.to, 1)))
  }
  if (q.search) {
    const like = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    where.push("(a.action LIKE ? ESCAPE '\\' OR a.entity LIKE ? ESCAPE '\\' OR p.full_name LIKE ? ESCAPE '\\' OR p.username LIKE ? ESCAPE '\\')")
    params.push(like, like, like, like)
  }
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const from = 'FROM audit_log a LEFT JOIN profiles p ON p.id = a.user_id'
  const total = (db.$client.prepare(`SELECT COUNT(*) AS n ${from} ${filter}`).get(...params) as { n: number }).n
  const rows = db.$client
    .prepare(
      `SELECT a.id, a.occurred_at, p.full_name, a.action, a.entity, a.entity_id, a.before, a.after, a.machine_name
       ${from} ${filter} ORDER BY a.occurred_at DESC, a.id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, q.limit, q.offset) as {
    id: string
    occurred_at: string
    full_name: string | null
    action: string
    entity: string
    entity_id: string | null
    before: string | null
    after: string | null
    machine_name: string | null
  }[]
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      occurredAt: r.occurred_at,
      userName: r.full_name,
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id,
      before: parseJson(r.before),
      after: parseJson(r.after),
      machineName: r.machine_name
    }))
  }
}
