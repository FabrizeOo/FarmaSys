import { NavLink } from 'react-router-dom'
import { Pill } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useSession } from '@/stores/session'
import { NAV_ITEMS } from './nav'

export function Sidebar() {
  const permissions = useSession((s) => s.session?.permissions)
  const items = NAV_ITEMS.filter((n) => !n.permission || permissions?.includes(n.permission))
  return (
    <aside className="flex w-60 shrink-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-16 items-center gap-2.5 px-5">
        <div className="flex size-9 items-center justify-center rounded-lg bg-sidebar-active text-white">
          <Pill className="size-5" />
        </div>
        <span className="text-lg font-bold tracking-tight text-white">FarmaSys</span>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2" aria-label="Menú principal">
        {items.map(({ to, label, icon: Icon, shortcut }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            title={shortcut ? `${label} (Alt + ${shortcut})` : label}
            className={({ isActive }) =>
              cn(
                'flex h-11 items-center gap-3 rounded-md px-3 text-[0.95rem] font-medium transition-colors',
                isActive ? 'bg-sidebar-active text-white' : 'hover:bg-white/10'
              )
            }
          >
            <Icon className="size-5 shrink-0" />
            <span className="truncate">{label}</span>
          </NavLink>
        ))}
      </nav>
    </aside>
  )
}
