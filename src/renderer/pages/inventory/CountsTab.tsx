import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ClipboardList, Plus } from 'lucide-react'
import { formatLimaDateTime, isValidIsoDate } from '@shared/dates'
import type { CatalogOptions, ProductRow } from '@shared/catalog'
import type { CountDetail, CountItem, CountSummary } from '@shared/inventory'
import type { ApprovalPayload } from '@/components/auth/ApprovalDialog'
import { requestApproval } from '@/components/auth/ApprovalDialog'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatInt } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { ProductPicker } from '@/components/products/ProductPicker'

const STATUS: Record<CountSummary['status'], { label: string; variant: 'default' | 'success' | 'muted' }> = {
  en_curso: { label: 'En curso', variant: 'default' },
  confirmada: { label: 'Confirmada', variant: 'success' },
  cancelada: { label: 'Cancelada', variant: 'muted' }
}

export function CountsTab() {
  const [list, setList] = useState<CountSummary[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)

  const load = () =>
    call('counts.list')
      .then((l) => {
        setList(l)
        const current = l.find((c) => c.status === 'en_curso')
        if (current) setOpenId((id) => id ?? current.id)
      })
      .catch((e) => toast.error(errorMessage(e)))
  useEffect(() => {
    void load()
  }, [])

  if (openId) {
    return (
      <CountSheet
        id={openId}
        onBack={() => {
          setOpenId(null)
          void load()
        }}
      />
    )
  }
  const inProgress = list?.some((c) => c.status === 'en_curso')

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Genere la lista, cuente lo que hay en el estante e ingréselo. Al confirmar (con PIN del supervisor), las diferencias se registran en el kardex.
          Evite vender los productos mientras los cuenta.
        </p>
        <Button onClick={() => setStarting(true)} disabled={!!inProgress}>
          <Plus /> Nueva toma
        </Button>
      </div>
      {list && list.length === 0 && <p className="text-muted-foreground">Todavía no se hizo ninguna toma de inventario.</p>}
      <div className="grid gap-2">
        {list?.map((c) => (
          <button
            key={c.id}
            onClick={() => setOpenId(c.id)}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-muted/50"
          >
            <div>
              <div className="font-medium">{c.scopeLabel}</div>
              <div className="text-sm text-muted-foreground">
                {formatLimaDateTime(c.startedAt)} · {c.startedBy}
              </div>
            </div>
            <div className="flex items-center gap-3 text-sm">
              <span>
                {formatInt(c.counted)}/{formatInt(c.items)} contados · {formatInt(c.differences)} diferencias
              </span>
              <Badge variant={STATUS[c.status].variant}>{STATUS[c.status].label}</Badge>
            </div>
          </button>
        ))}
      </div>
      <StartDialog
        open={starting}
        onClose={() => setStarting(false)}
        onStarted={(d) => {
          setStarting(false)
          setOpenId(d.id)
        }}
      />
    </div>
  )
}

function StartDialog({ open, onClose, onStarted }: { open: boolean; onClose: () => void; onStarted: (d: CountDetail) => void }) {
  const [options, setOptions] = useState<CatalogOptions | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [shelf, setShelf] = useState('')
  const [includeZero, setIncludeZero] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) call('catalog.options').then(setOptions).catch(() => undefined)
  }, [open])
  const start = async () => {
    setBusy(true)
    try {
      onStarted(await call('counts.start', { categoryId: categoryId || null, shelfLocation: shelf || null, includeZero }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>Nueva toma de inventario</DialogTitle>
        <DialogDescription>Puede contar todo o solo una categoría o un estante.</DialogDescription>
        <Field label="Categoría" htmlFor="cnt-cat">
          <NativeSelect id="cnt-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Todas</option>
            {options?.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Ubicación / estante" htmlFor="cnt-shelf">
          <NativeSelect id="cnt-shelf" value={shelf} onChange={(e) => setShelf(e.target.value)}>
            <option value="">Todas</option>
            {options?.shelfLocations.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeZero} onChange={(e) => setIncludeZero(e.target.checked)} /> Incluir lotes con stock cero
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void start()} disabled={busy}>
            <ClipboardList /> Generar lista
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CountSheet({ id, onBack }: { id: string; onBack: () => void }) {
  const [count, setCount] = useState<CountDetail | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState('')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = () =>
    call('counts.get', { id })
      .then(setCount)
      .catch((e) => toast.error(errorMessage(e)))
  useEffect(() => {
    void load()
  }, [id])

  const editable = count?.status === 'en_curso'
  const lines = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return (count?.lines ?? []).filter((l) => !f || l.productName.toLowerCase().includes(f) || l.lotCode.toLowerCase().includes(f))
  }, [count, filter])

  const save = async (item: CountItem) => {
    const raw = drafts[item.id]
    if (raw === undefined) return
    const value = raw.trim() === '' ? null : Number(raw)
    if (value !== null && (!Number.isInteger(value) || value < 0)) {
      toast.error('Ingrese un número entero (0 o más).')
      return
    }
    try {
      await call('counts.setCounted', { countId: id, itemId: item.id, countedBase: value })
      setCount((c) =>
        c ? { ...c, lines: c.lines.map((l) => (l.id === item.id ? { ...l, countedBase: value, differenceBase: value === null ? null : value - l.expectedBase } : l)) } : c
      )
      setDrafts(({ [item.id]: _, ...rest }) => rest)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const confirm = async () => {
    if (!count) return
    if (Object.keys(drafts).length) return toast.error('Hay cantidades sin guardar: presione Enter o salga del campo.')
    const pending = count.lines.filter((l) => l.countedBase === null).length
    if (pending && !window.confirm(`${pending} lotes no se contaron y no se ajustarán. ¿Continuar?`)) return
    setBusy(true)
    try {
      const payload = (await call('counts.approvalPayload', { countId: id })) as ApprovalPayload
      const diffs = count.lines.filter((l) => l.differenceBase).length
      const approval = await requestApproval('inventario.toma_fisica', payload, `${count.scopeLabel}: ${diffs} diferencias`)
      if (!approval) return
      const r = await call('counts.confirm', { countId: id, approvalId: approval.approvalId })
      toast.success(`Toma confirmada: ${r.adjustments} ajustes registrados`)
      onBack()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (!window.confirm('¿Cancelar esta toma? No se ajustará nada.')) return
    try {
      await call('counts.cancel', { countId: id })
      onBack()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  if (!count) return <p className="text-muted-foreground">Cargando…</p>
  const counted = count.lines.filter((l) => l.countedBase !== null).length
  const diffs = count.lines.filter((l) => l.differenceBase).length

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{count.scopeLabel}</CardTitle>
            <CardDescription>
              {formatLimaDateTime(count.startedAt)} · {count.startedBy} · {counted}/{count.lines.length} contados · {diffs} diferencias
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={onBack}>
              Volver
            </Button>
            {editable && (
              <>
                <Button variant="outline" onClick={() => setAdding(true)}>
                  <Plus /> Lote encontrado
                </Button>
                <Button variant="outline" onClick={() => void cancel()}>
                  Cancelar toma
                </Button>
                <Button onClick={() => void confirm()} disabled={busy || counted === 0}>
                  Confirmar (PIN)
                </Button>
              </>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        <Input placeholder="Filtrar por producto o lote" value={filter} onChange={(e) => setFilter(e.target.value)} className="max-w-sm" aria-label="Filtrar" />
        <div className="max-h-[calc(100vh-22rem)] overflow-y-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-muted text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Producto</th>
                <th className="font-medium">Ubic.</th>
                <th className="font-medium">Lote</th>
                <th className="text-right font-medium">Sistema</th>
                <th className="w-32 px-3 text-right font-medium">Contado</th>
                <th className="pr-3 text-right font-medium">Diferencia</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="border-t border-border">
                  <td className="px-3 py-1.5">
                    {l.productName}
                    {l.movedSince && editable && (
                      <Badge variant="warning" className="ml-2" title="Este lote tuvo ventas o movimientos después de generar la lista: cuéntelo justo antes de anotar">
                        Tuvo movimientos
                      </Badge>
                    )}
                  </td>
                  <td>{l.shelfLocation ?? '—'}</td>
                  <td className="font-mono text-xs">
                    {l.lotCode} · {formatDate(l.expiryDate)}
                  </td>
                  <td className="text-right">{formatInt(l.expectedBase)}</td>
                  <td className="px-3 text-right">
                    {editable ? (
                      <Input
                        aria-label={`Contado ${l.productName} lote ${l.lotCode}`}
                        className="h-9 text-right"
                        inputMode="numeric"
                        value={drafts[l.id] ?? (l.countedBase === null ? '' : String(l.countedBase))}
                        onChange={(e) => setDrafts((d) => ({ ...d, [l.id]: e.target.value }))}
                        onBlur={() => void save(l)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
                      />
                    ) : l.countedBase === null ? (
                      '—'
                    ) : (
                      formatInt(l.countedBase)
                    )}
                  </td>
                  <td className={`pr-3 text-right font-semibold ${l.differenceBase ? (l.differenceBase > 0 ? 'text-success' : 'text-destructive') : ''}`}>
                    {l.differenceBase === null ? '' : l.differenceBase > 0 ? `+${formatInt(l.differenceBase)}` : formatInt(l.differenceBase)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">Cantidades en la unidad mínima de cada producto (tableta, ml, unidad…).</p>
      </CardContent>
      <AddLotDialog open={adding} countId={id} onClose={() => setAdding(false)} onAdded={(d) => (setAdding(false), setCount(d))} />
    </Card>
  )
}

function AddLotDialog({ open, countId, onClose, onAdded }: { open: boolean; countId: string; onClose: () => void; onAdded: (d: CountDetail) => void }) {
  const [product, setProduct] = useState<ProductRow | null>(null)
  const [lotCode, setLotCode] = useState('')
  const [expiry, setExpiry] = useState('')
  useEffect(() => {
    if (open) {
      setProduct(null)
      setLotCode('')
      setExpiry('')
    }
  }, [open])
  const add = async () => {
    if (!product || !lotCode.trim() || !isValidIsoDate(expiry)) return toast.error('Complete producto, lote y vencimiento.')
    try {
      onAdded(await call('counts.addLot', { countId, productId: product.id, lotCode: lotCode.trim(), expiryDate: expiry }))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>Lote encontrado en el estante</DialogTitle>
        <DialogDescription>Para mercadería que no estaba en la lista. Luego ingrese lo contado.</DialogDescription>
        <Field label="Producto" htmlFor="cnt-add-product">
          <ProductPicker id="cnt-add-product" value={product} onChange={setProduct} autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Lote" htmlFor="cnt-add-lot">
            <Input id="cnt-add-lot" value={lotCode} onChange={(e) => setLotCode(e.target.value)} maxLength={30} />
          </Field>
          <Field label="Vencimiento" htmlFor="cnt-add-exp">
            <Input id="cnt-add-exp" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void add()}>Agregar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
