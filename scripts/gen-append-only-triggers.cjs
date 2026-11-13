// Regenera src/main/db/migrations/0002_solo_insercion.sql comparando TODAS las columnas de cada tabla.
// Uso: node scripts/gen-append-only-triggers.cjs  (solo antes de publicar la migración; nunca editar una ya publicada)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { drizzle } = require('drizzle-orm/better-sqlite3')
const { migrate } = require('drizzle-orm/better-sqlite3/migrator')

const DIR = 'src/main/db/migrations'
const TARGET = path.join(DIR, '0002_solo_insercion.sql')
const MUTABLE = new Set(['updated_at', 'synced_at'])
const TABLES = {
  inventory_movements: 'el kardex es de solo inserción',
  audit_log: 'la auditoría es de solo inserción',
  sales: 'las ventas no se modifican: se anulan con un evento',
  sale_items: 'las líneas de venta no se modifican',
  sale_item_lots: 'la asignación de lotes de una venta no se modifica',
  sale_payments: 'los pagos de una venta no se modifican',
  sale_voids: 'las anulaciones no se modifican',
  sale_returns: 'las devoluciones no se modifican',
  sale_return_items: 'las devoluciones no se modifican',
  controlled_records: 'el registro de controlados es de solo inserción'
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'))
fs.mkdirSync(path.join(tmp, 'meta'))
const journal = JSON.parse(fs.readFileSync(path.join(DIR, 'meta/_journal.json'), 'utf8'))
const before = journal.entries.filter((e) => e.idx < 2)
fs.writeFileSync(path.join(tmp, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: before }))
for (const e of before) fs.copyFileSync(path.join(DIR, `${e.tag}.sql`), path.join(tmp, `${e.tag}.sql`))
const db = new Database(':memory:')
migrate(drizzle({ client: db }), { migrationsFolder: tmp })

const header = [
  '-- Tablas append-only (kardex, auditoría, ventas y eventos financieros). Generado por',
  '-- scripts/gen-append-only-triggers.cjs. Solo pueden cambiar updated_at y synced_at; cualquier otra',
  '-- columna es inmutable. Borrar (incluido INSERT OR REPLACE, con recursive_triggers activo) solo se',
  '-- permite durante el borrado de datos de prueba (bandera allow_demo_wipe en local_meta).'
].join('\n')
const stmts = []
for (const [t, msg] of Object.entries(TABLES)) {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).filter((c) => !MUTABLE.has(c))
  if (cols.length === 0) throw new Error(`tabla sin columnas: ${t}`)
  stmts.push(`CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t}\nWHEN NOT (\n  ${cols.map((c) => `OLD.${c} IS NEW.${c}`).join('\n  AND ')}\n)\nBEGIN\n  SELECT RAISE(ABORT, '${msg}');\nEND;`)
  stmts.push(`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t}\nWHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'\nBEGIN\n  SELECT RAISE(ABORT, '${msg}');\nEND;`)
}
fs.writeFileSync(TARGET, `${header}\n${stmts.join('\n--> statement-breakpoint\n')}\n`)
fs.rmSync(tmp, { recursive: true, force: true })
console.log(`${stmts.length} triggers escritos en ${TARGET}`)
