import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { CUSTOMER_DOC_TYPES, customerInputSchema, type Customer, type CustomerDocType, type CustomerInput } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { sessionGuard, useCan } from '@/stores/session'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'

export function CustomerDialog({ onClose, onPick }: { onClose: () => void; onPick: (c: Customer) => void }) {
  const canEdit = useCan('clientes.editar')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Customer[]>([])
  const [form, setForm] = useState<CustomerInput>({ docType: 'DNI', docNumber: null, name: '', address: null, phone: null, email: null })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const id = window.setTimeout(() => {
      if (q.trim().length >= 2) call('customers.search', { q }).then(setFound).catch(() => setFound([]))
      else setFound([])
    }, 150)
    return () => window.clearTimeout(id)
  }, [q])

  const set = <K extends keyof CustomerInput>(k: K, v: CustomerInput[K]) => setForm((f) => ({ ...f, [k]: v }))

  const save = async () => {
    const current = sessionGuard()
    const parsed = customerInputSchema.safeParse(form)
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Revise los datos.')
    try {
      // Sin permiso de clientes o sin documento, el cliente se usa solo en esta venta (no se guarda).
      const saved = canEdit ? await call('customers.save', parsed.data) : null
      if (!current()) return
      onPick(saved ?? { ...parsed.data, id: '' })
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogTitle>Cliente</DialogTitle>
        <DialogDescription>Busque por DNI, RUC o nombre, o registre uno nuevo.</DialogDescription>
        <Input autoFocus aria-label="Buscar cliente" placeholder="DNI, RUC o nombre" value={q} onChange={(e) => setQ(e.target.value)} />
        {found.length > 0 && (
          <ul className="max-h-48 overflow-auto rounded-md border">
            {found.map((c) => (
              <li key={c.id}>
                <button type="button" className="w-full px-3 py-2 text-left hover:bg-accent" onClick={() => onPick(c)}>
                  <span className="font-medium">{c.name}</span>{' '}
                  <span className="text-sm text-muted-foreground">
                    {c.docType} {c.docNumber}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-[10rem_1fr]">
          <Field label="Documento" htmlFor="cu-type">
            <NativeSelect id="cu-type" value={form.docType} onChange={(e) => set('docType', e.target.value as CustomerDocType)}>
              {Object.entries(CUSTOMER_DOC_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Número" htmlFor="cu-num">
            <Input id="cu-num" disabled={form.docType === 'SIN_DOC'} value={form.docNumber ?? ''} onChange={(e) => set('docNumber', e.target.value.trim() || null)} />
          </Field>
          <Field label={form.docType === 'RUC' ? 'Razón social' : 'Nombre completo'} htmlFor="cu-name" className="sm:col-span-2">
            <Input id="cu-name" value={form.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label={form.docType === 'RUC' ? 'Dirección (obligatoria en factura)' : 'Dirección (opcional)'} htmlFor="cu-addr" className="sm:col-span-2">
            <Input id="cu-addr" value={form.address ?? ''} onChange={(e) => set('address', e.target.value || null)} />
          </Field>
          <Field label="Teléfono (opcional)" htmlFor="cu-phone" className="sm:col-span-2">
            <Input id="cu-phone" value={form.phone ?? ''} onChange={(e) => set('phone', e.target.value || null)} />
          </Field>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void save()}>Usar este cliente</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
