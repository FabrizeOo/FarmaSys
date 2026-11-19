import { useEffect, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { supplierInputSchema, type Supplier, type SupplierInput } from '@shared/purchases'
import { call, errorMessage } from '@/lib/api'
import { formatMoney } from '@/lib/format'
import { useCan } from '@/stores/session'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

const EMPTY: SupplierInput = {
  ruc: '',
  businessName: '',
  tradeName: null,
  contactName: null,
  phone: null,
  email: null,
  address: null,
  paymentTermsDays: 0,
  notes: null,
  active: true
}

export function SuppliersTab() {
  const canEdit = useCan('proveedores.editar')
  const [rows, setRows] = useState<Supplier[]>([])
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null)
  const load = () => call('suppliers.list').then(setRows).catch((e) => toast.error(errorMessage(e)))
  useEffect(() => void load(), [])

  const columns: Column<Supplier>[] = [
    { id: 'name', header: 'Proveedor', width: '2fr', cell: (s) => <span className="font-medium">{s.businessName}</span> },
    { id: 'ruc', header: 'RUC', width: '9rem', cell: (s) => s.ruc },
    { id: 'contact', header: 'Contacto', width: '1.5fr', cell: (s) => [s.contactName, s.phone].filter(Boolean).join(' · ') || '—' },
    { id: 'terms', header: 'Crédito', width: '7rem', cell: (s) => (s.paymentTermsDays ? `${s.paymentTermsDays} días` : 'Contado') },
    { id: 'pending', header: 'Por pagar', width: '8rem', align: 'right', cell: (s) => (s.pendingCents ? formatMoney(s.pendingCents) : '—') },
    { id: 'state', header: 'Estado', width: '7rem', cell: (s) => (s.active ? <Badge variant="success">Activo</Badge> : <Badge variant="muted">Inactivo</Badge>) }
  ]

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-4">
        <CardTitle>Proveedores y droguerías</CardTitle>
        {canEdit && (
          <Button size="lg" onClick={() => setEditing('new')}>
            Nuevo proveedor
          </Button>
        )}
      </CardHeader>
      <CardContent>
        <DataTable
          label="Proveedores"
          rows={rows}
          columns={columns}
          rowKey={(s) => s.id}
          onRowClick={canEdit ? (s) => setEditing(s) : undefined}
          height="calc(100vh - 20rem)"
          empty="Aún no hay proveedores registrados."
        />
      </CardContent>
      {editing && (
        <SupplierDialog
          supplier={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void load()
          }}
        />
      )}
    </Card>
  )
}

function SupplierDialog({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<SupplierInput>(supplier ?? EMPTY)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof SupplierInput>(k: K, v: SupplierInput[K]) => setData((d) => ({ ...d, [k]: v }))
  const text = (k: 'tradeName' | 'contactName' | 'phone' | 'email' | 'address' | 'notes') => ({
    value: data[k] ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.value || null)
  })

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const parsed = supplierInputSchema.safeParse(data)
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])))
      return
    }
    setErrors({})
    setBusy(true)
    try {
      await call('suppliers.save', { id: supplier?.id ?? null, data: parsed.data })
      toast.success('Proveedor guardado')
      onSaved()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{supplier ? 'Editar proveedor' : 'Nuevo proveedor'}</DialogTitle>
        <DialogDescription>El RUC se valida con su dígito verificador.</DialogDescription>
        <form onSubmit={(e) => void submit(e)} className="grid gap-4 sm:grid-cols-2" noValidate>
          <Field label="RUC" htmlFor="sup-ruc" error={errors.ruc}>
            <Input id="sup-ruc" inputMode="numeric" maxLength={11} value={data.ruc} onChange={(e) => set('ruc', e.target.value.replace(/\D/g, ''))} autoFocus />
          </Field>
          <Field label="Razón social" htmlFor="sup-name" error={errors.businessName}>
            <Input id="sup-name" value={data.businessName} onChange={(e) => set('businessName', e.target.value)} />
          </Field>
          <Field label="Nombre comercial (opcional)" htmlFor="sup-trade">
            <Input id="sup-trade" {...text('tradeName')} />
          </Field>
          <Field label="Contacto (opcional)" htmlFor="sup-contact">
            <Input id="sup-contact" {...text('contactName')} />
          </Field>
          <Field label="Teléfono (opcional)" htmlFor="sup-phone">
            <Input id="sup-phone" {...text('phone')} />
          </Field>
          <Field label="Correo (opcional)" htmlFor="sup-email" error={errors.email}>
            <Input id="sup-email" type="email" {...text('email')} />
          </Field>
          <Field label="Dirección (opcional)" htmlFor="sup-address" className="sm:col-span-2">
            <Input id="sup-address" {...text('address')} />
          </Field>
          <Field label="Días de crédito (0 = contado)" htmlFor="sup-terms" error={errors.paymentTermsDays}>
            <Input
              id="sup-terms"
              inputMode="numeric"
              value={String(data.paymentTermsDays)}
              onChange={(e) => set('paymentTermsDays', Number(e.target.value.replace(/\D/g, '') || 0))}
            />
          </Field>
          <div className="flex items-center gap-3 self-end pb-2">
            <Switch id="sup-active" checked={data.active} onCheckedChange={(v) => set('active', v)} />
            <label htmlFor="sup-active">Proveedor activo</label>
          </div>
          <Field label="Notas (opcional)" htmlFor="sup-notes" className="sm:col-span-2">
            <Input id="sup-notes" {...text('notes')} />
          </Field>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={busy}>
              Guardar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
