import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { limaDate, formatLimaDateTime } from '@shared/dates'
import { EINVOICE_STATUS, type EInvoiceStatus } from '@shared/einvoice'
import { SALE_PAYMENT_METHODS, saleVoidApprovalPayload, type SaleDetail, type SaleListItem } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { formatMoney } from '@/lib/format'
import { requestApproval } from '@/components/auth/ApprovalDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import { printSale, saveSalePdf } from './SaleDoneDialog'

const statusBadge = (s: string | null) => {
  if (!s) return <Badge variant="muted">Interno</Badge>
  const label = EINVOICE_STATUS[s as EInvoiceStatus] ?? s
  const variant = s === 'aceptado' ? 'success' : s === 'rechazado' ? 'destructive' : s === 'observado' ? 'warning' : 'muted'
  return <Badge variant={variant}>{label}</Badge>
}

export function SalesTodayTab() {
  const [date, setDate] = useState(limaDate())
  const [rows, setRows] = useState<SaleListItem[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const load = () => call('sales.list', { date, mine: false }).then(setRows).catch((e) => toast.error(errorMessage(e)))
  useEffect(() => void load(), [date])

  const columns: Column<SaleListItem>[] = [
    { id: 'time', header: 'Hora', width: '6rem', cell: (r) => formatLimaDateTime(r.issuedAt).slice(-5) },
    { id: 'doc', header: 'Comprobante', width: '1.4fr', cell: (r) => r.docLabel },
    { id: 'customer', header: 'Cliente', width: '1.5fr', cell: (r) => r.customerName ?? '—' },
    { id: 'user', header: 'Vendedor', width: '1fr', cell: (r) => r.userName },
    { id: 'total', header: 'Total', width: '7rem', align: 'right', cell: (r) => formatMoney(r.totalCents) },
    { id: 'sunat', header: 'SUNAT', width: '10rem', cell: (r) => (r.voided ? <Badge variant="destructive">Anulada</Badge> : statusBadge(r.einvoiceStatus)) }
  ]
  const valid = rows.filter((r) => !r.voided && !r.docLabel.startsWith('Nota de crédito'))

  return (
    <Card>
      <CardContent className="grid gap-4 pt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Field label="Fecha" htmlFor="st-date">
            <Input id="st-date" type="date" max={limaDate()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <p className="text-lg">
            {valid.length} ventas · <strong>{formatMoney(valid.reduce((s, r) => s + r.totalCents, 0))}</strong>
          </p>
        </div>
        <DataTable label="Ventas" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={(r) => setOpen(r.id)} height="calc(100vh - 22rem)" empty="No hay ventas en esta fecha." />
      </CardContent>
      {open && <SaleDialog id={open} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </Card>
  )
}

function SaleDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [sale, setSale] = useState<SaleDetail | null>(null)
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    call('sales.get', { id }).then(setSale).catch((e) => setError(errorMessage(e)))
  }, [id])

  const voidIt = async () => {
    if (!sale) return
    if (reason.trim().length < 5) return setError('Explique el motivo (mínimo 5 caracteres).')
    const payload = saleVoidApprovalPayload({ saleId: sale.id, reason })
    const a = await requestApproval('venta.anular', payload, `${sale.docLabel} · ${formatMoney(sale.totalCents)}`)
    if (!a) return
    try {
      setSale(await call('sales.void', { ...payload, approvalId: a.approvalId }))
      toast.success(sale.docType === 'nota_venta' ? 'Venta anulada' : 'Venta anulada: se emitió la nota de crédito')
      setVoiding(false)
      onChanged()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{sale?.docLabel ?? 'Venta'}</DialogTitle>
        <DialogDescription>
          {sale ? `${formatLimaDateTime(sale.issuedAt)} · ${sale.userName}${sale.customerName ? ` · ${sale.customerName}` : ''}` : 'Cargando…'}
        </DialogDescription>
        {sale && (
          <div className="grid gap-3 text-sm">
            {sale.voided && <Badge variant="destructive">Anulada: {sale.voidReason}</Badge>}
            {sale.refSaleLabel && <p>Modifica a: {sale.refSaleLabel}</p>}
            <ul className="grid gap-1">
              {sale.lines.map((l) => (
                <li key={l.lineNo} className="flex justify-between gap-3">
                  <span>
                    {l.qtyUnits} {l.unitName} · {l.productName}
                  </span>
                  <span>{formatMoney(l.totalCents)}</span>
                </li>
              ))}
            </ul>
            <p className="text-right text-base">
              IGV {formatMoney(sale.igvCents)} · <strong>Total {formatMoney(sale.totalCents)}</strong>
            </p>
            <p>Pago: {sale.payments.map((p) => `${SALE_PAYMENT_METHODS[p.method]} ${formatMoney(p.amountCents)}`).join(' + ')}</p>
            {voiding && (
              <Field label="Motivo de la anulación" htmlFor="sv-reason" help="El stock vuelve a su lote. Requiere PIN de supervisor.">
                <Input id="sv-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter className="flex-wrap gap-2">
          {sale && (
            <>
              <Button variant="outline" onClick={() => void printSale(sale.id, '80mm')}>
                Reimprimir ticket
              </Button>
              <Button variant="outline" onClick={() => void saveSalePdf(sale.id)}>
                PDF A4
              </Button>
            </>
          )}
          {sale && !sale.voided && sale.docType !== 'nota_credito' && (
            <Button variant="destructive" onClick={() => (voiding ? void voidIt() : setVoiding(true))}>
              {voiding ? 'Confirmar anulación' : 'Anular venta'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
