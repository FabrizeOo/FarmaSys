import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Monitor, Moon, Sun } from 'lucide-react'
import type { Prefs, SystemInfo } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { usePrefs } from '@/stores/prefs'

function Row({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-4">
      <div>
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{help}</p>
      </div>
      {children}
    </div>
  )
}

const THEMES: { value: Prefs['theme']; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Claro', icon: Sun },
  { value: 'dark', label: 'Oscuro', icon: Moon },
  { value: 'system', label: 'Automático', icon: Monitor }
]

/**
 * Modo configuración. En esta fase solo incluye las preferencias de esta PC; las secciones de
 * farmacia, series, impuestos, usuarios, nube, etc. se agregan en sus fases (protegidas con PIN).
 */
export default function ConfigPage() {
  const prefs = usePrefs((s) => s.prefs)
  const update = usePrefs((s) => s.update)
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [needsRestart, setNeedsRestart] = useState(false)

  useEffect(() => {
    call('system.info').then(setInfo).catch(() => undefined)
  }, [])

  const save = async (patch: Partial<Prefs>) => {
    try {
      await update(patch)
      if ('disableGpu' in patch) setNeedsRestart(true)
      toast.success('Preferencia guardada')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  if (!prefs) return null

  return (
    <div className="mx-auto grid max-w-3xl gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Esta computadora</CardTitle>
          <CardDescription>Estas opciones solo afectan a esta PC.</CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border">
          <Row title="Tema" help="Colores claros u oscuros. Automático sigue a Windows.">
            <div className="flex gap-2">
              {THEMES.map(({ value, label, icon: Icon }) => (
                <Button
                  key={value}
                  variant={prefs.theme === value ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => void save({ theme: value })}
                >
                  <Icon className="!size-4" /> {label}
                </Button>
              ))}
            </div>
          </Row>
          <Row title="Texto grande" help="Aumenta el tamaño de letras y botones.">
            <Switch
              checked={prefs.textSize === 'grande'}
              onCheckedChange={(v) => void save({ textSize: v ? 'grande' : 'normal' })}
              aria-label="Texto grande"
            />
          </Row>
          <Row
            title="Modo liviano"
            help="Para computadoras antiguas: quita animaciones y efectos para que todo responda más rápido."
          >
            <Switch
              checked={prefs.lightMode}
              onCheckedChange={(v) => void save({ lightMode: v })}
              aria-label="Modo liviano"
            />
          </Row>
          <Row
            title="Desactivar aceleración gráfica"
            help="Úselo solo si la pantalla parpadea o se ve en negro. Requiere reiniciar el programa."
          >
            <Switch
              checked={prefs.disableGpu}
              onCheckedChange={(v) => void save({ disableGpu: v })}
              aria-label="Desactivar aceleración gráfica"
            />
          </Row>
          {needsRestart && (
            <div className="flex items-center justify-between gap-4 py-4">
              <p className="text-sm">El cambio se aplicará al reiniciar FarmaSys.</p>
              <Button
                variant="outline"
                onClick={() => call('app.relaunch').catch((e) => toast.error(errorMessage(e)))}
              >
                Reiniciar ahora
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {info && (
        <Card>
          <CardHeader>
            <CardTitle>Información del equipo</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className={cn('grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm selectable')}>
              <dt className="text-muted-foreground">Versión</dt>
              <dd>FarmaSys {info.appVersion}</dd>
              <dt className="text-muted-foreground">Sistema</dt>
              <dd>
                {info.platform} {info.arch} ({info.osRelease})
              </dd>
              <dt className="text-muted-foreground">Memoria</dt>
              <dd>{(info.totalMemoryMb / 1024).toFixed(1)} GB</dd>
              <dt className="text-muted-foreground">Procesador</dt>
              <dd>{info.cpuCount} núcleos</dd>
              <dt className="text-muted-foreground">Carpeta de datos</dt>
              <dd className="break-all">{info.dataDir}</dd>
            </dl>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
