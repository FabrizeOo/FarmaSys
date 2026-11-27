import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Db } from '../../db/client'
import { AppError } from '@shared/errors'
import { newId } from '@shared/ids'
import { getMeta, getSetting, setMeta } from '../../services/settings'
import { getInstallation, hardwareFingerprint, machineName } from '../../services/installation'
import { setCaptureEnabled } from '../../sync/capture'
import { PULL_ORDER, SyncEngine, type CloudCredentials, type PullScope } from '../../sync/engine'
import { hashSecret, verifySecret } from '../auth/passwords'
import { rebuildSearchIndex } from '../products/service'
import { capLocalOnlyCredentials } from '../users/service'

/**
 * Conexión de esta PC con Supabase (docs/SYNC_FASE10.md §5), sin dependencias de Electron (testeable contra la nube real).
 * Las credenciales se guardan a través de un `CloudStore` (en la app: cifradas con safeStorage).
 */

export const EMAIL_DOMAIN = 'farmasys.invalid'
export const personEmail = (username: string): string => `${username.trim().toLowerCase()}@${EMAIL_DOMAIN}`

export const ALL_SCOPES: readonly PullScope[] = PULL_ORDER
/** Días que vale el ingreso sin internet tras un ingreso en línea (CLAUDE.md §4: login offline). */
export const DEFAULT_OFFLINE_DAYS = 30

export interface CloudConfig extends CloudCredentials {
  /** Alcances de descarga autorizados al enrolar esta PC. */
  scopes: PullScope[]
}

export interface CloudStore {
  load(): CloudConfig | null
  save(cfg: CloudConfig): void
  clear(): void
}

const NET_TIMEOUT_MS = 20_000

/** Mensaje entendible para errores de red o de Supabase (nunca el error técnico crudo). */
export function friendlyCloudError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/fetch failed|network|ENOTFOUND|ECONN|ETIMEDOUT|aborted|timeout/i.test(msg)) {
    return 'No hay conexión con la nube. Revise el internet de esta PC e intente de nuevo.'
  }
  if (/Invalid login credentials/i.test(msg)) return 'Usuario o contraseña incorrectos en la nube.'
  if (/Invalid API key|apikey|JWT/i.test(msg)) return 'La dirección o la clave pública de Supabase no son correctas.'
  // Mensajes ya pensados para el usuario (los de la app y los de las Edge Functions, en español).
  if (/^(No se pudo|No hay|La |El |Las |Esta |Este |Su |Solo |Usuario|Ya |Falló|Código|Datos|Primero|Es la|Una PC|Sin permiso|Lista)/.test(msg)) return msg
  return 'La nube respondió con un error inesperado. Se reintentará automáticamente.'
}

export function normalizeUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, '')
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(u)) {
    throw new AppError('VALIDACION', 'La dirección debe tener la forma https://xxxx.supabase.co', { url: 'Dirección inválida' })
  }
  return u
}

/** Llama a una Edge Function. Con `jwt`, como esa persona; sin él, solo con la clave pública. */
export async function callFunction<T>(url: string, key: string, name: string, body: unknown, jwt?: string): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(`${url}/functions/v1/${name}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${jwt ?? key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    })
  } catch (e) {
    throw new AppError('SIN_CONEXION', friendlyCloudError(e))
  } finally {
    clearTimeout(timer)
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T
  if (!res.ok) {
    if (res.status === 404 && !data.error) throw new AppError('REGLA_NEGOCIO', 'Las funciones de FarmaSys no están instaladas en este proyecto de Supabase (vea GUIA_SUPABASE.md).')
    // Los mensajes de las funciones están en español; un error interno (p. ej. de base de datos) se reemplaza por uno genérico.
    throw new AppError(res.status === 403 ? 'SIN_PERMISO' : 'REGLA_NEGOCIO', data.error ? friendlyCloudError(new Error(data.error)) : `La nube respondió con un error (${res.status}).`)
  }
  return data
}

// ---------- Sesión en línea de una persona ----------

export interface PersonSession {
  client: SupabaseClient
  profileId: string
  username: string
  accessToken: string
}

/** Ingresa en la nube como persona. Devuelve null si la contraseña no es válida en la nube; lanza si no hay conexión. */
export async function signInPerson(url: string, key: string, username: string, password: string): Promise<PersonSession | null> {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false } })
  let result
  try {
    result = await client.auth.signInWithPassword({ email: personEmail(username), password })
  } catch (e) {
    throw new AppError('SIN_CONEXION', friendlyCloudError(e))
  }
  const { data, error } = result
  if (error) {
    if (error.status === 400 || /Invalid login credentials/i.test(error.message)) return null
    throw new AppError('SIN_CONEXION', friendlyCloudError(error))
  }
  const meta = data.user.app_metadata as { kind?: string; profile_id?: string }
  if (meta.kind !== 'person' || !meta.profile_id) {
    await client.auth.signOut({ scope: 'local' }).catch(() => undefined)
    return null
  }
  return { client, profileId: meta.profile_id, username: username.trim().toLowerCase(), accessToken: data.session.access_token }
}

/** Token vigente de la persona (el cliente lo renueva solo). */
export async function personToken(p: PersonSession): Promise<string> {
  const { data } = await p.client.auth.getSession()
  return data.session?.access_token ?? p.accessToken
}

/**
 * Tras un ingreso en línea correcto: guarda (o renueva) el hash local de la contraseña para poder ingresar sin internet
 * en esta PC durante `auth.offline_dias` desde AHORA (también convierte una credencial "solo local" sin vencimiento al
 * plazo de la nube). No toca el bloqueo por intentos fallidos. Nunca se sincroniza.
 */
export async function rememberOfflineLogin(db: Db, profileId: string, password: string, now = Date.now()): Promise<void> {
  const sql = db.$client
  const row = sql
    .prepare('SELECT r.key FROM profiles p JOIN roles r ON r.id = p.role_id WHERE p.id = ? AND p.deleted_at IS NULL')
    .get(profileId) as { key: string } | undefined
  if (!row) return
  const days = getSetting<number>(db, 'auth.offline_dias', DEFAULT_OFFLINE_DAYS)
  const hash = await hashSecret(password)
  const at = new Date(now).toISOString()
  const until = new Date(now + days * 86_400_000).toISOString()
  sql
    .prepare(
      `INSERT INTO local_credentials (profile_id, password_hash, permissions_snapshot, role_key, valid_until, failed_attempts, last_online_auth_at, updated_at)
       VALUES (?, ?, '[]', ?, ?, 0, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET password_hash = excluded.password_hash, role_key = excluded.role_key,
         valid_until = excluded.valid_until, last_online_auth_at = excluded.last_online_auth_at, updated_at = excluded.updated_at`
    )
    .run(profileId, hash, row.key, until, at, at)
}

/** Reanudar una conexión a medias solo con el MISMO proyecto (si no, se mezclarían datos de dos farmacias). */
function assertSameProject(cfg: CloudConfig, url: string, key: string): void {
  if (cfg.url !== url || cfg.publishableKey !== key) {
    throw new AppError('CONFLICTO', `La conexión anterior quedó a medias con otro proyecto (${cfg.url}). Use la misma dirección y clave para continuar.`, {
      url: 'Proyecto distinto al de la conexión anterior'
    })
  }
}

/**
 * Validación en línea en segundo plano (el usuario ya ingresó con su credencial local): solo renueva el plazo sin
 * internet, y solo si la contraseña local sigue siendo la misma (si la cambió mientras tanto, no se pisa la nueva).
 */
export async function renewOfflineLogin(db: Db, profileId: string, password: string, now = Date.now()): Promise<void> {
  const sql = db.$client
  const cred = sql.prepare('SELECT password_hash FROM local_credentials WHERE profile_id = ?').get(profileId) as { password_hash: string } | undefined
  if (!cred || !(await verifySecret(cred.password_hash, password))) return
  const days = getSetting<number>(db, 'auth.offline_dias', DEFAULT_OFFLINE_DAYS)
  const at = new Date(now).toISOString()
  sql
    .prepare('UPDATE local_credentials SET valid_until = ?, last_online_auth_at = ?, updated_at = ? WHERE profile_id = ? AND password_hash = ?')
    .run(new Date(now + days * 86_400_000).toISOString(), at, at, profileId, cred.password_hash)
}

// ---------- Primera PC: crear la organización en la nube ----------

export interface ConnectInput {
  url: string
  publishableKey: string
  bootstrapCode: string
  /** Contraseña del administrador que conecta (será también su contraseña en la nube). */
  password: string
}

export interface Progress {
  (step: string, done?: number): void
}

/**
 * Conecta la PC que ya trabaja sola: crea la organización (Edge Function `bootstrap`), sube toda su historia y la activa.
 * Reanudable: si se corta, repetir con los mismos datos continúa donde quedó.
 */
export async function connectFirstPc(
  db: Db,
  store: CloudStore,
  owner: { profileId: string; username: string },
  input: ConnectInput,
  progress: Progress = () => undefined
): Promise<SyncEngine> {
  const url = normalizeUrl(input.url)
  const key = input.publishableKey.trim()
  const sql = db.$client
  const inst = getInstallation(db)
  if (!inst.branchId || !inst.terminalId) throw new AppError('REGLA_NEGOCIO', 'Esta PC no tiene sucursal o caja configurada.')
  const ruc = getSetting<string>(db, 'ruc', '')
  const name = getSetting<string>(db, 'razon_social', '') || getSetting<string>(db, 'nombre_comercial', '') || 'Farmacia'
  if (!/^\d{11}$/.test(ruc)) throw new AppError('REGLA_NEGOCIO', 'Primero registre el RUC de la farmacia.')
  const terminal = sql.prepare('SELECT name FROM terminals WHERE id = ?').get(inst.terminalId) as { name: string } | undefined
  const series = sql
    .prepare('SELECT doc_type, series FROM document_series WHERE terminal_id = ? AND deleted_at IS NULL ORDER BY doc_type, series')
    .all(inst.terminalId) as { doc_type: string; series: string }[]

  let cfg = store.load()
  if (cfg && getMeta(db, 'nube.estado') === 'importando') assertSameProject(cfg, url, key)
  if (!cfg || getMeta(db, 'nube.estado') !== 'importando') {
    progress('Creando la farmacia en la nube…')
    const res = await callFunction<{ terminal_email: string; terminal_password: string }>(url, key, 'bootstrap', {
      code: input.bootstrapCode.trim(),
      ruc,
      name,
      owner: { profile_id: owner.profileId, username: owner.username, password: input.password },
      terminal: { id: inst.terminalId, name: terminal?.name ?? machineName(), fingerprint: hardwareFingerprint(), branch_id: inst.branchId },
      series
    })
    cfg = { url, publishableKey: key, terminalEmail: res.terminal_email, terminalPassword: res.terminal_password, scopes: [...ALL_SCOPES] }
    store.save(cfg)
    setMeta(db, 'nube.estado', 'importando')
  }
  // Desde aquí, todo lo que se registre en esta PC queda en la cola de subida.
  setCaptureEnabled(db, true)
  setMeta(db, 'cloud_mode', '1')
  const current = cfg
  const engine = new SyncEngine(db, () => current)
  try {
    progress('Subiendo los datos de esta PC…', 0)
    await engine.importAll((done) => progress('Subiendo los datos de esta PC…', done))
    progress('Activando la farmacia en la nube…')
    await engine.finishBootstrap()
    await engine.pullAll(current.scopes)
  } catch (e) {
    await engine.close().catch(() => undefined)
    throw e
  }
  setMeta(db, 'nube.estado', 'conectada')
  // Solo tras activar con éxito (si la conexión queda a medias, nadie debe quedar sin poder entrar para reanudarla):
  // los usuarios creados antes de conectar dejan de tener ingreso sin internet sin vencimiento, 30 días desde ahora.
  capLocalOnlyCredentials(db)
  return engine
}

// ---------- PC nueva: unirse a una farmacia existente ----------

export interface JoinInput {
  url: string
  publishableKey: string
  username: string
  password: string
  terminalName: string
  /** 'caja': solo datos generales (no baja costos ni compras). 'administracion': todo. */
  kind: 'caja' | 'administracion'
  /** Sucursal elegida (si la farmacia tiene varias). */
  branchId?: string | null
}

export interface JoinPreview {
  branches: { id: string; name: string }[]
  defaultBranchId: string | null
  pharmacyName: string | null
}

/** Paso 1 del asistente: valida el acceso del administrador y lista las sucursales. */
export async function previewJoin(input: Pick<JoinInput, 'url' | 'publishableKey' | 'username' | 'password'>): Promise<JoinPreview> {
  const url = normalizeUrl(input.url)
  const person = await signInPerson(url, input.publishableKey.trim(), input.username, input.password)
  if (!person) throw new AppError('CREDENCIALES', 'Usuario o contraseña incorrectos en la nube.')
  try {
    const { data: branches, error } = await person.client.from('branches').select('id, name').is('deleted_at', null).order('name')
    if (error) throw new AppError('REGLA_NEGOCIO', friendlyCloudError(error))
    const { data: me } = await person.client.from('profiles').select('branch_id').eq('id', person.profileId).maybeSingle()
    const { data: rs } = await person.client.from('settings').select('value').in('key', ['nombre_comercial', 'razon_social']).limit(1)
    const all = (branches ?? []) as { id: string; name: string }[]
    const mine = (me as { branch_id: string | null } | null)?.branch_id ?? null
    const list = mine && all.some((b) => b.id === mine) ? all.filter((b) => b.id === mine) : all
    const raw = (rs as { value: unknown }[] | null)?.[0]?.value
    return { branches: list, defaultBranchId: mine ?? list[0]?.id ?? null, pharmacyName: typeof raw === 'string' ? raw : null }
  } finally {
    await person.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
  }
}

/**
 * Enrola esta PC (Edge Function `enroll-terminal`, la autoriza el administrador con su sesión) y descarga todo.
 * Solo en una instalación sin usuarios. Al terminar, el administrador puede ingresar con su usuario de la nube.
 */
export async function joinExisting(db: Db, store: CloudStore, input: JoinInput, progress: Progress = () => undefined): Promise<SyncEngine> {
  const url = normalizeUrl(input.url)
  const key = input.publishableKey.trim()
  progress('Verificando el usuario administrador…')
  const person = await signInPerson(url, key, input.username, input.password)
  if (!person) throw new AppError('CREDENCIALES', 'Usuario o contraseña incorrectos en la nube.')
  try {
    const estado = getMeta(db, 'nube.estado')
    let cfg = store.load()
    if (cfg && estado === 'descargando') assertSameProject(cfg, url, key)
    if (estado === 'enrolando' && getMeta(db, 'nube.url') !== url) {
      throw new AppError('CONFLICTO', 'El registro anterior de esta PC quedó a medias con otro proyecto. Use la misma dirección para continuar.', {
        url: 'Proyecto distinto al del intento anterior'
      })
    }
    if (!cfg || estado !== 'descargando') {
      // La identidad del intento se guarda ANTES de llamar a la nube: si se pierde la respuesta, el reintento reutiliza
      // la misma PC (el enrolamiento es idempotente) en vez de crear otra cuenta y otras series.
      const reuse = estado === 'enrolando'
      const savedBranch = getMeta(db, 'branch_id')
      const savedTerminal = getMeta(db, 'terminal_id')
      const branchId = await previewBranch(person, reuse && savedBranch ? savedBranch : (input.branchId ?? null))
      if (reuse && savedBranch && branchId !== savedBranch) {
        throw new AppError('CONFLICTO', 'El registro anterior de esta PC era para otra sucursal. Use un administrador de esa sucursal para continuar.')
      }
      const terminalId = reuse && savedTerminal ? savedTerminal : newId()
      const scopes: PullScope[] = input.kind === 'administracion' ? [...ALL_SCOPES] : ['general']
      setMeta(db, 'terminal_id', terminalId)
      setMeta(db, 'branch_id', branchId)
      setMeta(db, 'nube.url', url)
      setMeta(db, 'nube.estado', 'enrolando')
      progress('Registrando esta PC en la farmacia…')
      const res = await callFunction<{ terminal_email: string; terminal_password: string }>(
        url,
        key,
        'enroll-terminal',
        { terminal_id: terminalId, name: input.terminalName.trim() || machineName(), fingerprint: hardwareFingerprint(), branch_id: branchId, scopes },
        await personToken(person)
      )
      cfg = { url, publishableKey: key, terminalEmail: res.terminal_email, terminalPassword: res.terminal_password, scopes }
      store.save(cfg)
      setMeta(db, 'nube.estado', 'descargando')
    }
    setMeta(db, 'cloud_mode', '1')
    const current = cfg
    const engine = new SyncEngine(db, () => current)
    try {
      // Primero los datos generales (traen el perfil y el rol de quien autoriza); los alcances sensibles solo si esa
      // persona puede verlos (una PC de administración autorizada por alguien sin costos.ver no los baja ahora).
      progress('Descargando los datos de la farmacia…', 0)
      let total = await engine.pullScope('general')
      const perms = new Set(personPermissions(db, person.profileId))
      for (const scope of PULL_ORDER) {
        if (scope === 'general' || !current.scopes.includes(scope) || !perms.has(SCOPE_PERMISSION[scope])) continue
        progress('Descargando los datos de la farmacia…', total)
        total += await engine.pullScope(scope)
      }
      progress('Descargando los datos de la farmacia…', total)
      const exists = db.$client.prepare('SELECT 1 FROM profiles WHERE id = ? AND deleted_at IS NULL AND active = 1').get(person.profileId)
      if (!exists) throw new AppError('REGLA_NEGOCIO', 'Su usuario no llegó a esta PC. Intente de nuevo en unos minutos.')
      // La descarga escribe las tablas directamente: el índice de búsqueda (nombre, DCI, laboratorio) se arma al final.
      rebuildSearchIndex(db)
      setCaptureEnabled(db, true)
      await rememberOfflineLogin(db, person.profileId, input.password)
      setMeta(db, 'nube.estado', 'conectada')
    } catch (e) {
      await engine.close().catch(() => undefined)
      throw e
    }
    return engine
  } finally {
    await person.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
  }
}

async function previewBranch(person: PersonSession, wanted: string | null): Promise<string> {
  const { data, error } = await person.client.from('branches').select('id').is('deleted_at', null)
  if (error) throw new AppError('REGLA_NEGOCIO', friendlyCloudError(error))
  const ids = ((data ?? []) as { id: string }[]).map((b) => b.id)
  if (ids.length === 0) throw new AppError('REGLA_NEGOCIO', 'La farmacia en la nube todavía no tiene sucursales: conecte primero la PC principal.')
  const { data: me } = await person.client.from('profiles').select('branch_id').eq('id', person.profileId).maybeSingle()
  const mine = (me as { branch_id: string | null } | null)?.branch_id
  // Un administrador asignado a una sucursal solo agrega PCs a SU sucursal (su perfil no se descargaría en otra).
  if (mine && ids.includes(mine)) return mine
  if (wanted && ids.includes(wanted)) return wanted
  return ids[0]!
}

/** Permiso que necesita quien usa la PC para descargar cada alcance sensible. */
export const SCOPE_PERMISSION: Record<Exclude<PullScope, 'general'>, string> = {
  compras: 'compras.ver',
  auditoria: 'auditoria.ver',
  costos: 'costos.ver'
}

function personPermissions(db: Db, profileId: string): string[] {
  return (
    db.$client
      .prepare(
        `SELECT rp.permission FROM profiles p JOIN role_permissions rp ON rp.role_id = p.role_id AND rp.deleted_at IS NULL
         WHERE p.id = ? AND p.deleted_at IS NULL`
      )
      .all(profileId) as { permission: string }[]
  ).map((r) => r.permission)
}

// ---------- Autorizaciones y cuentas en línea ----------

/**
 * Operaciones privilegiadas (usuarios, roles, PIN, configuración) de esta persona que esperan su autorización en línea.
 * Sin ella el servidor las deja pendientes (una PC alterada no puede fabricarlas a nombre de otro).
 */
export function pendingPrivileged(db: Db, profileId: string, privilegedTypes: ReadonlySet<string>): string[] {
  const rows = db.$client
    .prepare("SELECT id, op_type, payload FROM outbox WHERE status = 'pendiente' ORDER BY created_at, id LIMIT 500")
    .all() as { id: string; op_type: string; payload: string }[]
  const out: string[] = []
  for (const r of rows) {
    const p = JSON.parse(r.payload) as { author_id: string | null; rows: { t: string }[] }
    if (p.author_id !== profileId) continue
    if (privilegedTypes.has(r.op_type) || p.rows.some((x) => x.t === 'profiles' || x.t === 'roles' || x.t === 'role_permissions')) out.push(r.id)
  }
  return out
}

export async function grantPrivileged(cfg: CloudConfig, person: PersonSession, opIds: string[]): Promise<number> {
  let granted = 0
  for (let i = 0; i < opIds.length; i += 100) {
    const chunk = opIds.slice(i, i + 100)
    await callFunction(cfg.url, cfg.publishableKey, 'admin-users', { action: 'grant', op_ids: chunk }, await personToken(person))
    granted += chunk.length
  }
  return granted
}

/** Crea o actualiza la cuenta de la nube de un usuario (para que pueda ingresar en otras PCs). */
export async function upsertPersonAccount(cfg: CloudConfig, person: PersonSession, profileId: string, username: string, password: string): Promise<void> {
  await callFunction(cfg.url, cfg.publishableKey, 'admin-users', { action: 'account', profile_id: profileId, username, password }, await personToken(person))
}

export async function enablePersonAccount(cfg: CloudConfig, person: PersonSession, profileId: string): Promise<void> {
  await callFunction(cfg.url, cfg.publishableKey, 'admin-users', { action: 'enable', profile_id: profileId }, await personToken(person))
}

export async function disablePersonAccount(cfg: CloudConfig, person: PersonSession, profileId: string): Promise<void> {
  await callFunction(cfg.url, cfg.publishableKey, 'admin-users', { action: 'disable', profile_id: profileId }, await personToken(person))
}

/** Valida dirección y clave pública antes de pedir más datos (rápido, sin cuenta). */
export async function probeProject(urlRaw: string, key: string): Promise<void> {
  const url = normalizeUrl(urlRaw)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT_MS)
  try {
    const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key.trim() }, signal: ctrl.signal })
    if (res.status === 401 || res.status === 403) throw new AppError('VALIDACION', 'La clave pública no corresponde a este proyecto.', { publishableKey: 'Clave inválida' })
    if (!res.ok) throw new AppError('REGLA_NEGOCIO', `El proyecto de Supabase respondió con un error (${res.status}).`)
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('SIN_CONEXION', friendlyCloudError(e))
  } finally {
    clearTimeout(timer)
  }
}
