import type { Db } from '../client'

export interface WipeSummary {
  deleted: Record<string, number>
  totalDeleted: number
}

/** Borrado completo de negocio, conservando la configuración de la instalación. */
export function wipeDemoData(db: Db): WipeSummary {
  return db.$client.transaction(() => {
    const sql = db.$client
    const deleted: Record<string, number> = {}
    sql.prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('allow_demo_wipe', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at").run(new Date().toISOString())
    // Hijos antes que padres, sin desactivar foreign_keys ni alterar los triggers.
    for (const table of [
      'outbox', 'held_sales', 'audit_log', 'einvoice_documents', 'controlled_records',
      'sale_return_items', 'sale_returns', 'sale_voids', 'prescriptions', 'sale_payments',
      'sale_item_lots', 'sale_item_costs', 'sale_items', 'sales',
      'payable_payments', 'payables', 'purchase_item_costs', 'purchase_items', 'purchases',
      'stock_count_items', 'stock_counts', 'transfer_items', 'transfers', 'stock_discrepancies',
      'movement_costs', 'inventory_movements', 'stock_balances', 'lots',
      'products_fts', 'price_history', 'product_barcodes', 'product_units', 'products', 'categories', 'laboratories',
      'customers', 'suppliers', 'cash_counts', 'cash_movements', 'cash_sessions', 'approvals'
    ]) deleted[table] = sql.prepare(`DELETE FROM ${table}`).run().changes
    // Solo las cuentas que la semilla registró como propias; jamás por prefijo de nombre.
    const meta = sql.prepare("SELECT value FROM local_meta WHERE key = 'demo_profile_ids'").get() as { value: string } | undefined
    const demoIds = meta ? (JSON.parse(meta.value) as unknown) : []
    if (!Array.isArray(demoIds) || !demoIds.every((id) => typeof id === 'string')) throw new Error('Registro de cuentas demo inválido')
    deleted.local_credentials = 0
    deleted.profiles = 0
    for (const id of demoIds as string[]) {
      sql.prepare('DELETE FROM pin_attempts WHERE profile_id = ?').run(id)
      deleted.local_credentials += sql.prepare('DELETE FROM local_credentials WHERE profile_id = ?').run(id).changes
      deleted.profiles += sql.prepare('DELETE FROM profiles WHERE id = ?').run(id).changes
    }
    sql.prepare('UPDATE document_series SET next_number = 1, updated_at = ?, synced_at = NULL').run(new Date().toISOString())
    sql.prepare("DELETE FROM local_meta WHERE key IN ('allow_demo_wipe', 'demo_data', 'demo_profile_ids')").run()
    return { deleted, totalDeleted: Object.values(deleted).reduce((s, n) => s + n, 0) }
  })()
}
