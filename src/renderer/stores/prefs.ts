import { create } from 'zustand'
import type { Prefs } from '@shared/ipc/contract'
import { call, subscribe } from '@/lib/api'

interface PrefsState {
  prefs: Prefs | null
  /** Tema efectivo en pantalla (resuelve "Automático" según Windows). */
  isDark: boolean
  load: () => Promise<void>
  update: (patch: Partial<Prefs>) => Promise<Prefs>
}

const media = window.matchMedia('(prefers-color-scheme: dark)')

/** Refleja las preferencias en <html> para que el CSS reaccione sin re-renderizar todo. Devuelve si quedó oscuro. */
function applyToDocument(prefs: Prefs): boolean {
  const root = document.documentElement
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && media.matches)
  root.classList.toggle('dark', dark)
  root.dataset['lightMode'] = String(prefs.lightMode)
  root.dataset['textSize'] = prefs.textSize
  return dark
}

export const usePrefs = create<PrefsState>((set) => ({
  prefs: null,
  isDark: media.matches,
  load: async () => {
    const prefs = await call('prefs.get')
    set({ prefs, isDark: applyToDocument(prefs) })
  },
  update: async (patch) => {
    const prefs = await call('prefs.update', patch)
    set({ prefs, isDark: applyToDocument(prefs) })
    return prefs
  }
}))

media.addEventListener('change', () => {
  const prefs = usePrefs.getState().prefs
  if (prefs) usePrefs.setState({ isDark: applyToDocument(prefs) })
})

subscribe('prefs.changed', (prefs) => {
  usePrefs.setState({ prefs, isDark: applyToDocument(prefs) })
})
