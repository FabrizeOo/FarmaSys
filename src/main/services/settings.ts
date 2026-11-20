import type { Db } from '../db/client'
import { newId } from '@shared/ids'

/**
 * Configuración del negocio en la tabla `settings` (valor JSON).
 * Ojo: el índice único (branch_id, key) no evita duplicados con branch_id NULL en SQLite,
 * por eso se busca antes de insertar.
 */
export function getSetting<T>(db: Db, key: string, fallback: T, branchId: string | null = null): T {
  const row = (
    branchId === null
      ? db.$client.prepare('SELECT value FROM settings WHERE key = ? AND branch_id IS NULL AND deleted_at IS NULL').get(key)
      : db.$client
          .prepare('SELECT value FROM settings WHERE key = ? AND branch_id = ? AND deleted_at IS NULL')
          .get(key, branchId)
  ) as { value: string } | undefined
  if (!row) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

export function setSetting(db: Db, key: string, value: unknown, branchId: string | null = null, at = new Date().toISOString()): void {
  const json = JSON.stringify(value)
  const sql = db.$client
  const existing = (
    branchId === null
      ? sql.prepare('SELECT id FROM settings WHERE key = ? AND branch_id IS NULL').get(key)
      : sql.prepare('SELECT id FROM settings WHERE key = ? AND branch_id = ?').get(key, branchId)
  ) as { id: string } | undefined
  if (existing) {
    sql
      .prepare('UPDATE settings SET value = ?, updated_at = ?, deleted_at = NULL, synced_at = NULL WHERE id = ?')
      .run(json, at, existing.id)
  } else {
    sql
      .prepare('INSERT INTO settings (id, branch_id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId(), branchId, key, json, at, at)
  }
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.$client.prepare('SELECT value FROM local_meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setMeta(db: Db, key: string, value: string, at = new Date().toISOString()): void {
  db.$client
    .prepare(
      'INSERT INTO local_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    )
    .run(key, value, at)
}

/** "Nombre (CQFP 12345)" del Director Técnico configurado, o null. */
export function technicalDirectorLabel(db: Db): string | null {
  const dt = getSetting<{ nombre?: string; cqfp?: string } | string | null>(db, 'director_tecnico', null)
  return typeof dt === 'string' ? dt : dt?.nombre ? `${dt.nombre}${dt.cqfp ? ` (CQFP ${dt.cqfp})` : ''}` : null
}
