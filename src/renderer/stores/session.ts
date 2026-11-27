import { useCart } from './cart'
import { create } from 'zustand'
import type { Permission } from '@shared/permissions'
import type { PublicSession, SessionEndReason } from '@shared/ipc/contract'
import { call, subscribe } from '@/lib/api'

interface SessionState {
  /** null = nadie conectado; undefined = todavía cargando. */
  session: PublicSession | null | undefined
  needsSetup: boolean | undefined
  demo: boolean
  lastEndReason: SessionEndReason | null
  load: () => Promise<void>
  setSession: (s: PublicSession | null) => void
}

let revision = 0
/** Captura la sesion actual para invalidar operaciones pendientes al cambiar de usuario. */
export function sessionGuard(): () => boolean {
  const captured = revision
  return () => captured === revision
}

export const useSession = create<SessionState>((set) => ({
  session: undefined,
  needsSetup: undefined,
  demo: false,
  lastEndReason: null,
  load: async () => {
    const current = sessionGuard()
    const [status, session] = await Promise.all([call('setup.status'), call('auth.session')])
    if (!current()) return
    set({ needsSetup: status.needsSetup, demo: status.demo, session })
  },
  setSession: (session) => set({ session, ...(session ? { lastEndReason: null } : {}) })
}))

useSession.subscribe((state, previous) => {
  if (state.session?.userId !== previous.session?.userId) {
    revision++
    useCart.getState().clear()
  }
})

/** ¿El usuario conectado tiene el permiso? (solo para mostrar/ocultar; main vuelve a verificar). */
export function useCan(permission: Permission | undefined): boolean {
  return useSession((s) => !permission || (s.session?.permissions.includes(permission) ?? false))
}

subscribe('session.changed', ({ session, reason }) => {
  useSession.setState({ session, ...(reason ? { lastEndReason: reason } : {}) })
  // Tras cerrar sesión puede que ya no queden usuarios (borrado de datos de prueba): revisar el asistente.
  if (!session) void useSession.getState().load()
})
