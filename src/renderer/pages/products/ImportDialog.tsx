import { useState } from 'react'
import { toast } from 'sonner'
import { Download, FileSpreadsheet, Upload } from 'lucide-react'
import type { ImportPreview, ImportResult } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { formatInt } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'

function IssueTable({ issues }: { issues: { rowNumber: number; column: string | null; message: string }[] }) {
  return (
    <div className="max-h-64 overflow-y-auto rounded-md border border-border">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
          <tr>
            <th className="px-3 py-1.5 font-medium">Fila</th>
            <th className="font-medium">Columna</th>
            <th className="font-medium">Problema</th>
          </tr>
        </thead>
        <tbody>
          {issues.map((e, i) => (
            <tr key={i} className="border-t border-border align-top">
              <td className="px-3 py-1.5">{e.rowNumber}</td>
              <td className="pr-3">{e.column ?? '—'}</td>
              <td>{e.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Importación masiva desde Excel: plantilla → validación por fila → confirmación. */
export function ImportDialog({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: () => void }) {
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)

  const close = () => {
    if (preview && !result) void call('products.importDiscard', { token: preview.token }).catch(() => undefined)
    setPreview(null)
    setResult(null)
    onClose()
  }

  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true)
    try {
      return await fn()
    } catch (e) {
      toast.error(errorMessage(e))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const template = () =>
    run(async () => {
      const r = await call('products.importTemplate')
      if (r.saved) toast.success('Plantilla guardada')
    })

  const choose = () =>
    run(async () => {
      const p = await call('products.importPreview')
      if (p) {
        setPreview(p)
        setResult(null)
      }
    })

  const apply = () =>
    run(async () => {
      if (!preview) return
      const r = await call('products.importApply', { token: preview.token })
      setResult(r)
      if (r.created > 0) onImported()
    })

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-3xl">
        <DialogTitle>Importar productos desde Excel</DialogTitle>
        <DialogDescription>
          Use la plantilla: una fila por producto, con sus unidades, precios y (opcional) el stock inicial de un lote. Solo se crean productos nuevos.
        </DialogDescription>

        {!preview && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Button variant="outline" size="lg" onClick={() => void template()} disabled={busy}>
              <Download /> 1. Descargar plantilla
            </Button>
            <Button size="lg" onClick={() => void choose()} disabled={busy}>
              <Upload /> 2. Elegir archivo lleno
            </Button>
          </div>
        )}

        {preview && !result && (
          <div className="grid gap-4">
            <div className="flex items-center gap-3 rounded-md bg-muted px-4 py-3">
              <FileSpreadsheet className="size-6 text-primary" />
              <div className="text-sm">
                <div className="font-medium">{preview.fileName}</div>
                <div className="text-muted-foreground">
                  {formatInt(preview.validRows)} productos listos · {formatInt(preview.withInitialStock)} con stock inicial ·{' '}
                  <span className={preview.errors.length ? 'font-semibold text-destructive' : ''}>{formatInt(preview.errors.length)} problemas</span>
                </div>
              </div>
            </div>
            {preview.errors.length > 0 && (
              <>
                <p className="text-sm">Las filas con problemas no se importarán. Corríjalas en el Excel y vuelva a cargar, o continúe solo con las válidas.</p>
                <IssueTable issues={preview.errors} />
              </>
            )}
            {preview.sample.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">Ver productos a crear</summary>
                <ul className="mt-2 max-h-48 overflow-y-auto">
                  {preview.sample.map((s) => (
                    <li key={s.rowNumber} className="border-t border-border py-1">
                      Fila {s.rowNumber}: {s.name} {s.laboratory ? `· ${s.laboratory}` : ''} · {s.units} unidad(es)
                      {s.initialQty ? ` · stock ${formatInt(s.initialQty)}` : ''}
                    </li>
                  ))}
                  {preview.validRows > preview.sample.length && <li className="py-1 text-muted-foreground">… y {preview.validRows - preview.sample.length} más</li>}
                </ul>
              </details>
            )}
          </div>
        )}

        {result && (
          <div className="grid gap-3">
            <p className="text-lg font-semibold">
              {formatInt(result.created)} productos creados · {formatInt(result.stockLoaded)} con stock inicial
            </p>
            {result.errors.length > 0 && (
              <>
                <p className="text-sm text-destructive">{result.errors.length} filas no se pudieron crear:</p>
                <IssueTable issues={result.errors} />
              </>
            )}
          </div>
        )}

        <DialogFooter>
          {preview && !result ? (
            <>
              <Button variant="outline" onClick={() => void choose()} disabled={busy}>
                Elegir otro archivo
              </Button>
              <Button onClick={() => void apply()} disabled={busy || preview.validRows === 0}>
                {busy ? 'Importando…' : `Importar ${formatInt(preview.validRows)} productos`}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={close}>
              Cerrar
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
