import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { FolderOpen, HardDriveDownload, ShieldCheck, Usb } from 'lucide-react'
import type { BackupStatus } from '@shared/ipc/contract'
import { formatLimaDateTime } from '@shared/dates'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

function size(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Respaldos locales automáticos: calendario, lista y respaldo manual (también a USB). */
export function BackupSection() {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState<'now' | 'usb' | null>(null)

  const load = () => call('backup.status').then(setStatus).catch((e) => toast.error(errorMessage(e)))
  // Sin actualización periódica: cada consulta renovaría el modo configuración y nunca se bloquearía solo.
  useEffect(() => {
    void load()
  }, [])

  const now = async () => {
    setBusy('now')
    try {
      setStatus(await call('backup.now'))
      toast.success('Respaldo guardado y verificado')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const usb = async () => {
    setBusy('usb')
    try {
      const r = await call('backup.copyTo')
      if (r.saved) toast.success('Copia guardada. Ya puede retirar la USB.')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const last = status?.items[0] ?? null
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Respaldos automáticos</CardTitle>
          <CardDescription>
            El sistema guarda una copia completa de los datos en esta computadora, sin que nadie tenga que hacer nada.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <ul className="grid gap-1 text-sm">
            <li>• Al empezar el día (cuando se abre el sistema)</li>
            <li>• A mediodía (12:00) y por la tarde (6:00 p. m.)</li>
            <li>• Cada {status?.everyHours ?? 5} horas mientras el sistema esté abierto</li>
            <li>• Cada vez que se cierra una caja</li>
          </ul>
          <p className="text-sm text-muted-foreground">
            Se guardan los últimos {status?.keepDays ?? 30} días. Cada copia se verifica antes de darla por buena.
          </p>
          {status?.lastError && (
            <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
              El último respaldo falló: {status.lastError} Revise que el disco tenga espacio libre.
            </p>
          )}
          <p className="flex items-center gap-2 text-sm">
            <ShieldCheck className="size-4 text-success" />
            {last ? (
              <span>
                Último respaldo: <strong>{formatLimaDateTime(last.at)}</strong> ({last.reasonLabel.toLowerCase()})
              </span>
            ) : (
              <span>Todavía no hay respaldos. El primero se hará en unos segundos.</span>
            )}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button size="lg" onClick={() => void now()} disabled={busy !== null || status?.running}>
              <HardDriveDownload /> {busy === 'now' || status?.running ? 'Respaldando…' : 'Respaldar ahora'}
            </Button>
            <Button size="lg" variant="outline" onClick={() => void usb()} disabled={busy !== null}>
              <Usb /> {busy === 'usb' ? 'Guardando…' : 'Copiar a USB u otra carpeta'}
            </Button>
            <Button size="lg" variant="ghost" onClick={() => void call('backup.openFolder').catch((e) => toast.error(errorMessage(e)))}>
              <FolderOpen /> Abrir carpeta
            </Button>
          </div>
        </CardContent>
      </Card>

      {status && status.items.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Respaldos guardados ({status.total})</CardTitle>
            <CardDescription className="break-all">Carpeta: {status.folder}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="max-h-80 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card text-left text-muted-foreground">
                  <tr>
                    <th className="py-2 font-medium">Fecha y hora</th>
                    <th className="font-medium">Motivo</th>
                    <th className="text-right font-medium">Tamaño</th>
                  </tr>
                </thead>
                <tbody>
                  {status.items.map((b) => (
                    <tr key={b.file} className="border-t">
                      <td className="py-2">{formatLimaDateTime(b.at)}</td>
                      <td>{b.reasonLabel}</td>
                      <td className="text-right tabular-nums">{size(b.sizeBytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
