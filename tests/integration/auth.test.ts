import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  changeOwnPassword, changeOwnPin, isSessionExpired, login, unlockConfigMode, verifyPin
} from '../../src/main/domains/auth/service'
import { CONFIG_MODE_MINUTES, DEFAULT_INACTIVITY_MINUTES } from '../../src/shared/auth'
import { ipcContract, type Channel, type InputOf } from '../../src/shared/ipc/contract'
import { setMeta, setSetting } from '../../src/main/services/settings'
import { authDb, credential, NOW, AT, PASSWORD, PIN, session } from './helpers/auth-db'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../src/main/logger', () => ({ log: { error: vi.fn(), warn: vi.fn() } }))

describe('autenticación contra SQLite y argon2 reales', () => {
  let fixture: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { fixture = await authDb() })
  afterEach(() => fixture.close())
  const db = () => fixture.db

  it('login construye la sesión con permisos actuales y borra fallos previos', async () => {
    await expect(login(db(), 'owner', 'incorrecta', NOW)).rejects.toMatchObject({ code: 'CREDENCIALES' })
    const result = await login(db(), 'owner', PASSWORD, NOW)
    expect(result).toMatchObject({ userId: 'owner', branchId: 'branch', terminalId: 'terminal', offline: false, configModeUntil: null, lastActivityAt: NOW })
    expect(result.permissions.has('usuarios.gestionar')).toBe(true)
    expect(credential(db())).toMatchObject({ failed_attempts: 0, locked_until: null })
  })

  it('avisa al quedar dos/un intentos, bloquea al quinto y no acepta la clave correcta antes del plazo', async () => {
    setSetting(db(), 'auth.lockout_minutes', 2)
    for (let attempt = 1; attempt <= 4; attempt++) {
      await expect(login(db(), 'owner', 'incorrecta', NOW)).rejects.toMatchObject({
        code: 'CREDENCIALES', message: attempt <= 2 ? 'Usuario o contraseña incorrectos.' : `Usuario o contraseña incorrectos. Le quedan ${5 - attempt} intento(s).`
      })
    }
    await expect(login(db(), 'owner', 'incorrecta', NOW)).rejects.toMatchObject({ code: 'BLOQUEADO', message: expect.stringContaining('5 intentos') })
    expect(credential(db()).locked_until).toBe(new Date(NOW + 120_000).toISOString())
    await expect(login(db(), 'owner', PASSWORD, NOW + 119_999)).rejects.toMatchObject({ code: 'BLOQUEADO' })
    await expect(login(db(), 'owner', PASSWORD, NOW + 120_000)).resolves.toMatchObject({ userId: 'owner' })
    expect(credential(db())).toMatchObject({ failed_attempts: 0, locked_until: null })
  })

  it('un fallo después de vencer el bloqueo inicia un contador nuevo', async () => {
    db().$client.prepare('UPDATE local_credentials SET failed_attempts = 4, locked_until = ? WHERE profile_id = ?').run(AT, 'owner')
    await expect(login(db(), 'owner', 'incorrecta', NOW + 1)).rejects.toMatchObject({ code: 'CREDENCIALES', message: 'Usuario o contraseña incorrectos.' })
    expect(credential(db())).toMatchObject({ failed_attempts: 1, locked_until: null })
  })

  it('los intentos concurrentes no eluden el quinto fallo', async () => {
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => login(db(), 'owner', 'incorrecta', NOW)))
    expect(results.map((r) => r.status === 'rejected' ? (r.reason as { code: string }).code : 'OK'))
      .toEqual(['CREDENCIALES', 'CREDENCIALES', 'CREDENCIALES', 'CREDENCIALES', 'BLOQUEADO', 'BLOQUEADO'])
  })

  it('usuario inexistente y contraseña incorrecta tienen el mismo mensaje genérico', async () => {
    for (const username of ['inexistente', 'owner']) {
      await expect(login(db(), username, 'incorrecta', NOW)).rejects.toMatchObject({ code: 'CREDENCIALES', message: 'Usuario o contraseña incorrectos.' })
    }
  })

  it('no permite iniciar sesión a un usuario desactivado aun con contraseña correcta', async () => {
    db().$client.prepare("UPDATE profiles SET active = 0 WHERE id = 'owner'").run()
    await expect(login(db(), 'owner', PASSWORD, NOW)).rejects.toMatchObject({ code: 'DESACTIVADO', message: expect.stringContaining('desactivado') })
  })

  it('sin nube no vence la credencial; con nube exige vigencia offline', async () => {
    db().$client.prepare("UPDATE local_credentials SET valid_until = '2020-01-01T00:00:00.000Z' WHERE profile_id = 'owner'").run()
    await expect(login(db(), 'owner', PASSWORD, NOW)).resolves.toMatchObject({ offline: false })
    setMeta(db(), 'cloud_mode', '1')
    await expect(login(db(), 'owner', PASSWORD, NOW)).rejects.toMatchObject({ code: 'VENCIDO' })
    db().$client.prepare("UPDATE local_credentials SET valid_until = '2030-01-01T00:00:00.000Z' WHERE profile_id = 'owner'").run()
    await expect(login(db(), 'owner', PASSWORD, NOW)).resolves.toMatchObject({ offline: true })
  })

  it('PIN tiene contador y bloqueo independientes del login, con desbloqueo por tiempo', async () => {
    setSetting(db(), 'auth.lockout_minutes', 1)
    for (let attempt = 1; attempt <= 4; attempt++) {
      await expect(verifyPin(db(), 'owner', '9999', NOW)).rejects.toMatchObject({ code: 'PIN_INCORRECTO', message: `PIN incorrecto. Le quedan ${5 - attempt} intento(s).` })
    }
    await expect(verifyPin(db(), 'owner', '9999', NOW)).rejects.toMatchObject({ code: 'BLOQUEADO' })
    await expect(login(db(), 'owner', PASSWORD, NOW)).resolves.toMatchObject({ userId: 'owner' })
    await expect(verifyPin(db(), 'owner', PIN, NOW + 59_999)).rejects.toMatchObject({ code: 'BLOQUEADO' })
    await expect(verifyPin(db(), 'owner', PIN, NOW + 60_000)).resolves.toBeUndefined()
    expect(db().$client.prepare("SELECT * FROM pin_attempts WHERE profile_id = 'owner'").get()).toBeUndefined()
  })

  it('un bloqueo de contraseña no bloquea la verificación del PIN', async () => {
    db().$client.prepare("UPDATE local_credentials SET locked_until = '2030-01-01T00:00:00.000Z' WHERE profile_id = 'owner'").run()
    await expect(verifyPin(db(), 'owner', PIN, NOW)).resolves.toBeUndefined()
  })

  it('un fallo de PIN después de vencer el bloqueo inicia un contador nuevo', async () => {
    db().$client.prepare('INSERT INTO pin_attempts VALUES (?, 4, ?, ?)').run('owner', AT, AT)
    await expect(verifyPin(db(), 'owner', '9999', NOW + 1)).rejects.toMatchObject({ code: 'PIN_INCORRECTO', message: 'PIN incorrecto. Le quedan 4 intento(s).' })
    expect(db().$client.prepare("SELECT failed_attempts, locked_until FROM pin_attempts WHERE profile_id = 'owner'").get())
      .toEqual({ failed_attempts: 1, locked_until: null })
  })

  it.each(['inexistente', 'cashier', 'supervisor'] as const)('rechaza PIN de supervisor no disponible o sin PIN: %s', async (id) => {
    if (id === 'supervisor') db().$client.prepare("UPDATE profiles SET active = 0 WHERE id = 'supervisor'").run()
    await expect(verifyPin(db(), id, PIN, NOW)).rejects.toMatchObject({ code: id === 'cashier' ? 'SIN_PIN' : 'CREDENCIALES' })
  })

  it('PIN correcto elimina fallos parciales', async () => {
    await expect(verifyPin(db(), 'owner', '9999', NOW)).rejects.toMatchObject({ code: 'PIN_INCORRECTO' })
    await verifyPin(db(), 'owner', PIN, NOW)
    await expect(verifyPin(db(), 'owner', '9999', NOW)).rejects.toMatchObject({ message: 'PIN incorrecto. Le quedan 4 intento(s).' })
  })

  it('unlockConfigMode exige permiso y el PIN propio y devuelve el vencimiento esperado', async () => {
    await expect(unlockConfigMode(db(), session('cashier'), PIN, NOW)).rejects.toMatchObject({ code: 'SIN_PERMISO' })
    await expect(unlockConfigMode(db(), session(), '9999', NOW)).rejects.toMatchObject({ code: 'PIN_INCORRECTO' })
    await expect(unlockConfigMode(db(), session(), PIN, NOW)).resolves.toBe(NOW + CONFIG_MODE_MINUTES * 60_000)
  })

  it('unlockConfigMode no acepta el PIN de otro supervisor', async () => {
    await changeOwnPin(db(), session('supervisor'), PASSWORD, '6972')
    await expect(unlockConfigMode(db(), session(), '6972', NOW)).rejects.toMatchObject({ code: 'PIN_INCORRECTO' })
    await expect(unlockConfigMode(db(), session(), PIN, NOW)).resolves.toBe(NOW + CONFIG_MODE_MINUTES * 60_000)
  })

  it('cambiar contraseña exige la actual, rechaza reutilización y no altera el hash al fallar', async () => {
    const before = credential(db()).password_hash
    await expect(changeOwnPassword(db(), session(), 'incorrecta', 'OtraClave56')).rejects.toMatchObject({ code: 'CREDENCIALES', fields: { current: expect.any(String) } })
    await expect(changeOwnPassword(db(), session(), PASSWORD, PASSWORD)).rejects.toMatchObject({ code: 'VALIDACION' })
    expect(credential(db()).password_hash).toBe(before)
  })

  it('cambiar contraseña sustituye el hash y limpia must_change_password', async () => {
    db().$client.prepare("UPDATE profiles SET must_change_password = 1 WHERE id = 'owner'").run()
    await changeOwnPassword(db(), session(), PASSWORD, 'OtraClave56')
    await expect(login(db(), 'owner', PASSWORD, NOW)).rejects.toMatchObject({ code: 'CREDENCIALES' })
    await expect(login(db(), 'owner', 'OtraClave56', NOW)).resolves.toMatchObject({ mustChangePassword: false })
  })

  it('cambiar PIN exige contraseña y sustituye PIN y bloqueo sin cambiar contraseña', async () => {
    const before = db().$client.prepare("SELECT pin_hash FROM profiles WHERE id = 'owner'").get()
    await expect(changeOwnPin(db(), session(), 'incorrecta', '6972')).rejects.toMatchObject({ code: 'CREDENCIALES' })
    expect(db().$client.prepare("SELECT pin_hash FROM profiles WHERE id = 'owner'").get()).toEqual(before)
    db().$client.prepare('INSERT INTO pin_attempts VALUES (?, 0, ?, ?)').run('owner', '2030-01-01T00:00:00.000Z', AT)
    await changeOwnPin(db(), session(), PASSWORD, '6972')
    expect(db().$client.prepare("SELECT * FROM pin_attempts WHERE profile_id = 'owner'").get()).toBeUndefined()
    await expect(verifyPin(db(), 'owner', PIN, NOW)).rejects.toMatchObject({ code: 'PIN_INCORRECTO' })
    await expect(verifyPin(db(), 'owner', '6972', NOW)).resolves.toBeUndefined()
    await expect(login(db(), 'owner', PASSWORD, NOW)).resolves.toMatchObject({ userId: 'owner' })
  })

  it('inactividad usa el valor por defecto y la última actividad', () => {
    const s = session()
    expect(isSessionExpired(db(), s, NOW + DEFAULT_INACTIVITY_MINUTES * 60_000 - 1)).toBe(false)
    expect(isSessionExpired(db(), s, NOW + DEFAULT_INACTIVITY_MINUTES * 60_000 + 1)).toBe(true)
    setSetting(db(), 'auth.inactivity_minutes', 2)
    expect(isSessionExpired(db(), s, NOW + 120_001)).toBe(true)
    expect(isSessionExpired(db(), { ...s, lastActivityAt: NOW + 100_000 }, NOW + 120_001)).toBe(false)
  })

  it('inactividad 0 significa que nunca expira', () => {
    setSetting(db(), 'auth.inactivity_minutes', 0)
    expect(isSessionExpired(db(), session(), NOW + 100 * 365 * 86_400_000)).toBe(false)
  })
})

// Todos los canales CFG del contrato deben atravesar el mismo control del dispatcher.
const configInputs = {
  'demo.seed': undefined,
  'demo.wipe': { confirmation: 'BORRAR DATOS DE PRUEBA' },
  'security.get': undefined,
  'security.update': { inactivityMinutes: 0, lockoutMinutes: 5 },
  'einvoice.seriesReview': undefined,
  'einvoice.confirmSeries': { series: [] },
  'einvoice.config': undefined,
  'einvoice.saveConfig': { mode: 'simulado', solUser: null, solPassword: null, certificatePassword: null, deadlineDays: 3 },
  'doclookup.config': undefined,
  'pharmacy.get': undefined,
  'pharmacy.save': { razonSocial: 'Farmacia SAC', nombreComercial: 'Salud', direccionFiscal: 'Av. Lima 123', direccionLocal: null, distrito: null, telefono: null, autorizacionSanitaria: null, directorTecnico: { nombre: 'Ana QF', cqfp: '12345' } },
  'pharmacy.loadLogo': undefined,
  'pharmacy.removeLogo': undefined,
  'doclookup.saveConfig': { token: null },
  'einvoice.loadCertificate': undefined,
  'printing.config': undefined,
  'printing.save': { printer: null },
  'users.list': undefined,
  'users.create': { fullName: 'Usuario Prueba', username: 'usuario', roleId: 'role-cashier', password: PASSWORD, pin: null, cqfp: null },
  'users.update': { id: 'cashier', fullName: 'Usuario Prueba', roleId: 'role-cashier', active: true, cqfp: null },
  'users.resetPassword': { id: 'cashier', password: PASSWORD },
  'users.setPin': { id: 'cashier', pin: PIN },
  'users.unlock': { id: 'cashier' },
  'roles.list': undefined,
  'roles.update': { id: 'role-cashier', permissions: ['productos.ver'], maxDiscountBp: 500 },
  'backup.status': undefined,
  'backup.now': undefined,
  'backup.copyTo': undefined,
  'backup.openFolder': undefined,
  'backup.restore': { file: null, confirmation: 'RESTAURAR' },
  'cloud.probe': { url: 'https://abcdefgh.supabase.co', publishableKey: 'sb_publishable_xxxxxxxxxxxxxxxxxxxx' },
  'cloud.connect': {
    url: 'https://abcdefgh.supabase.co', publishableKey: 'sb_publishable_xxxxxxxxxxxxxxxxxxxx', bootstrapCode: 'codigo-de-arranque-largo', password: PASSWORD
  }
} satisfies Partial<{ [C in Channel]: InputOf<C> }>

describe('dispatcher: modo configuración para cada canal CFG', () => {
  let registry: typeof import('../../src/main/ipc/registry')
  const sender = { id: 7 } as WebContents
  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    registry = await import('../../src/main/ipc/registry')
  })
  afterEach(() => vi.useRealTimers())

  it('el inventario de pruebas cubre exactamente los canales con configMode', () => {
    expect(Object.keys(configInputs).sort()).toEqual(Object.entries(ipcContract)
      .filter(([, spec]) => 'configMode' in spec && spec.configMode).map(([name]) => name).sort())
  })

  const cases = Object.entries(configInputs).flatMap(([channel, input]) =>
    [null, NOW - 1, NOW, NOW + 1].map((until) => ({ channel, input, until })))
  it.each(cases)('$channel con configModeUntil=$until', async ({ channel, input, until }) => {
    const handler = vi.fn()
    // Solo se prueba el control de acceso: la salida del handler no se valida en runtime.
    registry.handle(channel as Channel, handler)
    const result = await registry.dispatch({ channel, input }, sender, session('owner', { configModeUntil: until }))
    if (until === null || until <= NOW) {
      expect(result).toMatchObject({ ok: false, error: { code: 'MODO_CONFIGURACION' } })
      expect(handler).not.toHaveBeenCalled()
    } else {
      expect(result).toEqual({ ok: true, data: undefined })
      expect(handler).toHaveBeenCalledOnce()
    }
  })
})

// Regresiones de la revisión de Codex (fase 3).
describe('reautenticación dentro de la sesión aplica el bloqueo', () => {
  let fixture: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { fixture = await authDb() })
  afterEach(() => fixture.close())
  const db = () => fixture.db

  it('cinco contraseñas erróneas al cambiar el PIN bloquean al usuario', async () => {
    for (let i = 1; i <= 4; i++) {
      await expect(changeOwnPin(db(), session(), 'incorrecta', '5791')).rejects.toMatchObject({ code: 'CREDENCIALES', fields: { password: expect.any(String) } })
    }
    expect(credential(db())).toMatchObject({ failed_attempts: 4 })
    await expect(changeOwnPin(db(), session(), 'incorrecta', '5791')).rejects.toMatchObject({ code: 'BLOQUEADO' })
    // Ni la contraseña correcta sirve mientras dura el bloqueo.
    await expect(changeOwnPassword(db(), session(), PASSWORD, 'OtraClave56')).rejects.toMatchObject({ code: 'BLOQUEADO' })
    await expect(login(db(), 'owner', PASSWORD)).rejects.toMatchObject({ code: 'BLOQUEADO' })
  })
})

describe('dispatcher: contraseña temporal', () => {
  let registry: typeof import('../../src/main/ipc/registry')
  const sender = { id: 7 } as WebContents
  beforeEach(async () => {
    vi.resetModules()
    registry = await import('../../src/main/ipc/registry')
  })

  it('con contraseña temporal solo permite cambiarla o salir', async () => {
    const temp = session('owner', { mustChangePassword: true, configModeUntil: Date.now() + 60_000 })
    for (const channel of ['audit.list', 'users.list', 'config.unlock', 'approvals.approvers'] as Channel[]) {
      const handler = vi.fn()
      registry.handle(channel, handler)
      const input = channel === 'audit.list' ? {} : channel === 'config.unlock' ? { pin: PIN } : channel === 'approvals.approvers' ? { action: 'venta.anular' } : undefined
      const result = await registry.dispatch({ channel, input }, sender, temp)
      expect(result, channel).toMatchObject({ ok: false, error: { code: 'SIN_PERMISO' } })
      expect(handler).not.toHaveBeenCalled()
    }
    const change = vi.fn()
    registry.handle('auth.changePassword', change)
    const ok = await registry.dispatch({ channel: 'auth.changePassword', input: { current: PASSWORD, next: 'OtraClave56' } }, sender, temp)
    expect(ok).toMatchObject({ ok: true })
    expect(change).toHaveBeenCalledOnce()
  })
})
