import { useEffect, useState } from 'react'
import { Lock, LockOpen } from 'lucide-react'
import type { Permission } from '@shared/permissions'
import { call } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ConfigUnlock } from '@/components/auth/ConfigUnlock'
import { cn } from '@/lib/utils'
import { useSession } from '@/stores/session'
import { AuditSection } from './AuditSection'
import { BackupSection } from './BackupSection'
import { CloudSection } from './CloudSection'
import { DemoSection } from './DemoSection'
import { PharmacySection } from './PharmacySection'
import { RolesSection } from './RolesSection'
import { SecuritySection } from './SecuritySection'
import { SunatSection } from './SunatSection'
import { ThisComputerSection } from './ThisComputerSection'
import { UsersSection } from './UsersSection'

interface Tab {
  id: string
  label: string
  /** Requiere modo configuración (PIN). */
  locked: boolean
  permission?: Permission
  render: () => React.JSX.Element
}

const TABS: Tab[] = [
  { id: 'pc', label: 'Esta computadora', locked: false, render: () => <ThisComputerSection /> },
  { id: 'farmacia', label: 'Farmacia', locked: true, permission: 'config.ver', render: () => <PharmacySection /> },
  { id: 'usuarios', label: 'Usuarios', locked: true, permission: 'usuarios.gestionar', render: () => <UsersSection /> },
  { id: 'roles', label: 'Roles y permisos', locked: true, permission: 'usuarios.gestionar', render: () => <RolesSection /> },
  { id: 'seguridad', label: 'Seguridad', locked: true, permission: 'config.ver', render: () => <SecuritySection /> },
  { id: 'sunat', label: 'SUNAT e impresora', locked: true, permission: 'config.ver', render: () => <SunatSection /> },
  { id: 'nube', label: 'Nube', locked: true, permission: 'config.ver', render: () => <CloudSection /> },
  { id: 'respaldos', label: 'Respaldos', locked: true, permission: 'respaldos.gestionar', render: () => <BackupSection /> },
  { id: 'demo', label: 'Datos de prueba', locked: true, permission: 'config.editar', render: () => <DemoSection /> },
  { id: 'auditoria', label: 'Auditoría', locked: false, permission: 'auditoria.ver', render: () => <AuditSection /> }
]

/** Muestra el tiempo restante del modo configuración y lo bloquea al vencer. */
function useConfigMode(): boolean {
  const until = useSession((s) => s.session?.configModeUntil ?? null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return
    const id = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(id)
  }, [until])
  return !!until && Date.parse(until) > now
}

/**
 * Modo configuración (CLAUDE.md §12): lo que afecta a todo el sistema exige el PIN del administrador.
 * Las secciones de farmacia, series y sucursales se suman en sus fases.
 */
export default function ConfigPage() {
  const session = useSession((s) => s.session)
  const setSession = useSession((s) => s.setSession)
  const unlocked = useConfigMode()
  const [active, setActive] = useState('pc')
  const perms = new Set(session?.permissions ?? [])
  const canUnlock = perms.has('config.ver')
  const visible = TABS.filter((t) => !t.permission || perms.has(t.permission))
  const tab = visible.find((t) => t.id === active) ?? visible[0]!
  const needsUnlock = tab.locked && !unlocked

  return (
    <div className="mx-auto grid max-w-5xl gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1" role="tablist" aria-label="Secciones de configuración">
          {visible.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === tab.id}
              onClick={() => setActive(t.id)}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                t.id === tab.id ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t.locked && !unlocked && <Lock className="size-3.5" />}
              {t.label}
            </button>
          ))}
        </div>
        {unlocked && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void call('config.lock').then(setSession)}
            title="Salir del modo configuración"
          >
            <LockOpen className="!size-4" /> Bloquear configuración
          </Button>
        )}
      </div>

      {needsUnlock ? (
        canUnlock ? (
          <ConfigUnlock />
        ) : (
          <p className="text-muted-foreground">Su usuario no puede entrar al modo configuración.</p>
        )
      ) : (
        <div key={tab.id}>{tab.render()}</div>
      )}
    </div>
  )
}
