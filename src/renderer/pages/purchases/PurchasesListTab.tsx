import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { purchaseAnnulApprovalPayload, type PurchaseDetail, type PurchaseSummary, type Supplier } from '@shared/purchases'
import { addDays, limaDate } from '@shared/dates'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatMoney, formatQty } from '@/lib/format'
import { useCan } from '@/stores/session'
import { requestApproval } from '@/components/auth/ApprovalDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'

export function PurchasesListTab() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [supplierId, setSupplierId] = useState('')
  const [from, setFrom] = useState(addDays(limaDate(), -60))
  const [to, setTo] = useState(limaDate())
  const [rows, setRows] = useState<PurchaseSummary[]>([])
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    call('suppliers.list').then(setSuppliers).catch(() => undefined)
  }, [])
  const load = () =>
    call('purchases.list', { supplierId: supplierId || null, from: from || null, to: to || null, limit: 500 })
      .then(setRows)
      .catch((e) => toast.error(errorMessage(e)))
  useEffect(() => void load(), [supplierId, from, to])

  const columns: Column<PurchaseSummary>[] = [
    { id: 'date', header: 'Emisión', width: '7rem', cell: (r) => formatDate(r.issueDate) },
    { id: 'doc', header: 'Comprobante', width: '1.3fr', cell: (r) => r.docLabel },
    { id: 'supplier', header: 'Proveedor', width: '2fr', cell: (r) => r.supplierName },
    { id: 'items', header: 'Ítems', width: '5rem', align: 'right', cell: (r) => r.items },
    { id: 'cond', header: 'Pago', width: '6rem', cell: (r) => (r.paymentCondition === 'credito' ? 'Crédito' : 'Contado') },
    { id: 'total', header: 'Total', width: '8rem', align: 'right', cell: (r) => formatMoney(r.totalCents) },
    { id: 'status', header: 'Estado', width: '7rem', cell: (r) => (r.status === 'anulada' ? <Badge variant="destructive">Anulada</Badge> : <Badge variant="success">Confirmada</Badge>) }
  ]

  return (
    <Card>
      <CardContent className="grid gap-4 pt-6">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Proveedor" htmlFor="pl-supplier">
            <NativeSelect id="pl-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Todos</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.businessName}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Desde" htmlFor="pl-from">
            <Input id="pl-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Hasta" htmlFor="pl-to">
            <Input id="pl-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <DataTable label="Compras" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={(r) => setOpen(r.id)} height="calc(100vh - 22rem)" empty="No hay compras en este rango." />
      </CardContent>
      {open && <PurchaseDialog id={open} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </Card>
  )
}

function PurchaseDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const canAnnul = useCan('compras.registrar')
  const [p, setP] = useState<PurchaseDetail | null>(null)
  const [reason, setReason] = useState('')
  const [annulling, setAnnulling] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    call('purchases.get', { id }).then(setP).catch((e) => setError(errorMessage(e)))
  }, [id])

  const annul = async () => {
    if (!p) return
    if (reason.trim().length < 5) return setError('Explique el motivo (mínimo 5 caracteres).')
    const payload = purchaseAnnulApprovalPayload({ purchaseId: p.id, reason })
    const approval = await requestApproval('compra.anular', payload, `${p.docLabel} — ${p.supplierName}`)
    if (!approval) return
    try {
      setP(await call('purchases.annul', { ...payload, approvalId: approval.approvalId }))
      toast.success('Compra anulada: el stock fue retirado')
      setAnnulling(false)
      onChanged()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogTitle>{p ? `${p.docLabel} — ${p.supplierName}` : 'Compra'}</DialogTitle>
        <DialogDescription>
          {p ? `RUC ${p.supplierRuc} · Emitida ${formatDate(p.issueDate)} · Registrada por ${p.userName}${p.dueDate ? ` · Vence ${formatDate(p.dueDate)}` : ''}` : 'Cargando…'}
        </DialogDescription>
        {p && (
          <div className="grid gap-3">
            {p.status === 'anulada' && <Badge variant="destructive">Compra anulada</Badge>}
            <div className="max-h-[50vh] overflow-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted text-left">
                  <tr>
                    <th className="p-2">Producto</th>
                    <th className="p-2">Lote / Vence</th>
                    <th className="p-2 text-right">Cantidad</th>
                    <th className="p-2 text-right">Bonif.</th>
                    {p.totalCents !== null && <th className="p-2 text-right">Costo unit.</th>}
                    {p.totalCents !== null && <th className="p-2 text-right">Importe</th>}
                  </tr>
                </thead>
                <tbody>
                  {p.lines.map((l) => (
                    <tr key={l.lineNo} className="border-t">
                      <td className="p-2">{l.productName}</td>
                      <td className="p-2">
                        {l.lotCode} · {formatDate(l.expiryDate)}
                      </td>
                      <td className="p-2 text-right">{formatQty(l.qtyUnits, l.unitName)}</td>
                      <td className="p-2 text-right">{l.bonusUnits || '—'}</td>
                      {p.totalCents !== null && <td className="p-2 text-right">{formatMoney(l.unitCostCents)}</td>}
                      {p.totalCents !== null && <td className="p-2 text-right">{formatMoney(l.lineTotalCents)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {p.totalCents !== null && (
              <p className="text-right">
                Subtotal {formatMoney(p.subtotalCents)} · IGV {formatMoney(p.igvCents)} · <strong>Total {formatMoney(p.totalCents)}</strong>
              </p>
            )}
            {p.notes && <p className="text-sm text-muted-foreground">Notas: {p.notes}</p>}
            {annulling && (
              <Field label="Motivo de la anulación" htmlFor="pa-reason" help="Se retirará del stock todo lo ingresado. Requiere PIN de supervisor.">
                <Input id="pa-reason" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
              </Field>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cerrar
          </Button>
          {p && p.status === 'confirmada' && canAnnul && (
            <Button variant="destructive" onClick={() => (annulling ? void annul() : setAnnulling(true))}>
              {annulling ? 'Confirmar anulación' : 'Anular compra'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
