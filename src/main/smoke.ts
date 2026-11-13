import { app, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rucCheckDigit } from '@shared/validators'
import { log } from './logger'

const SMOKE_USER = 'smoke.admin'
const SMOKE_PASSWORD = 'Smoke12345'
const SMOKE_PIN = '2468'
/** Variante con datos de prueba: cargar demo → ingresar → cola de revisión → borrar demo → vuelve el asistente. */
const DEMO = process.env['FARMASYS_SMOKE_DEMO'] === '1'

/**
 * Prueba de humo de punta a punta a través del preload real:
 * asistente (primer arranque) → ingreso → menú → modo configuración con PIN → cierre de sesión.
 * En el segundo arranque la base ya existe: debe ir directo al ingreso.
 */
export function runSmokeTest(win: BrowserWindow): void {
  const fail = (reason: string) => {
    log.error(`SMOKE FAIL: ${reason}`)
    app.exit(1)
  }
  const timer = setTimeout(() => fail('tiempo agotado'), 45_000)
  const shotsDir = process.env['FARMASYS_SMOKE_SHOTS']
  const shot = async (name: string) => {
    if (!shotsDir) return
    await new Promise((r) => setTimeout(r, 600))
    writeFileSync(join(shotsDir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  }
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>
  const waitFor = (selector: string) =>
    js<boolean>(`new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (document.querySelector(${JSON.stringify(selector)})) resolve(true);
        else if (Date.now() - started > 15000) resolve(false);
        else setTimeout(tick, 100);
      };
      tick();
    })`)
  const invoke = (channel: string, input?: unknown) =>
    js<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }>(
      `window.api.invoke(${JSON.stringify(channel)}, ${input === undefined ? 'undefined' : JSON.stringify(input)})`
    )

  const demoFlow = async () => {
    if (!(await waitFor('[data-screen="setup"]'))) return fail('demo: se esperaba el asistente')
    const seeded = await invoke('setup.loadDemo')
    if (!seeded.ok) return fail(`setup.loadDemo: ${JSON.stringify(seeded.error)}`)
    await js('location.reload()')
    if (!(await waitFor('[data-screen="login"]'))) return fail('demo: no apareció el ingreso')
    await shot('demo-01-ingreso')
    const login = await invoke('auth.login', { username: 'demo.admin', password: 'demo1234' })
    if (!login.ok) return fail(`demo login: ${JSON.stringify(login.error)}`)
    if (!(await waitFor('nav[aria-label="Menú principal"]'))) return fail('demo: el menú no se mostró')
    const pending = await invoke('approvals.pending')
    if (!pending.ok || !Array.isArray(pending.data) || pending.data.length === 0) return fail('demo: la cola de revisión está vacía')
    await shot('demo-02-inicio')
    const wipeLocked = await invoke('demo.wipe', { confirmation: 'BORRAR DATOS DE PRUEBA' })
    if (wipeLocked.error?.code !== 'MODO_CONFIGURACION') return fail('demo.wipe funcionó sin PIN')
    const unlock = await invoke('config.unlock', { pin: '1234' })
    if (!unlock.ok) return fail(`demo config.unlock: ${JSON.stringify(unlock.error)}`)
    await js('location.hash = "#/configuracion"')
    await shot('demo-03-configuracion')
    const wipe = await invoke('demo.wipe', { confirmation: 'BORRAR DATOS DE PRUEBA' })
    if (!wipe.ok) return fail(`demo.wipe: ${JSON.stringify(wipe.error)}`)
    // El usuario demo dejó de existir: la sesión se cierra y, sin usuarios reales, vuelve el asistente.
    if (!(await waitFor('[data-screen="setup"]'))) return fail('demo: tras borrar no volvió el asistente')
    const status = await invoke('auth.session')
    if (status.data !== null) return fail('demo: la sesión siguió abierta tras borrar')
    clearTimeout(timer)
    log.info('SMOKE OK: demo → ingreso → revisión → borrado → asistente')
    console.log('SMOKE OK')
    app.exit(0)
  }

  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning') log.warn(`[renderer ${event.level}] ${event.message}`)
  })
  win.webContents.on('preload-error', (_e, path, error) => log.error(`[preload] ${path}`, error))
  win.webContents.once('did-fail-load', (_e, code, desc) => fail(`no cargó (${code} ${desc})`))
  win.webContents.once('did-finish-load', () => {
    void (async () => {
      try {
        const steps: string[] = []
        if (!(await waitFor('[data-screen="setup"], [data-screen="login"]'))) return fail('no apareció el asistente ni el ingreso')
        if (DEMO) return await demoFlow()

        if (await js<boolean>('!!document.querySelector(\'[data-screen="setup"]\')')) {
          await shot('01-asistente')
          const base = '2060000001'
          const setup = await invoke('setup.complete', {
            pharmacy: {
              ruc: `${base}${rucCheckDigit(base)}`,
              razonSocial: 'Botica Prueba de Humo SAC',
              nombreComercial: 'Botica Humo',
              direccion: 'Av. Siempre Viva 123',
              distrito: 'Lima',
              telefono: '',
              autorizacionSanitaria: '',
              directorTecnico: { nombre: 'Q.F. Ana Prueba', cqfp: '12345' }
            },
            billing: { igvRateBp: 1800, boletaSeries: 'B001', facturaSeries: 'F001' },
            terminal: { name: 'Caja Humo' },
            admin: { fullName: 'Admin Humo', username: SMOKE_USER, password: SMOKE_PASSWORD, pin: SMOKE_PIN }
          })
          if (!setup.ok) return fail(`setup.complete: ${JSON.stringify(setup.error)}`)
          const again = await invoke('setup.complete', {})
          if (again.ok) return fail('setup.complete se pudo repetir')
          steps.push('asistente')
        } else {
          await shot('01-ingreso')
        }

        const bad = await invoke('auth.login', { username: SMOKE_USER, password: 'incorrecta1' })
        if (bad.ok || bad.error?.code !== 'CREDENCIALES') return fail(`login incorrecto no fue rechazado: ${JSON.stringify(bad)}`)
        const login = await invoke('auth.login', { username: SMOKE_USER, password: SMOKE_PASSWORD })
        if (!login.ok) return fail(`login: ${JSON.stringify(login.error)}`)
        if (!(await waitFor('nav[aria-label="Menú principal"]'))) return fail('el menú no se mostró tras ingresar')
        const navCount = await js<number>('document.querySelector(\'nav[aria-label="Menú principal"]\').children.length')
        if (navCount < 5) return fail(`menú incompleto (${navCount})`)
        steps.push('ingreso')
        await shot('02-inicio')

        const health = await invoke('system.health')
        if (!health.ok) return fail(`system.health: ${JSON.stringify(health.error)}`)
        const unknown = await invoke('canal.inexistente')
        if (unknown.ok) return fail('un canal inexistente no fue rechazado')

        const lockedUsers = await invoke('users.list')
        if (lockedUsers.error?.code !== 'MODO_CONFIGURACION') return fail(`users.list sin PIN: ${JSON.stringify(lockedUsers)}`)
        const unlock = await invoke('config.unlock', { pin: SMOKE_PIN })
        if (!unlock.ok) return fail(`config.unlock: ${JSON.stringify(unlock.error)}`)
        const users = await invoke('users.list')
        if (!users.ok) return fail(`users.list con PIN: ${JSON.stringify(users.error)}`)
        steps.push('modo configuración')
        await js('location.hash = "#/configuracion"')
        await shot('03-configuracion')

        const logout = await invoke('auth.logout')
        if (!logout.ok) return fail('logout')
        const after = await invoke('users.list')
        if (after.error?.code !== 'NO_AUTENTICADO') return fail('tras cerrar sesión aún se aceptan llamadas')
        if (!(await waitFor('[data-screen="login"]'))) return fail('no volvió a la pantalla de ingreso')
        steps.push('cierre de sesión')

        clearTimeout(timer)
        log.info(`SMOKE OK: ${steps.join(' → ')}`)
        console.log('SMOKE OK')
        app.exit(0)
      } catch (err) {
        fail(String(err))
      }
    })()
  })
}
