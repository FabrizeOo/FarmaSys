import type { Db } from '../db/client'
import { newId } from '@shared/ids'
import { getInstallation, machineName } from './installation'

/** Campos que jamás deben quedar en la auditoría, aunque se pasen por error. */
const SENSITIVE_WORDS = new Set(['pin', 'pins', 'clave', 'secret', 'secreto', 'token'])

/** Divide la clave en palabras (camelCase, snake_case) y busca términos sensibles. */
function isSensitive(key: string): boolean {
  if (/hash|password|passwd|contrase|secret|token|api_?key|anon_?key/i.test(key)) return true
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9ñ]+/)
  return words.some((w) => SENSITIVE_WORDS.has(w))
}

function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null
  if (depth > 6) return '[…]'
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Un booleano (p. ej. hasPin) no puede filtrar un secreto: se conserva.
      out[k] = isSensitive(k) && typeof v !== 'boolean' ? '[oculto]' : sanitize(v, depth + 1)
    }
    return out
  }
  return value
}

export interface AuditEntry {
  userId: string | null
  action: string
  entity: string
  entityId?: string | null
  before?: unknown
  after?: unknown
  branchId?: string | null
  at?: string
}

/** Registra una acción importante (CLAUDE.md §2). La tabla es de solo inserción. */
export function writeAudit(db: Db, entry: AuditEntry): void {
  const at = entry.at ?? new Date().toISOString()
  const install = getInstallation(db)
  db.$client
    .prepare(
      `INSERT INTO audit_log (id, branch_id, created_at, updated_at, user_id, action, entity, entity_id, before, after, terminal_id, machine_name, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      newId(),
      entry.branchId ?? install.branchId,
      at,
      at,
      entry.userId,
      entry.action,
      entry.entity,
      entry.entityId ?? null,
      entry.before === undefined ? null : JSON.stringify(sanitize(entry.before)),
      entry.after === undefined ? null : JSON.stringify(sanitize(entry.after)),
      install.terminalId,
      machineName(),
      at
    )
}
