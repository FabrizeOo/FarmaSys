import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GENERIC_ERROR_MESSAGE } from '@shared/errors'
import type { Prefs, SystemInfo } from '@shared/ipc/contract'

// No carga Electron ni electron-log/main (el logger real importa paths de Electron).
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../src/main/logger', () => ({ log: { error: vi.fn(), warn: vi.fn() } }))

import { log } from '../../src/main/logger'

const prefs: Prefs = { theme: 'system', lightMode: false, disableGpu: false, textSize: 'normal' }
const info: SystemInfo = {
  appVersion: 'test', electronVersion: 'mock', platform: 'win32', arch: 'x64', osRelease: 'test',
  totalMemoryMb: 4096, cpuCount: 2, dataDir: 'test', isPackaged: false, lowSpecHint: false
}
// dispatch solo transporta sender; el objeto no implementa ni necesita APIs de Electron.
const sender = { id: 7 } as WebContents

describe('dispatch IPC aislado de Electron', () => {
  let registry: typeof import('../../src/main/ipc/registry')
  let AppError: typeof import('@shared/errors').AppError
  let MoneyError: typeof import('@shared/money').MoneyError

  beforeEach(async () => {
    // El mapa de handlers es de modulo: cada prueba recibe un registro limpio.
    vi.resetModules()
    vi.clearAllMocks()
    // Las clases deben proceder de la misma instancia de modulo que usa registry;
    // de otro modo instanceof fallaria artificialmente despues de resetModules.
    ;({ AppError } = await import('@shared/errors'))
    ;({ MoneyError } = await import('@shared/money'))
    registry = await import('../../src/main/ipc/registry')
  })

  it.each(['no.existe', '__proto__', 'constructor', 'toString'])('rechaza canal desconocido %s incluso si pertenece al prototipo', async (channel) => {
    expect(await registry.dispatch({ channel, input: undefined }, sender, null)).toEqual({
      ok: false, error: { code: 'CANAL_DESCONOCIDO', message: expect.any(String) }
    })
    expect(log.error).not.toHaveBeenCalled()
  })

  it('rechaza un canal del contrato que no tiene handler', async () => {
    expect(await registry.dispatch({ channel: 'system.info', input: undefined }, sender, null)).toMatchObject({
      ok: false, error: { code: 'CANAL_DESCONOCIDO' }
    })
  })

  it.each([null, undefined, [], 'system.info', {}, { channel: 123 }, { channel: 'x'.repeat(101) }])('rechaza sobre mal formado %j', async (raw) => {
    expect(await registry.dispatch(raw, sender, null)).toMatchObject({ ok: false, error: { code: 'VALIDACION' } })
  })

  it('devuelve VALIDACION con fields por cada preferencia invalida sin ejecutar el handler', async () => {
    const handler = vi.fn(() => prefs)
    registry.handle('prefs.update', handler)
    const result = await registry.dispatch({
      channel: 'prefs.update', input: { theme: 'neon', lightMode: 'false', disableGpu: 1, textSize: 'gigante' }
    }, sender, null)
    expect(result).toEqual({ ok: false, error: {
      code: 'VALIDACION', message: expect.any(String), fields: {
        theme: expect.any(String), lightMode: expect.any(String),
        disableGpu: expect.any(String), textSize: expect.any(String)
      }
    } })
    expect(handler).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('rechaza claves extra de preferencias y publica el error raiz como _', async () => {
    const handler = vi.fn(() => prefs)
    registry.handle('prefs.update', handler)
    expect(await registry.dispatch({ channel: 'prefs.update', input: { admin: true } }, sender, null))
      .toMatchObject({ ok: false, error: { code: 'VALIDACION', fields: { _: expect.any(String) } } })
    expect(handler).not.toHaveBeenCalled()
  })

  it.each([null, [], 'light', 1])('rechaza preferencias con tipo raiz %j', async (input) => {
    const handler = vi.fn(() => prefs)
    registry.handle('prefs.update', handler)
    expect(await registry.dispatch({ channel: 'prefs.update', input }, sender, null))
      .toMatchObject({ ok: false, error: { code: 'VALIDACION', fields: { _: expect.any(String) } } })
    expect(handler).not.toHaveBeenCalled()
  })

  it('ejecuta handlers publicos con datos validados, sender y sesion nula', async () => {
    const handler = vi.fn((input: Partial<Prefs>) => ({ ...prefs, ...input }))
    registry.handle('prefs.update', handler)
    expect(await registry.dispatch({ channel: 'prefs.update', input: { theme: 'dark' } }, sender, null))
      .toEqual({ ok: true, data: { ...prefs, theme: 'dark' } })
    expect(handler).toHaveBeenCalledExactlyOnceWith({ theme: 'dark' }, { sender, session: null })
    expect(await registry.dispatch({ channel: 'prefs.update', input: {} }, sender, null)).toEqual({ ok: true, data: prefs })
  })

  it('acepta system.info con input undefined y rechaza null', async () => {
    const handler = vi.fn(async () => info)
    registry.handle('system.info', handler)
    expect(await registry.dispatch({ channel: 'system.info', input: undefined }, sender)).toEqual({ ok: true, data: info })
    expect(await registry.dispatch({ channel: 'system.info', input: null }, sender, null))
      .toMatchObject({ ok: false, error: { code: 'VALIDACION', fields: { _: expect.any(String) } } })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it.each(['sync', 'async'] as const)('oculta detalles de errores internos %s y entrega una referencia al log', async (mode) => {
    const secret = 'SQLITE: password=secreto; C:\\datos\\clientes.sqlite SELECT * FROM pacientes'
    const failure = new Error(secret)
    registry.handle('system.info', mode === 'sync'
      ? () => { throw failure }
      : async () => { throw failure })
    const result = await registry.dispatch({ channel: 'system.info', input: undefined }, sender, null)
    expect(result).toEqual({ ok: false, error: {
      code: 'INTERNO', message: GENERIC_ERROR_MESSAGE, ref: expect.stringMatching(/^[0-9A-F]{8}$/)
    } })
    if (result.ok) throw new Error('Se esperaba un error interno')
    expect(log.error).toHaveBeenCalledExactlyOnceWith(`[IPC ${result.error.ref}]`, failure)
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(result.error).not.toHaveProperty('stack')
  })

  it('asigna referencias distintas a dos errores internos', async () => {
    registry.handle('system.info', () => { throw new Error('detalle privado') })
    const first = await registry.dispatch({ channel: 'system.info', input: undefined }, sender, null)
    const second = await registry.dispatch({ channel: 'system.info', input: undefined }, sender, null)
    if (first.ok || second.ok) throw new Error('Se esperaban errores internos')
    expect(first.error.ref).not.toBe(second.error.ref)
  })

  it.each(['sync', 'async'] as const)('conserva AppError %s sin convertirlo en INTERNO', async (mode) => {
    const error = new AppError('REGLA_NEGOCIO', 'Descuento no autorizado.', { descuento: 'Solicite aprobacion.' })
    registry.handle('prefs.update', mode === 'sync'
      ? () => { throw error }
      : async () => { throw error })
    expect(await registry.dispatch({ channel: 'prefs.update', input: {} }, sender, null))
      .toEqual({ ok: false, error: error.toPayload() })
    expect(log.error).not.toHaveBeenCalled()
  })

  it('traduce MoneyError a VALIDACION y no lo registra como error interno', async () => {
    registry.handle('prefs.update', () => { throw new MoneyError('centimos no enteros') })
    expect(await registry.dispatch({ channel: 'prefs.update', input: {} }, sender, null))
      .toMatchObject({ ok: false, error: { code: 'VALIDACION', message: expect.stringContaining('centimos no enteros') } })
    expect(log.error).not.toHaveBeenCalled()
  })

  it('impide reemplazar accidentalmente un handler registrado', () => {
    registry.handle('system.info', () => info)
    expect(() => registry.handle('system.info', () => info)).toThrow(/duplicado/i)
  })
})
