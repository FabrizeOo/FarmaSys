import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '../../src/main/db/client'
import { seedDemoData } from '../../src/main/db/seed/seed'
import { changeOwnPassword, login } from '../../src/main/domains/auth/service'
import { createUser, updateUser } from '../../src/main/domains/users/service'
import { isCaptureEnabled, runOp } from '../../src/main/sync/capture'
import { getMeta } from '../../src/main/services/settings'
import type { Session } from '../../src/main/session'
import {
  connectFirstPc,
  joinExisting,
  previewJoin,
  rememberOfflineLogin,
  signInPerson,
  type CloudConfig,
  type CloudStore
} from '../../src/main/domains/cloud/core'
import { SyncRunner } from '../../src/main/domains/cloud/runner'
import { cloudEnv, localDb, resetCloud, sql } from './helpers'

/**
 * Flujos completos de la Fase 10 contra el proyecto de PRUEBAS, con las Edge Functions DESPLEGADAS (bootstrap,
 * enroll-terminal, admin-users): conectar la primera PC, unir una PC nueva, ingreso en línea y autorizaciones.
 */
const TODAY = '2026-11-26'
const count = (db: Db, q: string) => (db.$client.prepare(q).get() as { n: number }).n

function memoryStore(): CloudStore & { value: CloudConfig | null } {
  return {
    value: null,
    load() {
      return this.value
    },
    save(cfg) {
      this.value = cfg
    },
    clear() {
      this.value = null
    }
  }
}

describe.skipIf(!cloudEnv?.['BOOTSTRAP_CODE'])('Flujos de la nube con Edge Functions reales', () => {
  const pc1 = localDb()
  const pc2 = localDb()
  const store1 = memoryStore()
  const store2 = memoryStore()
  const url = () => cloudEnv!['SUPABASE_URL']!
  const key = () => cloudEnv!['SUPABASE_PUBLISHABLE_KEY']!
  let ownerId: string
  let runner1: SyncRunner | null = null

  beforeAll(async () => {
    await resetCloud()
    seedDemoData(pc1.db, { today: TODAY })
    ownerId = (pc1.db.$client.prepare("SELECT id FROM profiles WHERE username = 'demo.admin'").get() as { id: string }).id
  })

  afterAll(async () => {
    await runner1?.stop()
    pc1.close()
    pc2.close()
  })

  it('un código de arranque incorrecto no crea nada', async () => {
    await expect(
      connectFirstPc(pc1.db, memoryStore(), { profileId: ownerId, username: 'demo.admin' }, {
        url: url(), publishableKey: key(), bootstrapCode: 'codigo-equivocado-123', password: 'demo1234'
      })
    ).rejects.toThrow(/incorrecto/i)
    expect(await sql('SELECT 1 FROM private.org')).toEqual([])
    expect(isCaptureEnabled(pc1.db)).toBe(false)
  })

  it('la PC1 se conecta: crea la organización, sube todo y queda activa', async () => {
    const steps: string[] = []
    const engine = await connectFirstPc(
      pc1.db,
      store1,
      { profileId: ownerId, username: 'demo.admin' },
      { url: url(), publishableKey: key(), bootstrapCode: cloudEnv!['BOOTSTRAP_CODE']!, password: 'demo1234' },
      (s) => steps.push(s)
    )
    await engine.close()
    expect(steps.length).toBeGreaterThan(2)
    expect(getMeta(pc1.db, 'nube.estado')).toBe('conectada')
    expect(isCaptureEnabled(pc1.db)).toBe(true)
    const [org] = await sql<{ status: string }>('SELECT status FROM private.org')
    expect(org!.status).toBe('activa')
    const [cloud] = await sql<{ n: string }>('SELECT count(*) n FROM public.sales')
    expect(Number(cloud!.n)).toBe(count(pc1.db, 'SELECT count(*) n FROM sales'))
    // Repetir el arranque con el código ya usado no reinicia nada.
    await expect(
      connectFirstPc(pc1.db, memoryStore(), { profileId: ownerId, username: 'demo.admin' }, {
        url: url(), publishableKey: key(), bootstrapCode: cloudEnv!['BOOTSTRAP_CODE']!, password: 'demo1234'
      })
    ).rejects.toThrow(/ya fue creada/i)
  })

  it('el dueño ingresa en línea; un usuario sin cuenta en la nube no', async () => {
    expect(await signInPerson(url(), key(), 'demo.admin', 'demo1234')).not.toBeNull()
    expect(await signInPerson(url(), key(), 'demo.admin', 'mala-clave')).toBeNull()
    expect(await signInPerson(url(), key(), 'demo.cajero', 'demo1234')).toBeNull()
  })

  it('un usuario creado en la PC1 se autoriza en línea, sube y recibe su cuenta de la nube', async () => {
    const db = pc1.db
    const session: Session = await login(db, 'demo.admin', 'demo1234')
    runner1 = new SyncRunner({ db, config: () => store1.value, permissions: () => session.permissions, onStatus: () => undefined })
    const person = await signInPerson(url(), key(), 'demo.admin', 'demo1234')
    await runner1.setPerson(person)
    const roleId = (db.$client.prepare("SELECT id FROM roles WHERE key = 'cajero'").get() as { id: string }).id
    const id = await runOp(db, { opType: 'users.create', authorId: session.userId, terminalId: session.terminalId }, () =>
      createUser(db, session, { fullName: 'Cajera Nueva', username: 'cajera.nueva', roleId, password: 'clave-segura-1', pin: null, cqfp: null })
    )
    runner1.queueAccount({ kind: 'account', profileId: id, username: 'cajera.nueva', password: 'clave-segura-1' })
    await runner1.tick(true)
    expect(runner1.lastError).toBeNull()
    expect(db.$client.prepare("SELECT status FROM outbox WHERE op_type = 'users.create'").get()).toEqual({ status: 'confirmada' })
    expect(runner1.pendingAccountTasks()).toBe(0)
    const [p] = await sql<{ username: string; auth_user_id: string | null }>('SELECT username, auth_user_id FROM public.profiles WHERE id = $1', [id])
    expect(p!.username).toBe('cajera.nueva')
    expect(p!.auth_user_id).not.toBeNull()
    expect(await signInPerson(url(), key(), 'cajera.nueva', 'clave-segura-1')).not.toBeNull()
  })

  it('una PC nueva se une como caja: descarga todo menos costos y el administrador puede ingresar sin internet', async () => {
    const preview = await previewJoin({ url: url(), publishableKey: key(), username: 'demo.admin', password: 'demo1234' })
    expect(preview.branches.length).toBeGreaterThanOrEqual(1)
    await expect(previewJoin({ url: url(), publishableKey: key(), username: 'demo.admin', password: 'mala' })).rejects.toThrow(/incorrectos/i)

    const engine = await joinExisting(pc2.db, store2, {
      url: url(), publishableKey: key(), username: 'demo.admin', password: 'demo1234', terminalName: 'Caja 2', kind: 'caja', branchId: preview.defaultBranchId
    })
    await engine.close()
    expect(store2.value?.scopes).toEqual(['general'])
    expect(getMeta(pc2.db, 'nube.estado')).toBe('conectada')
    expect(isCaptureEnabled(pc2.db)).toBe(true)
    for (const t of ['products', 'lots', 'sales', 'profiles']) {
      expect(count(pc2.db, `SELECT count(*) n FROM ${t}`), t).toBe(count(pc1.db, `SELECT count(*) n FROM ${t}`))
    }
    // La búsqueda por nombre/DCI funciona sin reiniciar la app.
    expect(count(pc2.db, 'SELECT count(*) n FROM products_fts')).toBe(count(pc2.db, 'SELECT count(*) n FROM products WHERE deleted_at IS NULL'))
    expect(count(pc2.db, 'SELECT count(*) n FROM movement_costs')).toBe(0)
    expect(count(pc2.db, 'SELECT count(*) n FROM purchases')).toBe(0)
    const terminalId = getMeta(pc2.db, 'terminal_id')!
    expect(count(pc2.db, `SELECT count(*) n FROM document_series WHERE terminal_id = '${terminalId}'`)).toBeGreaterThan(0)
    // Ingreso local con la contraseña validada en línea.
    const s = await login(pc2.db, 'demo.admin', 'demo1234')
    expect(s.userId).toBe(ownerId)
  })

  it('en la PC nueva, la cajera creada en la PC1 ingresa tras validar en línea', async () => {
    await expect(login(pc2.db, 'cajera.nueva', 'clave-segura-1')).rejects.toThrow()
    const person = await signInPerson(url(), key(), 'cajera.nueva', 'clave-segura-1')
    expect(person).not.toBeNull()
    await rememberOfflineLogin(pc2.db, person!.profileId, 'clave-segura-1')
    const s = await login(pc2.db, 'cajera.nueva', 'clave-segura-1')
    expect(s.permissions.has('costos.ver')).toBe(false)
    const cred = pc2.db.$client.prepare('SELECT valid_until FROM local_credentials WHERE profile_id = ?').get(person!.profileId) as { valid_until: string }
    expect(cred.valid_until > new Date().toISOString()).toBe(true)
    await person!.client.auth.signOut({ scope: 'local' })
  })

  it('una PC no se puede enrolar con la sesión de una cajera', async () => {
    await expect(
      joinExisting(localDb().db, memoryStore(), {
        url: url(), publishableKey: key(), username: 'cajera.nueva', password: 'clave-segura-1', terminalName: 'Intrusa', kind: 'administracion', branchId: null
      })
    ).rejects.toThrow(/administrador/i)
  })

  it('la cajera cambia su propia contraseña sin administrador: la nube la actualiza entrando con la anterior', async () => {
    const db = pc1.db
    const s1 = await login(db, 'cajera.nueva', 'clave-segura-1')
    await runOp(db, { opType: 'auth.changePassword', authorId: s1.userId, terminalId: s1.terminalId }, () =>
      changeOwnPassword(db, s1, 'clave-segura-1', 'clave-segura-2')
    )
    runner1!.queueAccount({ kind: 'self', profileId: s1.userId, username: 'cajera.nueva', current: 'clave-segura-1', next: 'clave-segura-2' })
    await runner1!.tick(true)
    expect(runner1!.pendingAccountTasks()).toBe(0)
    expect(await signInPerson(url(), key(), 'cajera.nueva', 'clave-segura-1')).toBeNull()
    const p = await signInPerson(url(), key(), 'cajera.nueva', 'clave-segura-2')
    expect(p).not.toBeNull()
    await p!.client.auth.signOut({ scope: 'local' })
  })

  it('desactivar a la cajera en la PC1 bloquea su ingreso en línea y cierra su acceso en la PC2; reactivarla lo devuelve', async () => {
    const db = pc1.db
    const admin = await login(db, 'demo.admin', 'demo1234')
    const cajera = db.$client.prepare("SELECT id, role_id FROM profiles WHERE username = 'cajera.nueva'").get() as { id: string; role_id: string }
    const setActive = (active: boolean) =>
      runOp(db, { opType: 'users.update', authorId: admin.userId, terminalId: admin.terminalId }, () =>
        updateUser(db, admin, { id: cajera.id, fullName: 'Cajera Nueva', roleId: cajera.role_id, active, cqfp: null })
      )
    await setActive(false)
    runner1!.queueAccount({ kind: 'disable', profileId: cajera.id })
    await runner1!.tick(true)
    expect(runner1!.accountProblem()).toBeNull()
    expect(runner1!.pendingAccountTasks()).toBe(0)
    expect(await signInPerson(url(), key(), 'cajera.nueva', 'clave-segura-2')).toBeNull()

    // La PC2 descarga el cambio y avisa (para cerrar la sesión abierta de la cajera).
    let security = 0
    const e2 = new SyncRunner({ db: pc2.db, config: () => store2.value, permissions: () => null, onStatus: () => undefined, onSecurityChanged: () => security++ })
    await e2.tick(true)
    await e2.stop()
    expect(security).toBeGreaterThan(0)
    expect(pc2.db.$client.prepare('SELECT active FROM profiles WHERE id = ?').get(cajera.id)).toEqual({ active: 0 })
    await expect(login(pc2.db, 'cajera.nueva', 'clave-segura-1')).rejects.toThrow()

    await setActive(true)
    runner1!.queueAccount({ kind: 'enable', profileId: cajera.id })
    await runner1!.tick(true)
    expect(runner1!.pendingAccountTasks()).toBe(0)
    const back = await signInPerson(url(), key(), 'cajera.nueva', 'clave-segura-2')
    expect(back).not.toBeNull()
    await back!.client.auth.signOut({ scope: 'local' })
  })
})
