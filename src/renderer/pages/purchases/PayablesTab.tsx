import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { limaDate } from '@shared/dates'
import { PAYMENT_METHODS, payablePaymentInputSchema, type Payable, type PaymentMethod } from '@shared/purchases'
import { call, errorMessage } from '@/lib/api'
import { centsToInput, formatDate, formatMoney, parsePriceInput } from '@/lib/format'
import { useCan } from '@/stores/session'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

export function PayablesTab() {
  const canPay = useCan('cuentas_pagar.gestionar')
  const [includePaid, setIncludePaid] = useState(false)
  const [rows, setRows] = useState<Payable[]>([])
  const [paying, setPaying] = useState<Payable | null>(null)
  const load = () => call('payables.list', { includePaid }).then(setRows).catch((e) => toast.error(errorMessage(e)))
  useEffect(() => void load(), [includePaid])

  const pending = rows.reduce((s, r) => s + r.balanceCents, 0)
  const columns: Column<Payable>[] = [
    { id: 'supplier', header: 'Proveedor', width: '2fr', cell: (r) => r.supplierName },
    { id: 'doc', header: 'Comprobante', width: '1.3fr', cell: (r) => r.docLabel },
    { id: 'due', header: 'Vence', width: '8rem', cell: (r) => (r.overdue ? <Badge variant="destructive">{formatDate(r.dueDate)}</Badge> : formatDate(r.dueDate)) },
    { id: 'total', header: 'Total', width: '8rem', align: 'right', cell: (r) => formatMoney(r.totalCents) },
    { id: 'paid', header: 'Pagado', width: '8rem', align: 'right', cell: (r) => formatMoney(r.paidCents) },
    { id: 'balance', header: 'Saldo', width: '8rem', align: 'right', cell: (r) => <strong>{formatMoney(r.balanceCents)}</strong> }
  ]

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-4">
        <CardTitle>Cuentas por pagar · pendiente {formatMoney(pending)}</CardTitle>
        <div className="flex items-center gap-2">
          <Switch id="pay-all" checked={includePaid} onCheckedChange={setIncludePaid} />
          <label htmlFor="pay-all">Mostrar también las pagadas</label>
        </div>
      </CardHeader>
      <CardContent>
        <DataTable
          label="Cuentas por pagar"
          rows={rows}
          columns={columns}
          rowKey={(r) => r.id}
          onRowClick={canPay ? (r) => r.balanceCents > 0 && setPaying(r) : undefined}
          height="calc(100vh - 20rem)"
          empty="No hay deudas pendientes con proveedores."
        />
      </CardContent>
      {paying && (
        <PayDialog
          payable={paying}
          onClose={() => setPaying(null)}
          onPaid={(list) => {
            setPaying(null)
            if (includePaid) void load()
            else setRows(list)
          }}
        />
      )}
    </Card>
  )
}

function PayDialog({ payable, onClose, onPaid }: { payable: Payable; onClose: () => void; onPaid: (rows: Payable[]) => void }) {
  const [opId] = useState(() => crypto.randomUUID())
  const [amount, setAmount] = useState(centsToInput(payable.balanceCents))
  const [method, setMethod] = useState<PaymentMethod>('transferencia')
  const [reference, setReference] = useState('')
  const [paidAt, setPaidAt] = useState(limaDate())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    const cents = parsePriceInput(amount)
    if (cents === null || cents <= 0) return setError('Monto inválido.')
    if (cents > payable.balanceCents) return setError(`El saldo es ${formatMoney(payable.balanceCents)}.`)
    const parsed = payablePaymentInputSchema.safeParse({ opId, payableId: payable.id, amountCents: cents, method, reference: reference.trim() || null, paidAt })
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Revise los datos.')
    setBusy(true)
    try {
      onPaid(await call('payables.pay', parsed.data))
      toast.success('Pago registrado')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>Registrar pago</DialogTitle>
        <DialogDescription>
          {payable.supplierName} · {payable.docLabel} · saldo {formatMoney(payable.balanceCents)}
        </DialogDescription>
        <div className="grid gap-3">
          <Field label="Monto (S/)" htmlFor="pay-amount">
            <Input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
          </Field>
          <Field label="Medio de pago" htmlFor="pay-method">
            <NativeSelect id="pay-method" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {Object.entries(PAYMENT_METHODS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="N° de operación (opcional)" htmlFor="pay-ref">
            <Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
          <Field label="Fecha de pago" htmlFor="pay-date">
            <Input id="pay-date" type="date" max={limaDate()} value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            Registrar pago
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
