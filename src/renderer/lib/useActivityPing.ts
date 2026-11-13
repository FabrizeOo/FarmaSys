import { useEffect } from 'react'
import { call } from '@/lib/api'

/**
 * Avisa al proceso main que el usuario está activo (como máximo cada 30 s) para que el
 * cierre por inactividad no lo saque mientras trabaja. Se monta en toda pantalla con sesión.
 */
export function useActivityPing(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    let last = 0
    const onActivity = () => {
      const now = Date.now()
      if (now - last < 30_000) return
      last = now
      call('auth.activity').catch(() => undefined)
    }
    const events = ['keydown', 'pointerdown', 'wheel'] as const
    for (const e of events) window.addEventListener(e, onActivity, { passive: true })
    return () => {
      for (const e of events) window.removeEventListener(e, onActivity)
    }
  }, [enabled])
}
