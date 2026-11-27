import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('../../src/renderer/lib/api', () => ({ call: vi.fn(), subscribe: vi.fn() }))
const { useCart } = await import(String('../../src/renderer/stores/cart'))
const { sessionGuard, useSession } = await import(String('../../src/renderer/stores/session'))
import type { PublicSession } from '../../src/shared/ipc/contract'
const { call } = await import(String('../../src/renderer/lib/api'))

const session = (userId: string) => ({ userId } as PublicSession)
beforeEach(() => { useSession.getState().setSession(null); useCart.getState().clear() })
it('salir limpia cliente, receta, descuentos y carrito e invalida respuestas pendientes', () => {
  useSession.getState().setSession(session('a'))
  useCart.getState().setGlobalDiscount(100)
  useCart.getState().setCustomer({ id: '', docType: 'SIN_DOC', docNumber: null, name: 'Temporal', address: null, phone: null, email: null })
  const current = sessionGuard()
  const opId = useCart.getState().opId
  useSession.getState().setSession(null)
  expect(current()).toBe(false)
  expect(useCart.getState()).toMatchObject({ customer: null, prescription: null, lines: [], globalDiscountCents: 0 })
  expect(useCart.getState().opId).not.toBe(opId)
})
it('cambiar usuario directamente invalida la sesion anterior', () => {
  useSession.getState().setSession(session('a'))
  const current = sessionGuard()
  useSession.getState().setSession(session('b'))
  expect(current()).toBe(false)
})
it('una carga de sesion pendiente no restaura el usuario anterior', async () => {
  let resolve!: (value: PublicSession) => void
  vi.mocked(call).mockImplementation(((channel: string) => channel === 'setup.status' ? Promise.resolve({ needsSetup: false, demo: false }) : new Promise<PublicSession>((r) => { resolve = r })) as typeof call)
  useSession.getState().setSession(session('a'))
  const loading = useSession.getState().load()
  useSession.getState().setSession(session('b'))
  resolve(session('a'))
  await loading
  expect(useSession.getState().session?.userId).toBe('b')
})
