import type { Db } from '../../db/client'
import { getDb } from '../../db/client'
import { broadcast, handle } from '../../ipc/registry'
import { log } from '../../logger'
import { getSession } from '../../session'
import { getMeta } from '../../services/settings'
import { getSecret, setSecret } from '../../services/secrets'
import { getSyncStatus, setSyncStatus } from '../../services/sync/status'
import { isCaptureEnabled, runOp } from '../../sync/capture'
import { writeAudit } from '../../services/audit'
import { AppError } from '@shared/errors'
import type { CloudStatus } from '@shared/ipc/contract'
import { reindexProduct } from '../products/service'
import { verifyOwnPassword } from '../auth/service'
import { needsSetup, withSetupLock } from '../setup/service'
import { capLocalOnlyCredentials } from '../users/service'
import {
  connectFirstPc,
  joinExisting,
  previewJoin,
  probeProject,
  rememberOfflineLogin,
  renewOfflineLogin,
  signInPerson,
  type CloudConfig,
  type CloudStore,
  type PersonSession
} from './core'
import { SyncRunner } from './runner'

/**
 * Pegamento con Electron de la nube: credenciales cifradas (safeStorage), el motor en segundo plano y los canales IPC.
 * Sin nube configurada (una sola PC) nada de esto corre.
 */

const SECRET_KEY = 'nube.config'

const store: CloudStore = {
  load(): CloudConfig | null {
    try {
      const raw = getSecret(getDb(), SECRET_KEY)
      return raw ? (JSON.parse(raw) as CloudConfig) : null
    } catch (e) {
      log.error('No se pudieron leer las credenciales de la nube', e)
      return null
    }
  },
  save(cfg) {
    setSecret(getDb(), SECRET_KEY, JSON.stringify(cfg))
  },
  clear() {
    setSecret(getDb(), SECRET_KEY, null)
  }
}

let runner: SyncRunner | null = null
let cached: CloudConfig | null = null
/** Avance de una conexión en curso (lo muestra la pantalla). */
let progress: { step: string; done: number | null } | null = null
let connecting = false

function config(): CloudConfig | null {
  cached ??= store.load()
  return cached
}

function onStatus(s: ReturnType<typeof getSyncStatus>): void {
  setSyncStatus(s)
  broadcast('sync.status', s)
}

function startRunner(db: Db): SyncRunner {
  if (runner) return runner
  runner = new SyncRunner({
    db,
    config,
    permissions: () => getSession()?.permissions ?? null,
    onStatus,
    onError: (msg, err) => log.warn(`Nube: ${msg}`, err instanceof Error ? err.message : ''),
    onProductsChanged: (ids) => {
      for (const id of ids) {
        try {
          reindexProduct(db, id)
        } catch (e) {
          log.warn('No se pudo reindexar un producto descargado', e)
        }
      }
    },
    onSecurityChanged: () => {
      try {
        securityChangedHook?.()
      } catch (e) {
        log.warn('No se pudo refrescar la sesión tras descargar cambios de usuarios', e)
      }
    }
  })
  runner.start()
  return runner
}

/** Lo registra el módulo de sesión: refresca permisos o cierra la sesión si el usuario fue desactivado en otra PC. */
let securityChangedHook: (() => void) | null = null
export function setSecurityChangedHook(fn: () => void): void {
  securityChangedHook = fn
}

/** Al arrancar la app: si esta PC ya está conectada, arranca la sincronización. */
export function startCloudIfConfigured(db: Db): void {
  if (getMeta(db, 'nube.estado') !== 'conectada' || !isCaptureEnabled(db) || !config()) return
  // PCs conectadas antes de esta versión: sus usuarios previos a la nube reciben 30 días desde hoy (una sola vez).
  const capped = capLocalOnlyCredentials(db)
  if (capped > 0) log.info(`Ingreso sin internet de ${capped} usuario(s) previos a la nube: ahora vence a los 30 días`)
  startRunner(db)
  log.info('Sincronización con la nube iniciada')
}

export async function stopCloud(): Promise<void> {
  await runner?.stop().catch(() => undefined)
  runner = null
}

export function isCloudConnected(db: Db): boolean {
  return getMeta(db, 'nube.estado') === 'conectada' && config() !== null
}

/** Tras una operación local: sube pronto (sin esperar al siguiente ciclo). */
export function cloudNudge(): void {
  runner?.syncSoon()
}

// ---------- Ingreso en línea ----------

const ONLINE_LOGIN_TIMEOUT_MS = 10_000
const TIMEOUT = Symbol('tiempo agotado')

/**
 * Espera el ingreso en línea con un límite. Si llega tarde (ya se respondió al usuario), la sesión sobrante se cierra:
 * nunca queda un cliente de Supabase colgado.
 */
function signInWithLimit(p: Promise<PersonSession | null>): Promise<PersonSession | null | typeof TIMEOUT> {
  let timedOut = false
  p.then((late) => {
    if (timedOut && late) void late.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
  }).catch(() => undefined)
  return Promise.race([
    p,
    new Promise<typeof TIMEOUT>((r) =>
      setTimeout(() => {
        timedOut = true
        r(TIMEOUT)
      }, ONLINE_LOGIN_TIMEOUT_MS).unref()
    )
  ])
}

interface LocalCred {
  valid_until: string
  locked_until: string | null
}

function localCredential(db: Db, username: string): LocalCred | undefined {
  return db.$client
    .prepare('SELECT c.valid_until, c.locked_until FROM local_credentials c JOIN profiles p ON p.id = c.profile_id WHERE p.username = ? AND p.deleted_at IS NULL')
    .get(username) as LocalCred | undefined
}

/** El bloqueo por 5 intentos fallidos también vale para la validación en línea (no se salta con la nube). */
function assertNotLocked(cred: LocalCred | undefined, now = Date.now()): void {
  if (cred?.locked_until && cred.locked_until > new Date(now).toISOString()) {
    throw new AppError('BLOQUEADO', 'Usuario bloqueado por intentos fallidos. Espere unos minutos o pida al administrador que lo desbloquee.')
  }
}

async function onlineSignIn(db: Db, username: string, password: string, mode: 'guardar' | 'renovar' = 'guardar'): Promise<PersonSession | null> {
  const cfg = config()
  if (!cfg) return null
  const person = await signInPerson(cfg.url, cfg.publishableKey, username, password)
  if (!person) return null
  // Usuario creado en otra PC que todavía no llegó: se descarga antes de seguir.
  const known = () => db.$client.prepare('SELECT 1 FROM profiles WHERE id = ? AND deleted_at IS NULL').get(person.profileId)
  if (!known() && runner) await runner.tick(true)
  if (!known()) {
    await person.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
    return null
  }
  try {
    if (mode === 'guardar') await rememberOfflineLogin(db, person.profileId, password)
    else await renewOfflineLogin(db, person.profileId, password)
  } catch (e) {
    await person.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
    throw e
  }
  return person
}

/** Entrega la sesión en línea al motor si corresponde al usuario que ingresó; si no (o `userId` es null), la cierra. */
function adopt(person: PersonSession | null, userId: string | null): void {
  if (person && person.profileId === userId && getSession()?.userId === userId) void runner?.setPerson(person)
  else if (person) void person.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
}

/**
 * Antes del ingreso local. Si el usuario no tiene credencial local vigente en esta PC (PC nueva, o venció el plazo sin
 * internet), lo valida en la nube y la guarda. Si ya la tiene, el ingreso es local e inmediato y la validación en línea
 * corre después en segundo plano (renueva el plazo y habilita las autorizaciones de seguridad).
 */
export async function cloudBeforeLogin(db: Db, username: string, password: string): Promise<(sessionUserId: string | null) => void> {
  if (!isCloudConnected(db)) return () => undefined
  const cred = localCredential(db, username)
  if (!cred || cred.valid_until < new Date().toISOString()) {
    assertNotLocked(cred)
    let result: PersonSession | null | typeof TIMEOUT
    try {
      result = await signInWithLimit(onlineSignIn(db, username, password))
    } catch (e) {
      log.warn('Ingreso en línea no disponible', e instanceof Error ? e.message : e)
      result = TIMEOUT
    }
    if (result === TIMEOUT) {
      throw new AppError(
        'SIN_CONEXION',
        cred
          ? 'Su acceso sin internet venció y no hay conexión con la nube. Conéctese a internet para ingresar.'
          : 'Es la primera vez que ingresa en esta PC: se necesita internet para validar su usuario.'
      )
    }
    const person = result
    return (userId) => adopt(person, userId)
  }
  return (userId) => {
    if (!userId) return
    void (async () => {
      try {
        const person = await signInWithLimit(onlineSignIn(db, username, password, 'renovar'))
        if (person !== TIMEOUT) adopt(person, userId)
      } catch {
        // Sin internet: sigue trabajando con el ingreso local.
      }
    })()
  }
}

/**
 * La contraseña no coincidió con la de ESTA PC. Puede que el usuario la haya cambiado en otra PC: si la nube la
 * acepta, se guarda la nueva y se reintenta el ingreso. El intento fallido ya quedó contado en el bloqueo local.
 */
export async function cloudRetryLogin(db: Db, username: string, password: string): Promise<boolean> {
  if (!isCloudConnected(db)) return false
  const cred = localCredential(db, username)
  if (!cred) return false
  try {
    assertNotLocked(cred)
    const person = await signInWithLimit(onlineSignIn(db, username, password))
    if (person === TIMEOUT || !person) return false
    await person.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
    return true
  } catch {
    return false
  }
}

export function cloudOnLogout(): void {
  void runner?.setPerson(null)
}

/** Un administrador fijó la contraseña de un usuario (alta o restablecimiento): se crea o actualiza su cuenta en la nube. */
export function cloudAccountChanged(profileId: string, username: string, password: string): void {
  if (!runner) return
  runner.forgetLost(profileId)
  runner.queueAccount({ kind: 'account', profileId, username, password })
}

/** La persona cambió su propia contraseña: se actualiza su cuenta entrando con la anterior. */
export function cloudOwnPasswordChanged(profileId: string, username: string, current: string, next: string): void {
  if (!runner) return
  runner.forgetLost(profileId)
  runner.queueOwnPassword(profileId, username, current, next)
}

export function cloudAccountActive(profileId: string, active: boolean): void {
  runner?.queueAccount({ kind: active ? 'enable' : 'disable', profileId })
}

// ---------- Canales ----------

function cloudStatus(db: Db): CloudStatus {
  const cfg = config()
  const state = getMeta(db, 'nube.estado')
  const terminalId = getMeta(db, 'terminal_id')
  const terminal = terminalId
    ? (db.$client.prepare('SELECT name FROM terminals WHERE id = ?').get(terminalId) as { name: string } | undefined)
    : undefined
  const counts = runner?.counts() ?? { pending: 0, rejected: 0, inbox: 0, stuck: 0 }
  return {
    connected: state === 'conectada' && cfg !== null,
    resumable: (state === 'importando' || state === 'descargando') && cfg !== null,
    url: cfg?.url ?? null,
    terminalName: terminal?.name ?? null,
    scopes: cfg?.scopes ?? [],
    sync: getSyncStatus(),
    ...counts,
    lastError: runner?.lastError ?? null,
    onlineUser: runner?.personProfileId() === getSession()?.userId && !!runner?.personProfileId(),
    pendingAccounts: runner?.pendingAccountTasks() ?? 0,
    lostAccounts: (runner?.lostAccounts() ?? []).map((a) => a.username ?? 'usuario'),
    accountProblem: runner?.accountProblem() ?? null,
    connecting,
    progress
  }
}

async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (connecting) throw new AppError('CONFLICTO', 'Ya hay una conexión con la nube en curso.')
  connecting = true
  try {
    return await fn()
  } finally {
    connecting = false
    progress = null
  }
}

const report = (step: string, done?: number) => {
  progress = { step, done: done ?? null }
}

export function registerCloudHandlers(): void {
  handle('cloud.status', () => cloudStatus(getDb()))

  handle('cloud.probe', async ({ url, publishableKey }) => {
    await probeProject(url, publishableKey)
  })

  handle('cloud.connect', async (input, ctx) => {
    const db = getDb()
    const s = ctx.session
    if (!s) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
    if (isCloudConnected(db)) throw new AppError('CONFLICTO', 'Esta PC ya está conectada a la nube.')
    const owner = db.$client.prepare('SELECT username FROM profiles WHERE id = ?').get(s.userId) as { username: string }
    await exclusive(async () => {
      // La contraseña se verifica primero en esta PC (es la que tendrá en la nube).
      await verifyOwnPassword(db, s, input.password)
      cached = null
      const engine = await connectFirstPc(db, store, { profileId: s.userId, username: owner.username }, input, report)
      await engine.close()
      cached = null
      await runOp(db, { opType: 'sistema.sesion', authorId: s.userId, terminalId: s.terminalId }, () =>
        writeAudit(db, { userId: s.userId, action: 'nube.conectar', entity: 'terminals', entityId: s.terminalId, after: { url: input.url } })
      )
      startRunner(db)
      const person = await signInPerson(config()!.url, config()!.publishableKey, owner.username, input.password).catch(() => null)
      if (person) await runner?.setPerson(person)
    })
    log.info('PC conectada a la nube')
    return cloudStatus(db)
  })

  handle('cloud.syncNow', async () => {
    if (!runner) throw new AppError('REGLA_NEGOCIO', 'Esta PC no está conectada a la nube.')
    try {
      await runner.syncNow()
    } catch (e) {
      throw new AppError('SIN_CONEXION', e instanceof Error ? e.message : String(e))
    }
    return cloudStatus(getDb())
  })

  // Asistente de primer arranque: unir esta PC a una farmacia que ya está en la nube.
  handle('setup.joinPreview', async (input) => {
    if (!needsSetup(getDb())) throw new AppError('CONFLICTO', 'Esta instalación ya está configurada.')
    return previewJoin(input)
  })

  handle('setup.join', (input) =>
    withSetupLock(async () => {
      const db = getDb()
      const estado = getMeta(db, 'nube.estado')
      // Se revisa DENTRO del candado: nadie pudo configurar la PC mientras tanto.
      if (estado === 'conectada' || (!needsSetup(db) && estado !== 'descargando' && estado !== 'enrolando')) {
        throw new AppError('CONFLICTO', 'Esta instalación ya está configurada.')
      }
      await exclusive(async () => {
        cached = null
        try {
          const engine = await joinExisting(db, store, input, report)
          await engine.close()
        } finally {
          cached = null
        }
        startRunner(db)
      })
      log.info('PC unida a una farmacia existente')
    })
  )

  handle('setup.joinProgress', () => (connecting ? progress : null))
}
