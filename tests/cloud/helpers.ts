import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { openDatabase, type Db } from '../../src/main/db/client'
import { runMigrations } from '../../src/main/db/migrate'

/**
 * Pruebas contra el proyecto de Supabase de PRUEBAS. Las credenciales viven FUERA del repositorio
 * (%USERPROFILE%/.farmasys-dev/supabase.env). Sin ese archivo, estas pruebas se omiten.
 * La clave secreta solo se usa aquí para simular las Edge Functions (bootstrap, enrolamiento); la app nunca la tiene.
 */
const ENV_FILE = join(homedir(), '.farmasys-dev', 'supabase.env')

export const cloudEnv: Record<string, string> | null = existsSync(ENV_FILE)
  ? Object.fromEntries(
      readFileSync(ENV_FILE, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l && !l.startsWith('#') && l.includes('='))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()])
    )
  : null

export function pgClient(): pg.Client {
  const e = cloudEnv!
  return new pg.Client({
    host: e['SUPABASE_DB_HOST'], port: Number(e['SUPABASE_DB_PORT']), database: e['SUPABASE_DB_NAME'],
    user: e['SUPABASE_DB_USER'], password: e['SUPABASE_DB_PASSWORD'], ssl: { rejectUnauthorized: false }
  })
}

export function adminClient(): SupabaseClient {
  return createClient(cloudEnv!['SUPABASE_URL']!, cloudEnv!['SUPABASE_SECRET_KEY']!, { auth: { persistSession: false, autoRefreshToken: false } })
}

export function publicClient(): SupabaseClient {
  return createClient(cloudEnv!['SUPABASE_URL']!, cloudEnv!['SUPABASE_PUBLISHABLE_KEY']!, { auth: { persistSession: false, autoRefreshToken: false } })
}

/** Deja el proyecto de pruebas vacío (datos y cuentas de FarmaSys); el esquema queda intacto. */
export async function resetCloud(): Promise<void> {
  const c = pgClient()
  await c.connect()
  try {
    const { rows } = await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
    const tables = rows.map((r: { tablename: string }) => `public.${r.tablename}`)
    tables.push('private.org', 'private.terminals_auth', 'private.series_owners', 'private.sync_ops', 'private.privileged_grants', 'private.sync_conflicts')
    await c.query(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY`)
  } finally {
    await c.end()
  }
  const admin = adminClient()
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw error
    for (const u of data.users) if (u.email?.endsWith('@farmasys.invalid')) await admin.auth.admin.deleteUser(u.id)
    if (data.users.length < 200) break
  }
}

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = pgClient()
  await c.connect()
  try {
    return (await c.query(text, params)).rows as T[]
  } finally {
    await c.end()
  }
}

export interface TerminalAccount {
  terminalId: string
  email: string
  password: string
  authId: string
}

/** Cuenta de máquina de una PC (lo que hacen las Edge Functions bootstrap/enroll-terminal). */
export async function createTerminalAccount(terminalId: string, branchId: string): Promise<TerminalAccount> {
  const email = `terminal-${terminalId}@farmasys.invalid`
  const password = randomBytes(24).toString('base64url')
  const { data, error } = await adminClient().auth.admin.createUser({
    email, password, email_confirm: true, app_metadata: { kind: 'terminal', terminal_id: terminalId, branch_id: branchId }
  })
  if (error) throw error
  return { terminalId, email, password, authId: data.user.id }
}

export async function createPersonAccount(username: string, password: string): Promise<string> {
  const { data, error } = await adminClient().auth.admin.createUser({
    email: `${username}@farmasys.invalid`, password, email_confirm: true, app_metadata: { kind: 'person' }
  })
  if (error) throw error
  return data.user.id
}

export function localDb(): { db: Db; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'farmasys-cloud-'))
  const db = openDatabase(join(dir, 'pc.db'))
  runMigrations(db, join(import.meta.dirname, '../../src/main/db/migrations'), (tag) => join(dir, `${tag}.bak`))
  return { db, close: () => { db.$client.close(); rmSync(dir, { recursive: true, force: true }) } }
}

export const uuid = randomUUID
