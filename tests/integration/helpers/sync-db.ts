import { expect } from 'vitest'
import type { Db } from '../../../src/main/db/client'
import { setCaptureEnabled, type OutboxPayload } from '../../../src/main/sync/capture'
import { SYNC_OPS } from '../../../src/main/sync/ops'
import { salesDb, AT } from './catalog-db'

/** SQLite real migrada; las identidades y series se siembran antes de activar la captura. */
export async function syncDb(enabled = true) {
  const fixture = await salesDb()
  if (enabled) setCaptureEnabled(fixture.db, true, AT)
  return fixture
}

export function count(db: Db, table: string): number {
  return (db.$client.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
}

export function outbox(db: Db): { id: string; payload_hash: string; payload: OutboxPayload }[] {
  const rows = db.$client.prepare('SELECT id, payload_hash, payload FROM outbox ORDER BY rowid').all() as {
    id: string; payload_hash: string; payload: string
  }[]
  return rows.map(r => ({ ...r, payload: JSON.parse(r.payload) as OutboxPayload }))
}

/** Comprueba TODAS las filas contra el contrato; la presencia de tablas se exige aparte a mano. */
export function expectAllowed(payload: OutboxPayload, channel: string) {
  expect(payload.op_type).toBe(channel)
  expect(payload.author_id).toBe('owner')
  expect(payload.terminal_id).toBe('terminal')
  expect(payload.rows.length).toBeGreaterThan(0)
  const spec = SYNC_OPS[channel]!
  for (const { t, r } of payload.rows) {
    expect(spec.tables, `Tabla no declarada para ${channel}: ${t}`).toContain(t)
    if (t === 'inventory_movements' && spec.movements) {
      expect(spec.movements, `Movimiento no declarado para ${channel}: ${String(r.type)}`).toContain(r.type)
    }
    expect(r).not.toHaveProperty('synced_at')
  }
}

export function insertCategory(db: Db, id: string, name = id) {
  db.$client.prepare('INSERT INTO categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, AT, AT)
}

/** Datos de nube construidos a mano, sin toCloudRow/toLocalRow como oráculo. */
export const common = (id: string) => ({ id, branch_id: null, created_at: AT, updated_at: AT, deleted_at: null })
export const categoryRow = (id: string) => ({ ...common(id), name: id, margin_bp: 3000 })
export const productRow = (id: string, categoryId: string | null = null) => ({
  ...common(id), internal_code: id, name: `Producto ${id}`, dci: null, concentration: null,
  dosage_form: null, presentation: null, laboratory_id: null, category_id: categoryId,
  sanitary_registration: null, digemid_code: null, sale_condition: 'libre', tax_affectation: 'gravado',
  base_unit_name: 'tableta', min_stock_base: 0, shelf_location: null, equivalence_key: null,
  is_generic: true, active: true, notes: null
})

export const change = (seq: number, tbl: string, data: Record<string, unknown>) => ({
  seq, tbl, row_id: String(data.id), data
})

/** Barrera explícita: ninguna prueba depende del reloj ni de setTimeout. */
export function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}
