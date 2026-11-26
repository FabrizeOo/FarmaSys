import { useEffect, useState } from 'react'
import { AlertTriangle, Cloud, CloudOff, HardDrive, RefreshCw, CloudUpload } from 'lucide-react'
import type { SyncStatus } from '@shared/ipc/contract'
import { call, subscribe } from '@/lib/api'
import { Badge } from '@/components/ui/badge'

const VIEW: Record<SyncStatus['state'], { label: (s: SyncStatus) => string; variant: 'success' | 'warning' | 'destructive' | 'muted'; icon: typeof Cloud; help: string }> = {
  solo_local: {
    label: () => 'Solo esta PC',
    variant: 'muted',
    icon: HardDrive,
    help: 'Los datos se guardan en esta computadora. Puede activar la nube en Configuración.'
  },
  sincronizado: {
    label: () => 'Sincronizado',
    variant: 'success',
    icon: Cloud,
    help: 'Todo está respaldado en la nube.'
  },
  sincronizando: {
    label: () => 'Sincronizando…',
    variant: 'muted',
    icon: RefreshCw,
    help: 'Enviando y recibiendo cambios.'
  },
  pendiente: {
    label: (s) => `Pendiente (${s.pending})`,
    variant: 'warning',
    icon: CloudUpload,
    help: 'Hay cambios por subir. Se enviarán automáticamente.'
  },
  atencion: {
    label: (s) => `Revisar (${s.pending})`,
    variant: 'warning',
    icon: AlertTriangle,
    help: 'Todo está al día, pero hay algo que revisar en Configuración → Nube.'
  },
  sin_conexion: {
    label: (s) => (s.pending > 0 ? `Sin conexión (${s.pending})` : 'Sin conexión'),
    variant: 'destructive',
    icon: CloudOff,
    help: 'Puede seguir vendiendo con normalidad. Los cambios se enviarán al volver internet.'
  }
}

export function SyncIndicator() {
  const [status, setStatus] = useState<SyncStatus | null>(null)

  useEffect(() => {
    call('sync.status').then(setStatus).catch(() => undefined)
    return subscribe('sync.status', setStatus)
  }, [])

  if (!status) return null
  const view = VIEW[status.state]
  const Icon = view.icon
  return (
    <Badge variant={view.variant} className="h-8 px-3 text-sm" title={view.help} role="status">
      <Icon className="size-4" />
      {view.label(status)}
    </Badge>
  )
}
