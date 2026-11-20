// Utilidades comunes de las Edge Functions de FarmaSys (Deno). La clave secreta SOLO existe aquí, como secreto de Supabase.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2'

export const EMAIL_DOMAIN = 'farmasys.invalid'
export const personEmail = (username: string) => `${username.trim().toLowerCase()}@${EMAIL_DOMAIN}`
export const terminalEmail = (terminalId: string) => `terminal-${terminalId}@${EMAIL_DOMAIN}`

export function admin(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('FARMASYS_SECRET_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) throw new Error('Falta configurar SUPABASE_URL y la clave secreta de la función')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

export function fail(message: string, status = 400): Response {
  return json({ error: message }, status)
}

/** Comparación en tiempo constante (códigos de arranque). */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  return diff === 0
}

export function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** Busca un usuario de Auth por correo (pocas cuentas por proyecto: se recorre la lista). */
export async function findUserByEmail(sb: SupabaseClient, email: string): Promise<{ id: string } | null> {
  for (let page = 1; page < 50; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw error
    const u = data.users.find((x) => x.email?.toLowerCase() === email.toLowerCase())
    if (u) return { id: u.id }
    if (data.users.length < 200) return null
  }
  return null
}

/** Crea la cuenta o, si ya existe (reintento), actualiza su contraseña y metadatos. Devuelve el id. */
export async function upsertUser(
  sb: SupabaseClient, email: string, password: string, appMetadata: Record<string, unknown>
): Promise<string> {
  const created = await sb.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: appMetadata })
  if (!created.error) return created.data.user.id
  const existing = await findUserByEmail(sb, email)
  if (!existing) throw created.error
  const { error } = await sb.auth.admin.updateUserById(existing.id, { password, app_metadata: appMetadata, ban_duration: 'none' })
  if (error) throw error
  return existing.id
}

export interface Caller {
  authId: string
  profileId: string
  branchId: string | null
  permissions: string[]
}

/** Persona que llama (JWT en Authorization), activa, con su perfil y permisos según la nube. */
export async function caller(sb: SupabaseClient, req: Request): Promise<Caller> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw new Error('Falta la sesión')
  const { data, error } = await sb.auth.getUser(token)
  if (error || !data.user) throw new Error('Sesión inválida')
  if (data.user.app_metadata?.['kind'] === 'terminal') throw new Error('Una PC no puede administrar')
  const { data: info, error: e2 } = await sb.rpc('admin_caller', { p_auth: data.user.id })
  if (e2) throw e2
  const c = info as { profile_id: string; branch_id: string | null; active: boolean; permissions: string[]; org: { status: string } | null } | null
  if (!c || !c.active) throw new Error('Usuario sin perfil activo en la nube')
  if (c.org?.status !== 'activa') throw new Error('La organización no está activa')
  return { authId: data.user.id, profileId: c.profile_id, branchId: c.branch_id, permissions: c.permissions }
}
