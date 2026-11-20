import { createHash } from 'node:crypto'
import type { Db } from '../db/client'
import { SYNC_TABLES } from './manifest'
import { LOCAL_SETTING_KEYS, LOCAL_SETTING_PREFIXES } from './ops'

/**
 * Triggers de captura (docs/SYNC_FASE10.md §1), generados desde el manifiesto. Se INSTALAN solo al conectar la nube:
 * una farmacia de una sola PC no paga ningún costo por fila. Si una actualización de la app cambia el esquema,
 * se reinstalan (la huella del SQL se guarda en local_meta).
 */
export function captureTriggerStatements(): string[] {
  const out: string[] = []
  for (const t of SYNC_TABLES) {
    const json = t.columns.filter((c) => c.name !== 'synced_at').map((c) => `'${c.name}', NEW.${c.name}`).join(', ')
    let when = 'fs_capture_on()'
    if (t.name === 'settings') {
      const keys = LOCAL_SETTING_KEYS.map((k) => `'${k}'`).join(', ')
      const prefixes = LOCAL_SETTING_PREFIXES.map((p) => ` AND NEW.key NOT LIKE '${p}%'`).join('')
      when += ` AND NEW.key NOT IN (${keys})${prefixes}`
    }
    for (const ev of ['INSERT', 'UPDATE'] as const) {
      out.push(
        `CREATE TRIGGER sync_cap_${t.name}_${ev.toLowerCase()} AFTER ${ev} ON ${t.name} WHEN ${when} BEGIN ` +
          `INSERT INTO sync_capture (op_id, tbl, row_id, data) VALUES (fs_current_op(), '${t.name}', NEW.id, json_object(${json})); END`
      )
    }
  }
  return out
}

const META_KEY = 'sync.triggers'

function fingerprint(statements: string[]): string {
  return createHash('sha256').update(statements.join('\n')).digest('hex').slice(0, 16)
}

function dropAll(db: Db): void {
  const names = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sync_cap_%'").all() as { name: string }[]
  for (const { name } of names) db.$client.exec(`DROP TRIGGER IF EXISTS "${name}"`)
}

/** Instala (o reinstala si cambió el esquema) los triggers de captura, en una transacción. */
export function installCaptureTriggers(db: Db, at = new Date().toISOString()): void {
  const statements = captureTriggerStatements()
  const fp = fingerprint(statements)
  const sql = db.$client
  const current = sql.prepare('SELECT value FROM local_meta WHERE key = ?').get(META_KEY) as { value: string } | undefined
  if (current?.value === fp) return
  sql.transaction(() => {
    dropAll(db)
    for (const s of statements) sql.exec(s)
    sql
      .prepare('INSERT INTO local_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(META_KEY, fp, at)
  })()
}

/** Quita los triggers (desconectar la nube). */
export function removeCaptureTriggers(db: Db): void {
  db.$client.transaction(() => {
    dropAll(db)
    db.$client.prepare('DELETE FROM local_meta WHERE key = ?').run(META_KEY)
  })()
}
