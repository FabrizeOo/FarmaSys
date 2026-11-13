import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Database, Trash2 } from 'lucide-react'
import type { DemoStatus } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'

const PHRASE = 'BORRAR DATOS DE PRUEBA'

export function DemoSection() {
  const [status, setStatus] = useState<DemoStatus | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    call('demo.status').then(setStatus).catch(() => undefined)
  }, [])

  const seed = async () => {
    setBusy(true)
    try {
      setStatus(await call('demo.seed'))
      toast.success('Datos de prueba cargados')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const wipe = async () => {
    setBusy(true)
    try {
      setStatus(await call('demo.wipe', { confirmation: PHRASE }))
      setConfirming(false)
      toast.success('Datos de prueba borrados. El sistema quedó listo para usar con datos reales.')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Datos de prueba</CardTitle>
        <CardDescription>
          Productos, ventas y usuarios ficticios para aprender a usar el sistema. Bórrelos antes de empezar a trabajar con datos reales.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {status && (
          <p className="text-sm">
            {status.hasDemoData ? (
              <>
                Hay datos de prueba cargados: <strong>{status.products}</strong> productos y <strong>{status.sales}</strong> ventas.
              </>
            ) : status.products > 0 || status.sales > 0 ? (
              'Esta instalación ya tiene datos propios: no se pueden cargar datos de prueba.'
            ) : (
              'No hay datos de prueba cargados.'
            )}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          {status?.hasDemoData ? (
            <Button variant="destructive" onClick={() => setConfirming(true)} disabled={busy}>
              <Trash2 /> Borrar datos de prueba
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void seed()} disabled={busy || !status || status.products > 0 || status.sales > 0}>
              <Database /> {busy ? 'Cargando…' : 'Cargar datos de prueba'}
            </Button>
          )}
        </div>
      </CardContent>

      <Dialog open={confirming} onOpenChange={(o) => !busy && setConfirming(o)}>
        <DialogContent>
          <DialogTitle>¿Borrar todos los datos de prueba?</DialogTitle>
          <DialogDescription>
            Se eliminarán productos, lotes, ventas, compras, cajas, clientes, la auditoría y los usuarios de prueba. Se conservan la
            configuración y los usuarios reales. <strong>No se puede deshacer.</strong>
          </DialogDescription>
          <Field label={`Para confirmar escriba: ${PHRASE}`} htmlFor="demo-confirm">
            <Input id="demo-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button variant="destructive" disabled={busy || typed.trim().toUpperCase() !== PHRASE} onClick={() => void wipe()}>
              {busy ? 'Borrando…' : 'Borrar definitivamente'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
