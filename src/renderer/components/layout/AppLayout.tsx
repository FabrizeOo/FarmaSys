import { Suspense, useEffect } from 'react'
import { Outlet, useNavigate } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { Topbar } from './Topbar'
import { NAV_ITEMS } from './nav'
import { ApprovalHost } from '@/components/auth/ApprovalDialog'
import { useSession } from '@/stores/session'

function useGlobalShortcuts() {
  const navigate = useNavigate()
  const permissions = useSession((s) => s.session?.permissions)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return
      const item = NAV_ITEMS.find(
        (n) =>
          n.shortcut &&
          n.shortcut.toLowerCase() === e.key.toLowerCase() &&
          (!n.permission || permissions?.includes(n.permission))
      )
      if (item) {
        e.preventDefault()
        navigate(item.to)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, permissions])
}

export function AppLayout() {
  useGlobalShortcuts()
  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main className="flex-1 overflow-y-auto p-6">
          <Suspense fallback={<p className="text-muted-foreground">Cargando…</p>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
      <ApprovalHost />
    </div>
  )
}
