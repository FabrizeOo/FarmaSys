import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Gauge, ShoppingCart, XCircle } from 'lucide-react'
import type { HealthReport, SystemInfo } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { usePrefs } from '@/stores/prefs'
import { ReviewQueueCard } from './home/ReviewQueueCard'

function StatusRow({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="flex items-center gap-3 py-2">
      {ok ? <CheckCircle2 className="size-5 text-success" /> : <XCircle className="size-5 text-destructive" />}
      <span className="font-medium">{label}</span>
      <span className="ml-auto text-sm text-muted-foreground">{detail}</span>
    </div>
  )
}

export default function HomePage() {
  const [health, setHealth] = useState<HealthReport | null>(null)
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const prefs = usePrefs((s) => s.prefs)
  const update = usePrefs((s) => s.update)

  useEffect(() => {
    Promise.all([call('system.health'), call('system.info')])
      .then(([h, i]) => {
        setHealth(h)
        setInfo(i)
      })
      .catch((e) => setError(errorMessage(e)))
  }, [])

  const suggestLight = info?.lowSpecHint && prefs && !prefs.lightMode

  return (
    <div className="mx-auto grid max-w-5xl gap-6">
      <ReviewQueueCard />
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Bienvenido a FarmaSys</CardTitle>
          <CardDescription>Sistema de gestión para su farmacia o botica.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button size="lg" asChild>
            <Link to="/venta">
              <ShoppingCart /> Ir al punto de venta
            </Link>
          </Button>
        </CardContent>
      </Card>

      {suggestLight && (
        <Card className="border-warning">
          <CardContent className="flex items-center gap-4 p-5">
            <Gauge className="size-8 text-warning" />
            <div className="flex-1">
              <p className="font-semibold">Esta computadora tiene pocos recursos</p>
              <p className="text-sm text-muted-foreground">
                Active el modo liviano para que el sistema responda más rápido.
              </p>
            </div>
            <Button onClick={() => void update({ lightMode: true })}>Activar modo liviano</Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Estado del sistema</CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border">
          {error && <p className="text-destructive">{error}</p>}
          {health && (
            <>
              <StatusRow
                ok={health.database.ok}
                label="Base de datos"
                detail={`${health.database.sizeKb.toLocaleString('es-PE')} KB · versión ${health.database.schemaVersion}`}
              />
              <StatusRow
                ok={health.worker.ok}
                label="Proceso de tareas de fondo"
                detail={`responde en ${health.worker.roundTripMs} ms`}
              />
            </>
          )}
          {info && (
            <StatusRow
              ok
              label="Equipo"
              detail={`${info.platform} ${info.arch} · ${Math.round(info.totalMemoryMb / 1024)} GB RAM · ${info.cpuCount} núcleos · v${info.appVersion}`}
            />
          )}
        </CardContent>
      </Card>
    </div>
  )
}
