import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, CalendarClock, PackageX } from 'lucide-react'
import type { AlertItem, InventoryAlerts } from '@shared/inventory'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatQty } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { AdjustDialog } from '@/components/products/AdjustDialog'
import { useCan } from '@/stores/session'

export function AlertsTab({ onKardex }: { onKardex: (productId: string) => void }) {
  const canAdjust = useCan('inventario.ajustar')
  const [alerts, setAlerts] = useState<InventoryAlerts | null>(null)
  const [bucket, setBucket] = useState<number | null>(null)
  const [writeOff, setWriteOff] = useState<AlertItem | null>(null)

  const load = () =>
    call('inventory.alerts')
      .then((a) => {
        setAlerts(a)
        setBucket((b) => b ?? a.days[0] ?? 30)
      })
      .catch((e) => toast.error(errorMessage(e)))
  useEffect(() => {
    void load()
  }, [])

  if (!alerts) return <p className="text-muted-foreground">Cargando…</p>
  const expiring = alerts.expiring.filter((a) => (a.daysToExpiry ?? 0) <= (bucket ?? 30))

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <PackageX className="size-5" /> Vencidos con stock ({alerts.expired.length})
          </CardTitle>
          <CardDescription>Bloqueados para la venta. Retírelos del estante y regístrelos como baja por vencimiento.</CardDescription>
        </CardHeader>
        <CardContent>
          <AlertTable
            items={alerts.expired}
            empty="No hay productos vencidos con stock."
            onKardex={onKardex}
            action={canAdjust ? { label: 'Dar de baja', run: setWriteOff } : undefined}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CalendarClock className="size-5 text-warning" /> Por vencer
          </CardTitle>
          <div className="flex gap-1.5">
            {alerts.days.map((d) => (
              <Button key={d} size="sm" variant={bucket === d ? 'default' : 'outline'} onClick={() => setBucket(d)}>
                {d} días
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          <AlertTable items={expiring} empty={`Nada vence en los próximos ${bucket} días.`} onKardex={onKardex} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="size-5 text-warning" /> Stock bajo el mínimo ({alerts.lowStock.length})
          </CardTitle>
          <CardDescription>Stock vendible (sin vencidos) menor al mínimo del producto.</CardDescription>
        </CardHeader>
        <CardContent>
          {alerts.lowStock.length === 0 ? (
            <p className="text-sm text-muted-foreground">Todos los productos están sobre su mínimo.</p>
          ) : (
            <ul className="max-h-[28rem] divide-y divide-border overflow-y-auto text-sm">
              {alerts.lowStock.map((a) => (
                <li key={a.productId} className="flex items-center justify-between gap-3 py-2">
                  <button className="truncate text-left hover:underline" onClick={() => onKardex(a.productId)}>
                    {a.productName}
                  </button>
                  <span className="shrink-0 text-right">
                    <span className={a.qtyBase === 0 ? 'font-semibold text-destructive' : ''}>{formatQty(a.qtyBase, a.baseUnitName)}</span>
                    <span className="text-muted-foreground"> / mín. {formatQty(a.minStockBase ?? 0, a.baseUnitName)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <AdjustDialog
        open={!!writeOff}
        productId={writeOff?.productId ?? null}
        initialType="baja_vencimiento"
        initialLotId={writeOff?.lotId ?? null}
        onClose={() => setWriteOff(null)}
        onDone={() => {
          setWriteOff(null)
          void load()
        }}
      />
    </div>
  )
}

function AlertTable({
  items,
  empty,
  onKardex,
  action
}: {
  items: AlertItem[]
  empty: string
  onKardex: (id: string) => void
  action?: { label: string; run: (a: AlertItem) => void } | undefined
}) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <div className="max-h-[28rem] overflow-y-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-card text-left text-muted-foreground">
          <tr>
            <th className="py-1.5 font-medium">Producto</th>
            <th className="font-medium">Lote</th>
            <th className="font-medium">Vence</th>
            <th className="text-right font-medium">Cantidad</th>
            {action && <th />}
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.lotId} className="border-t border-border">
              <td className="py-2">
                <button className="text-left hover:underline" onClick={() => onKardex(a.productId)}>
                  {a.productName}
                </button>
              </td>
              <td className="font-mono">{a.lotCode}</td>
              <td>
                {formatDate(a.expiryDate)}{' '}
                {a.daysToExpiry !== undefined && a.daysToExpiry >= 0 && (
                  <Badge variant={a.daysToExpiry <= 30 ? 'destructive' : 'warning'}>{a.daysToExpiry} d</Badge>
                )}
              </td>
              <td className="text-right">{formatQty(a.qtyBase, a.baseUnitName)}</td>
              {action && (
                <td className="pl-3 text-right">
                  <Button size="sm" variant="outline" onClick={() => action.run(a)}>
                    {action.label}
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
