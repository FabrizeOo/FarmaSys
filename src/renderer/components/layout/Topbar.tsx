import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Moon, Sun } from 'lucide-react'
import { formatLimaDateTime } from '@shared/dates'
import { Button } from '@/components/ui/button'
import { usePrefs } from '@/stores/prefs'
import { NAV_ITEMS } from './nav'
import { SyncIndicator } from './SyncIndicator'
import { UserMenu } from './UserMenu'

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    // Una vez por minuto basta: no gastar CPU en PCs antiguas.
    const id = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  return <span className="tabular-nums text-sm text-muted-foreground">{formatLimaDateTime(now)}</span>
}

export function Topbar() {
  const { pathname } = useLocation()
  const prefs = usePrefs((s) => s.prefs)
  const update = usePrefs((s) => s.update)
  const current = NAV_ITEMS.find((n) => (n.to === '/' ? pathname === '/' : pathname.startsWith(n.to)))
  const isDark = usePrefs((s) => s.isDark)

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-border bg-card px-6">
      <h1 className="truncate text-xl font-semibold">{current?.label ?? 'FarmaSys'}</h1>
      <div className="flex items-center gap-3">
        <Clock />
        <SyncIndicator />
        <Button
          variant="ghost"
          size="icon"
          aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
          title={isDark ? 'Tema claro' : 'Tema oscuro'}
          disabled={!prefs}
          onClick={() => void update({ theme: isDark ? 'light' : 'dark' })}
        >
          {isDark ? <Sun /> : <Moon />}
        </Button>
        <UserMenu />
      </div>
    </header>
  )
}
