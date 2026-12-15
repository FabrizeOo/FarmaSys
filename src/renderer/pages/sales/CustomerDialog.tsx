import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Search } from 'lucide-react'
import { isValidCustomerDoc } from '@shared/sales'
import { isValidDni, isValidRuc } from '@shared/validators'
import { CUSTOMER_DOC_TYPES, customerInputSchema, type Customer, type CustomerDocType, type CustomerInput } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { sessionGuard, useCan } from '@/stores/session'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'

interface Filled {
  name: string
  address: string | null
  phone: string | null
  email: string | null
  note: string | null
}

export function CustomerDialog({ onClose, onPick }: { onClose: () => void; onPick: (c: Customer) => void }) {
  const canEdit = useCan('clientes.editar')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Customer[]>([])
  const [form, setForm] = useState<CustomerInput>({ docType: 'DNI', docNumber: null, name: '', address: null, phone: null, email: null })
  const [error, setError] = useState<string | null>(null)
  const [looking, setLooking] = useState(false)
  const [lookupNote, setLookupNote] = useState<string | null>(null)
  /** Datos ya resueltos por documento: corregir un dígito y volver a escribirlo no gasta otra consulta. */
  const cache = useRef(new Map<string, Filled>())
  const lookupSeq = useRef(0)
  const formRef = useRef(form)
  formRef.current = form

  useEffect(() => {
    let cancelled = false
    const id = window.setTimeout(() => {
      const term = q.trim()
      if (term.length < 2) return setFound([])
      const formAtStart = formRef.current
      call('customers.search', { q: term })
        .then((rows) => {
          // Una respuesta de una búsqueda anterior no debe tocar lo que ya se está escribiendo.
          if (cancelled) return
          setFound(rows)
          // DNI o RUC completo sin cliente con ESE documento exacto (la búsqueda es por coincidencia parcial):
          // se pasa al formulario y se consulta, salvo que el cajero haya editado el formulario mientras tanto.
          const docType = isValidRuc(term) ? 'RUC' : isValidDni(term) ? 'DNI' : null
          const exact = rows.some((c) => c.docType === docType && c.docNumber === term)
          if (docType && !exact && formRef.current === formAtStart) setDoc(docType, term)
        })
        .catch(() => !cancelled && setFound([]))
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [q])

  const set = <K extends keyof CustomerInput>(k: K, v: CustomerInput[K]) => setForm((f) => ({ ...f, [k]: v }))

  /**
   * Cambia el documento. Si el anterior era un documento completo distinto, se borran nombre y datos de contacto:
   * nunca se mezclan los datos de una persona con el documento de otra (aunque la nueva consulta falle).
   */
  const setDoc = (docType: CustomerDocType, docNumber: string | null) =>
    setForm((f) => {
      // Solo DNI/RUC completos (los que se autocompletan); un CE de 9-12 caracteres puede seguir escribiéndose.
      const prevComplete = (f.docType === 'DNI' || f.docType === 'RUC') && !!f.docNumber && isValidCustomerDoc(f.docType, f.docNumber)
      const changed = f.docType !== docType || f.docNumber !== docNumber
      const base = prevComplete && changed ? { ...f, name: '', address: null, phone: null, email: null } : f
      return { ...base, docType, docNumber: docType === 'SIN_DOC' ? null : docNumber }
    })

  /** Aplica datos resueltos solo si el documento no cambió y sin pisar campos que el cajero editó mientras tanto. */
  const applyFilled = (docType: string, docNumber: string, data: Filled, before: CustomerInput) =>
    setForm((f) => {
      if (f.docType !== docType || f.docNumber !== docNumber) return f
      const untouched = <K extends 'name' | 'address' | 'phone' | 'email'>(k: K) => f[k] === before[k]
      return {
        ...f,
        name: untouched('name') ? data.name : f.name,
        address: untouched('address') && data.address ? data.address : f.address,
        phone: untouched('phone') && data.phone ? data.phone : f.phone,
        email: untouched('email') && data.email ? data.email : f.email
      }
    })

  /**
   * Completa los datos del documento: primero un cliente ya registrado (no gasta consultas y respeta sus datos),
   * después el cache de este diálogo y por último RENIEC/SUNAT. `remote` fuerza la consulta externa (botón 🔍).
   */
  const resolveDoc = async (docType: 'DNI' | 'RUC', docNumber: string, remote = false) => {
    const key = `${docType}:${docNumber}`
    const seq = ++lookupSeq.current
    const before = formRef.current
    const stale = () => seq !== lookupSeq.current
    const cached = cache.current.get(key)
    if (!remote && cached) {
      applyFilled(docType, docNumber, cached, before)
      setLookupNote(cached.note)
      setLooking(false)
      return
    }
    const current = sessionGuard()
    setLooking(true)
    setLookupNote(null)
    try {
      let filled: Filled | null = null
      if (!remote) {
        const local = (await call('customers.search', { q: docNumber })).find((c) => c.docType === docType && c.docNumber === docNumber)
        if (!current() || stale()) return
        if (local) filled = { name: local.name, address: local.address, phone: local.phone, email: local.email, note: 'Cliente ya registrado: se usan sus datos guardados.' }
      }
      if (!filled) {
        const r = await call('doclookup.query', { docType, docNumber })
        if (!current() || stale()) return
        const warn = r.docType === 'RUC' && ((r.status && r.status !== 'ACTIVO') || (r.condition && r.condition !== 'HABIDO'))
        filled = { name: r.name, address: r.address, phone: null, email: null, note: warn ? `Atención: RUC ${r.status ?? ''} / ${r.condition ?? ''}.` : null }
      }
      cache.current.set(key, filled)
      applyFilled(docType, docNumber, filled, before)
      setError(null)
      setLookupNote(filled.note)
    } catch (e) {
      if (!current() || stale()) return
      setLookupNote(errorMessage(e))
    } finally {
      if (!stale()) setLooking(false)
    }
  }

  const docReady = (form.docType === 'DNI' && isValidDni(form.docNumber ?? '')) || (form.docType === 'RUC' && isValidRuc(form.docNumber ?? ''))
  useEffect(() => {
    if (docReady) void resolveDoc(form.docType as 'DNI' | 'RUC', form.docNumber!)
    else {
      // Documento incompleto: cualquier respuesta pendiente queda obsoleta.
      lookupSeq.current++
      setLooking(false)
      setLookupNote(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.docType, form.docNumber])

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
            <NativeSelect id="cu-type" value={form.docType} onChange={(e) => setDoc(e.target.value as CustomerDocType, form.docNumber)}>
              {Object.entries(CUSTOMER_DOC_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Número" htmlFor="cu-num">
            <div className="flex gap-2">
              <Input
                id="cu-num"
                disabled={form.docType === 'SIN_DOC'}
                inputMode={form.docType === 'DNI' || form.docType === 'RUC' ? 'numeric' : undefined}
                maxLength={form.docType === 'DNI' ? 8 : form.docType === 'RUC' ? 11 : 15}
                value={form.docNumber ?? ''}
                onChange={(e) => {
                  const raw = form.docType === 'DNI' || form.docType === 'RUC' ? e.target.value.replace(/\D/g, '') : e.target.value.trim()
                  setDoc(form.docType, raw || null)
                }}
              />
              {(form.docType === 'DNI' || form.docType === 'RUC') && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!docReady || looking}
                  aria-label={form.docType === 'DNI' ? 'Consultar en RENIEC' : 'Consultar en SUNAT'}
                  title={form.docType === 'DNI' ? 'Consultar en RENIEC' : 'Consultar en SUNAT'}
                  onClick={() => void resolveDoc(form.docType as 'DNI' | 'RUC', form.docNumber!, true)}
                >
                  {looking ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
                </Button>
              )}
            </div>
          </Field>
          {(looking || lookupNote) && (
            <p role="status" className={`text-sm sm:col-span-2 ${lookupNote ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
              {looking ? `Consultando ${form.docType === 'DNI' ? 'RENIEC' : 'SUNAT'}…` : lookupNote}
            </p>
          )}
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
