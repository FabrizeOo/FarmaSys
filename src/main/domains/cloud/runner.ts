import type { Db } from '../../db/client'
import type { SyncStatus } from '@shared/ipc/contract'
import { SYNC_OPS } from '../../sync/ops'
import { recoverOrphans } from '../../sync/capture'
import { PULL_ORDER, SyncEngine, type PullScope } from '../../sync/engine'
import { setActiveEngine } from '../../sync/runtime'
import { getMeta, setMeta } from '../../services/settings'
import {
  disablePersonAccount,
  enablePersonAccount,
  friendlyCloudError,
  grantPrivileged,
  pendingPrivileged,
  SCOPE_PERMISSION,
  signInPerson,
  upsertPersonAccount,
  type CloudConfig,
  type PersonSession
} from './core'

/**
 * Sincronización en segundo plano: sube el outbox y baja los cambios de otras PCs. Nunca bloquea la interfaz
 * (red asíncrona, transacciones SQLite cortas); los errores solo cambian el indicador y se reintentan con espera creciente.
 */

const TICK_MS = 15_000
const PULL_EVERY_MS = 60_000
const MAX_BACKOFF_MS = 10 * 60_000
/** Filas descargadas que fallaron tantas veces que ya no se reintentan solas (requieren revisión). */
const STUCK_INBOX_ATTEMPTS = 20
const ACCOUNTS_META = 'nube.cuentas'

const PRIVILEGED_TYPES: ReadonlySet<string> = new Set(Object.entries(SYNC_OPS).filter(([, s]) => s.privileged).map(([k]) => k))

export interface RunnerDeps {
  db: Db
  config: () => CloudConfig | null
  /** Permisos de quien usa la PC ahora (null = nadie: solo datos generales). */
  permissions: () => ReadonlySet<string> | null
  onStatus: (s: SyncStatus) => void
  onError?: (msg: string, err: unknown) => void
  onProductsChanged?: (ids: string[]) => void
  /** Llegaron cambios de usuarios, roles o permisos: refrescar (o cerrar) la sesión abierta. */
  onSecurityChanged?: () => void
  now?: () => number
}

/**
 * Cambios en la cuenta de la nube de una persona. Las contraseñas viven SOLO en memoria; en disco queda una marca sin
 * contraseña (para saber, tras reiniciar, qué usuarios necesitan que se repita el cambio).
 *  - account: un administrador fija la contraseña (alta o restablecimiento).
 *  - self: la persona cambió la suya; se entra con la anterior para fijar la nueva (no necesita a un administrador).
 *  - enable/disable: activar o bloquear su ingreso.
 */
export type AccountTask =
  | { kind: 'account'; profileId: string; username: string; password: string }
  | { kind: 'self'; profileId: string; username: string; current: string; next: string }
  | { kind: 'enable' | 'disable'; profileId: string }

interface AccountMark {
  kind: AccountTask['kind']
  profileId: string
  username?: string
}

const slot = (t: { kind: AccountTask['kind']; profileId: string }) => `${t.kind === 'enable' || t.kind === 'disable' ? 'estado' : 'clave'}|${t.profileId}`

export class SyncRunner {
  readonly engine: SyncEngine
  private timer: NodeJS.Timeout | null = null
  private busy: Promise<void> | null = null
  private lastPullAt = 0
  private failures = 0
  private retryAt = 0
  private lastSyncAt: string | null = null
  private online = true
  lastError: string | null = null
  private accountError: string | null = null
  private person: PersonSession | null = null
  private accountTasks: AccountTask[] = []
  private listening = false
  private stopped = false

  constructor(private readonly deps: RunnerDeps) {
    this.engine = new SyncEngine(deps.db, () => deps.config())
    if (deps.onProductsChanged) this.engine.onProductsChanged = deps.onProductsChanged
    if (deps.onSecurityChanged) this.engine.onSecurityChanged = deps.onSecurityChanged
    // Activar/bloquear no lleva contraseña: sobrevive a un reinicio.
    for (const m of this.marks()) if (m.kind === 'enable' || m.kind === 'disable') this.accountTasks.push({ kind: m.kind, profileId: m.profileId })
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  start(): void {
    this.stopped = false
    setActiveEngine(this.engine)
    this.publish()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref?.()
    void this.tick(true)
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.busy?.catch(() => undefined)
    await this.engine.close()
    setActiveEngine(null)
    await this.setPerson(null)
  }

  /** Sesión en línea de la persona que ingresó (para autorizar sus operaciones privilegiadas). */
  async setPerson(p: PersonSession | null): Promise<void> {
    const old = this.person
    this.person = p
    if (old && old !== p) await old.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
    if (p) this.syncSoon()
  }

  personProfileId(): string | null {
    return this.person?.profileId ?? null
  }

  // ---------- Cuentas de la nube ----------

  private marks(): AccountMark[] {
    try {
      return JSON.parse(getMeta(this.deps.db, ACCOUNTS_META) ?? '[]') as AccountMark[]
    } catch {
      return []
    }
  }

  private saveMarks(marks: AccountMark[]): void {
    setMeta(this.deps.db, ACCOUNTS_META, JSON.stringify(marks))
  }

  /** Encola un cambio de cuenta (reemplaza uno anterior incompatible del mismo usuario: p. ej. bloquear → activar). */
  queueAccount(task: AccountTask): void {
    const key = slot(task)
    this.accountTasks = this.accountTasks.filter((t) => slot(t) !== key)
    this.accountTasks.push(task)
    const mark: AccountMark = { kind: task.kind, profileId: task.profileId, ...('username' in task ? { username: task.username } : {}) }
    this.saveMarks([...this.marks().filter((m) => slot(m) !== key), mark])
    this.syncSoon()
  }

  /**
   * Cambio de la propia contraseña. Si ya había uno sin enviar (A→B y ahora B→C), la nube todavía conoce A: se conserva
   * esa como "anterior" y solo cambia el destino.
   */
  queueOwnPassword(profileId: string, username: string, current: string, next: string): void {
    const prev = this.accountTasks.find((t): t is Extract<AccountTask, { kind: 'self' }> => t.kind === 'self' && t.profileId === profileId)
    this.queueAccount({ kind: 'self', profileId, username, current: prev ? prev.current : current, next })
  }

  /** Cambios de cuenta todavía sin enviar a la nube. */
  pendingAccountTasks(): number {
    return this.marks().length
  }

  /** Usuarios cuyo cambio de contraseña se perdió al cerrar la app (hay que repetirlo). */
  lostAccounts(): { profileId: string; username: string | null }[] {
    const live = new Set(this.accountTasks.map(slot))
    return this.marks()
      .filter((m) => !live.has(slot(m)))
      .map((m) => ({ profileId: m.profileId, username: m.username ?? null }))
  }

  private done(task: AccountTask): void {
    // Solo se retira ESTA tarea (pudieron encolar otra del mismo usuario mientras se enviaba).
    if (!this.accountTasks.includes(task)) return
    this.accountTasks = this.accountTasks.filter((t) => t !== task)
    const key = slot(task)
    if (!this.accountTasks.some((t) => slot(t) === key)) this.saveMarks(this.marks().filter((m) => slot(m) !== key))
  }

  /** Olvida las marcas perdidas de un usuario (p. ej. cuando el administrador vuelve a fijar su contraseña). */
  forgetLost(profileId: string): void {
    const live = new Set(this.accountTasks.map(slot))
    this.saveMarks(this.marks().filter((m) => m.profileId !== profileId || live.has(slot(m))))
  }

  // ---------- Ciclo ----------

  /** Dispara un ciclo pronto (tras una venta, al volver internet, al ingresar). */
  syncSoon(): void {
    this.retryAt = 0
    setTimeout(() => void this.tick(), 500).unref?.()
  }

  /** Ciclo completo ahora (botón "Sincronizar ahora"); espera a que termine. */
  async syncNow(): Promise<void> {
    this.retryAt = 0
    await this.tick(true)
    if (this.lastError) throw new Error(this.lastError)
  }

  private scopes(): PullScope[] {
    const allowed = this.deps.config()?.scopes ?? ['general']
    const perms = this.deps.permissions()
    return PULL_ORDER.filter((s) => allowed.includes(s) && (s === 'general' || (perms !== null && perms.has(SCOPE_PERMISSION[s]))))
  }

  tick(forcePull = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.busy) return this.busy
    if (this.now() < this.retryAt) return Promise.resolve()
    this.busy = this.cycle(forcePull).finally(() => {
      this.busy = null
      this.publish()
    })
    return this.busy
  }

  private async cycle(forcePull: boolean): Promise<void> {
    const cfg = this.deps.config()
    if (!cfg) return
    try {
      recoverOrphans(this.deps.db)
      if (this.engine.pendingCount() > 0) this.publish(true)
      try {
        await this.grantOwn(cfg)
      } catch (e) {
        // Sin autorización (sesión vencida, permisos retirados): lo demás se sincroniza igual; esas quedan pendientes.
        this.deps.onError?.(`No se pudieron autorizar cambios de seguridad: ${friendlyCloudError(e)}`, e)
      }
      if (this.engine.pendingCount() > 0) await this.engine.pushAll()
      await this.runAccountTasks(cfg)
      if (forcePull || this.now() - this.lastPullAt >= PULL_EVERY_MS) {
        await this.engine.pullAll(this.scopes())
        this.lastPullAt = this.now()
      }
      if (!this.listening) {
        this.listening = true
        await this.engine
          .listen(() => {
            this.lastPullAt = 0
            this.syncSoon()
          })
          .catch(() => {
            this.listening = false
          })
      }
      this.online = true
      this.failures = 0
      this.lastError = null
      this.lastSyncAt = new Date(this.now()).toISOString()
    } catch (e) {
      this.failures++
      this.online = false
      this.lastError = friendlyCloudError(e)
      this.retryAt = this.now() + Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** Math.min(this.failures, 6))
      // La sesión de la cuenta de máquina pudo vencer: se reabre en el siguiente intento.
      await this.engine.close().catch(() => undefined)
      this.listening = false
      this.deps.onError?.(this.lastError, e)
    }
  }

  private async grantOwn(cfg: CloudConfig): Promise<void> {
    if (!this.person) return
    const ids = pendingPrivileged(this.deps.db, this.person.profileId, PRIVILEGED_TYPES)
    if (ids.length === 0) return
    await grantPrivileged(cfg, this.person, ids)
    // Las que ya se intentaron quedaron con espera: ahora que están autorizadas, se reintentan de inmediato.
    const stmt = this.deps.db.$client.prepare("UPDATE outbox SET next_attempt_at = NULL WHERE id = ? AND status = 'pendiente'")
    for (const id of ids) stmt.run(id)
  }

  private async runAccountTasks(cfg: CloudConfig): Promise<void> {
    // Se procesa una foto de la lista: lo que se encole mientras tanto no se pierde.
    const batch = [...this.accountTasks]
    if (batch.length === 0) {
      this.accountError = null
      return
    }
    let error: string | null = null
    for (const t of batch) {
      try {
        if (t.kind === 'self') {
          // La persona cambió su contraseña: entra con la anterior (la que conoce la nube) y fija la nueva.
          const me = await signInPerson(cfg.url, cfg.publishableKey, t.username, t.current)
          if (!me) {
            // La nube no reconoce la anterior (p. ej. la cambió en otra PC): no se puede completar solo.
            this.done(t)
            this.saveMarks([...this.marks(), { kind: 'account', profileId: t.profileId, username: t.username }])
            error = `La contraseña de ${t.username} en la nube no coincide: pida al administrador que la restablezca.`
            continue
          }
          try {
            await upsertPersonAccount(cfg, me, t.profileId, t.username, t.next)
          } finally {
            await me.client.auth.signOut({ scope: 'local' }).catch(() => undefined)
          }
        } else {
          if (!this.person) continue // Esperan a que un administrador ingrese con internet.
          if (t.kind === 'disable') await disablePersonAccount(cfg, this.person, t.profileId)
          else if (t.kind === 'enable') await enablePersonAccount(cfg, this.person, t.profileId)
          else if (t.kind === 'account') await upsertPersonAccount(cfg, this.person, t.profileId, t.username, t.password)
        }
        this.done(t)
      } catch (e) {
        // "sincronice primero": el perfil aún no subió (p. ej. espera autorización). Se reintenta en el próximo ciclo.
        error = `No se pudo actualizar la cuenta en la nube: ${friendlyCloudError(e)}`
        this.deps.onError?.(error, e)
      }
    }
    this.accountError = error
  }

  counts(): { pending: number; rejected: number; inbox: number; stuck: number } {
    const sql = this.deps.db.$client
    return {
      pending: this.engine.pendingCount(),
      rejected: (sql.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'rechazada'").get() as { n: number }).n,
      inbox: this.engine.inboxCount(),
      stuck: (sql.prepare('SELECT COUNT(*) AS n FROM sync_inbox WHERE attempts >= ?').get(STUCK_INBOX_ATTEMPTS) as { n: number }).n
    }
  }

  /** Mensaje del último problema con las cuentas (no impide el resto de la sincronización). */
  accountProblem(): string | null {
    return this.accountError
  }

  /** Cosas que requieren revisión aunque todo lo demás esté al día. */
  attention(): number {
    const c = this.counts()
    return c.rejected + c.stuck + this.lostAccounts().length
  }

  status(syncing = false): SyncStatus {
    const pending = this.engine.pendingCount()
    const state: SyncStatus['state'] = syncing
      ? 'sincronizando'
      : !this.online
        ? 'sin_conexion'
        : pending > 0
          ? 'pendiente'
          : this.attention() > 0
            ? 'atencion'
            : 'sincronizado'
    return { state, pending: state === 'atencion' ? this.attention() : pending, lastSyncAt: this.lastSyncAt }
  }

  private publish(syncing = false): void {
    try {
      this.deps.onStatus(this.status(syncing))
    } catch {
      // La base pudo cerrarse al salir de la app.
    }
  }
}
