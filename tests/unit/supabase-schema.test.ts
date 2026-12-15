import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SYNC_TABLES, type SyncColumn } from '../../src/main/sync/manifest'
import { COLUMN_GUARDS, PRIVILEGED_TABLES, PULL_SCOPES, SYNC_OPS } from '../../src/main/sync/ops'
import { ipcContract } from '../../src/shared/ipc/contract'

/**
 * El esquema de Postgres se GENERA desde el esquema local (Drizzle). Este test falla si alguien cambia una tabla local
 * sin regenerar la migración de la nube. Para regenerar: GEN_SUPABASE=1 npx vitest run supabase-schema
 * (solo antes de publicar; una migración ya aplicada en producción nunca se edita: se agrega otra).
 */
const FILE = join(import.meta.dirname, '../../supabase/migrations/20261120000100_esquema_espejo.sql')

const RULES_FILE = join(import.meta.dirname, '../../supabase/migrations/20261120000300_reglas_generadas.sql')

/**
 * Operaciones agregadas DESPUÉS de publicar las reglas base: van en su propia migración (la base ya aplicada no se edita).
 * Archivo de migración → operaciones que inserta.
 */
const LATER_OPS: Record<string, string[]> = {
  '20261214000100_ops_datos_farmacia.sql': ['pharmacy.save', 'pharmacy.loadLogo', 'pharmacy.removeLogo']
}
const LATER = new Set(Object.values(LATER_OPS).flat())

const PG_TYPE: Record<SyncColumn['kind'], string> = { text: 'text', int: 'bigint', bool: 'boolean', json: 'jsonb' }

function literal(c: SyncColumn): string {
  if (c.default === null) return ''
  if (c.kind === 'bool') return ` DEFAULT ${c.default ? 'true' : 'false'}`
  if (c.kind === 'int') return ` DEFAULT ${Number(c.default)}`
  return ` DEFAULT '${String(c.default).replaceAll("'", "''")}'`
}

function generate(): string {
  const out = [
    '-- GENERADO por tests/unit/supabase-schema.test.ts desde el esquema Drizzle local. No editar a mano.',
    '-- Espejo de las tablas sincronizables. Sin claves foráneas (las operaciones de distintas PCs llegan en cualquier orden;',
    '-- la integridad referencial se valida en la PC). Nadie escribe directo: solo sync_push (SECURITY DEFINER).',
    ''
  ]
  for (const t of SYNC_TABLES) {
    const cols = t.columns
      .filter((c) => c.name !== 'synced_at')
      .map((c) => `  ${c.name} ${PG_TYPE[c.kind]}${c.primary ? ' PRIMARY KEY' : c.notNull ? ' NOT NULL' : ''}${literal(c)}`)
    out.push(`CREATE TABLE public.${t.name} (`, `${cols.join(',\n')}`, ');')
    for (const i of t.indexes) {
      out.push(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${i.name} ON public.${t.name} (${i.columns.join(', ')});`)
    }
    out.push(`ALTER TABLE public.${t.name} ENABLE ROW LEVEL SECURITY;`, `REVOKE ALL ON public.${t.name} FROM anon, authenticated;`, '')
  }
  return out.join('\n')
}

const q = (v: string | null) => (v === null ? 'NULL' : `'${v.replaceAll("'", "''")}'`)
const arr = (v: readonly string[] | undefined) => (v ? `ARRAY[${v.map((x) => q(x)).join(', ')}]::text[]` : 'NULL')

/** Permiso del tipo de operación = el acceso del canal IPC ('public'/'session' → sin permiso específico). */
function opPermission(op: string): string | null {
  const spec = (ipcContract as Record<string, { access: string } | undefined>)[op]
  if (!spec || spec.access === 'public' || spec.access === 'session') return null
  return spec.access
}

function generateRules(): string {
  const out = [
    '-- GENERADO por tests/unit/supabase-schema.test.ts desde src/main/sync/ops.ts, el manifiesto y el contrato IPC. No editar a mano.',
    '',
    '-- Catálogo de operaciones'
  ]
  for (const [op, spec] of Object.entries(SYNC_OPS)) {
    if (LATER.has(op)) continue
    out.push(`INSERT INTO private.op_types (op_type, permission, tables, movements, privileged) VALUES (${q(op)}, ${q(opPermission(op))}, ${arr(spec.tables)}, ${arr(spec.movements)}, ${spec.privileged ? 'true' : 'false'});`)
  }
  out.push('', '-- Guardias por columna')
  for (const g of COLUMN_GUARDS) {
    const free = g.insertFree === undefined ? 'NULL' : `'${JSON.stringify(g.insertFree)}'::jsonb`
    out.push(`INSERT INTO private.column_guards (tbl, col, permission, allow_self, never, on_insert, insert_free) VALUES (${q(g.table)}, ${q(g.column)}, ${q(g.permission)}, ${!!g.self}, ${!!g.never}, ${!!g.onInsert}, ${free});`)
  }
  out.push('', '-- Reglas por tabla, GRANT de lectura y políticas RLS (lectura directa del dashboard remoto; nadie escribe directo)')
  for (const t of SYNC_TABLES) {
    const read = PULL_SCOPES[t.name]
    out.push(`INSERT INTO private.table_rules (tbl, append_only, global, scope, permission, privileged) VALUES (${q(t.name)}, ${t.appendOnly}, ${t.global}, ${q(read?.scope ?? 'general')}, ${q(read?.permission ?? null)}, ${PRIVILEGED_TABLES.includes(t.name)});`)
    if (t.name === 'profiles') {
      const cols = t.columns.filter((c) => c.name !== 'synced_at' && c.name !== 'pin_hash').map((c) => c.name)
      out.push(`GRANT SELECT (${cols.join(', ')}) ON public.profiles TO authenticated;`)
    } else {
      out.push(`GRANT SELECT ON public.${t.name} TO authenticated;`)
    }
    const perm = read ? ` AND app.has_permission(${q(read.permission)})` : ''
    out.push(`CREATE POLICY lectura ON public.${t.name} FOR SELECT TO authenticated USING (app.can_read_branch(branch_id)${perm});`)
  }
  out.push('')
  return out.join('\n')
}

it('las reglas generadas (operaciones, guardias, RLS) coinciden con el código', () => {
  const sql = generateRules()
  if (process.env['GEN_SUPABASE'] === '1') writeFileSync(RULES_FILE, sql, 'utf8')
  expect(readFileSync(RULES_FILE, 'utf8').replaceAll('\r\n', '\n')).toBe(sql)
})

function opInsert(op: string): string {
  const spec = SYNC_OPS[op]!
  return `INSERT INTO private.op_types (op_type, permission, tables, movements, privileged) VALUES (${q(op)}, ${q(opPermission(op))}, ${arr(spec.tables)}, ${arr(spec.movements)}, ${spec.privileged ? 'true' : 'false'});`
}

it('las operaciones agregadas después tienen su migración propia y coinciden con el código', () => {
  for (const [file, ops] of Object.entries(LATER_OPS)) {
    const path = join(import.meta.dirname, '../../supabase/migrations', file)
    const sql = ['-- GENERADO por tests/unit/supabase-schema.test.ts (LATER_OPS). No editar a mano.', '', ...ops.map(opInsert), ''].join('\n')
    if (process.env['GEN_SUPABASE'] === '1') writeFileSync(path, sql, 'utf8')
    for (const op of ops) expect(op in SYNC_OPS, op).toBe(true)
    expect(readFileSync(path, 'utf8').replaceAll('\r\n', '\n')).toBe(sql)
  }
})

it('cada operación sincronizable existe en el contrato IPC o es de sistema, y solo usa tablas sincronizables', () => {
  const names = new Set(SYNC_TABLES.map((t) => t.name))
  for (const [op, spec] of Object.entries(SYNC_OPS)) {
    expect(op in ipcContract || op.startsWith('sistema.'), op).toBe(true)
    for (const t of spec.tables) expect(names.has(t), `${op} → ${t}`).toBe(true)
  }
  for (const g of COLUMN_GUARDS) {
    expect(SYNC_TABLES.find((t) => t.name === g.table)?.columns.map((c) => c.name), `${g.table}.${g.column}`).toContain(g.column)
  }
})

it('la migración espejo de Supabase coincide con el esquema local', () => {
  const sql = generate()
  const currentFile = join(import.meta.dirname, '../fixtures/supabase-current.sql')
  if (process.env['GEN_SUPABASE'] === '1') writeFileSync(currentFile, sql, 'utf8')
  const baseline = readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n')
  const delta = readFileSync(join(import.meta.dirname, '../../supabase/migrations/20261126000100_payable_op_id.sql'), 'utf8').replaceAll('\r\n', '\n')
  expect(delta).toBe('ALTER TABLE public.payable_payments ADD COLUMN op_id text;\nCREATE UNIQUE INDEX payable_payments_op_id_uq ON public.payable_payments (op_id);\n')
  const composed = baseline.replace('CREATE TABLE public.payable_payments (\n', 'CREATE TABLE public.payable_payments (\n  op_id text,\n').replace('ALTER TABLE public.payable_payments ENABLE', 'CREATE UNIQUE INDEX payable_payments_op_id_uq ON public.payable_payments (op_id);\nALTER TABLE public.payable_payments ENABLE')
  expect(composed).toBe(sql)
  expect(readFileSync(currentFile, 'utf8').replaceAll('\r\n', '\n')).toBe(sql)
})

it('toda tabla sincronizable tiene id, branch_id, fechas y borrado lógico', () => {
  for (const t of SYNC_TABLES) {
    for (const c of ['id', 'branch_id', 'created_at', 'updated_at', 'deleted_at']) {
      expect(t.columns.map((x) => x.name), `${t.name}.${c}`).toContain(c)
    }
  }
})
