import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import type { ProductRow } from '@shared/catalog'
import { addDays, isValidIsoDate, limaDate } from '@shared/dates'
import {
  PURCHASE_DOC_TYPES,
  purchaseInputSchema,
  suggestedPriceCents,
  type PurchaseDocType,
  type PurchaseInput,
  type PurchasePreview,
  type PurchaseProductInfo,
  type Supplier
} from '@shared/purchases'
import { call, errorMessage } from '@/lib/api'
import { centsToInput, formatMoney, parsePriceInput } from '@/lib/format'
import { useCan } from '@/stores/session'
import { ProductPicker } from '@/components/products/ProductPicker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'

interface Line {
  key: number
  info: PurchaseProductInfo
  unitId: string
  qty: string
  bonus: string
  lotCode: string
  expiry: string
  cost: string
  discount: string
  newPrice: string
}

const intOf = (t: string): number => (/^\d+$/.test(t.trim()) ? Number(t.trim()) : NaN)
const money = (t: string): number | null => (t.trim() === '' ? 0 : parsePriceInput(t))

export function PurchaseForm({ onDone }: { onDone: () => void }) {
  const canPrices = useCan('precios.editar')
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [supplierId, setSupplierId] = useState('')
  const [docType, setDocType] = useState<PurchaseDocType>('factura')
  const [series, setSeries] = useState('')
  const [number, setNumber] = useState('')
  const [issueDate, setIssueDate] = useState(limaDate())
  const [condition, setCondition] = useState<'contado' | 'credito'>('contado')
  const [dueDate, setDueDate] = useState('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [picker, setPicker] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<{ input: PurchaseInput; preview: PurchasePreview } | null>(null)

  useEffect(() => {
    call('suppliers.list')
      .then((s) => setSuppliers(s.filter((x) => x.active)))
      .catch((e) => setError(errorMessage(e)))
  }, [])

  const chooseSupplier = (id: string) => {
    setSupplierId(id)
    const s = suppliers.find((x) => x.id === id)
    if (s) {
      setCondition(s.paymentTermsDays > 0 ? 'credito' : 'contado')
      setDueDate(s.paymentTermsDays > 0 ? addDays(issueDate, s.paymentTermsDays) : '')
    }
  }

  const addProduct = async (p: ProductRow | null) => {
    if (!p) return
    setPicker((n) => n + 1)
    try {
      const info = await call('purchases.productInfo', { productId: p.id })
      setLines((ls) => [
        ...ls,
        {
          key: Date.now(),
          info,
          unitId: info.units[0]?.id ?? '',
          qty: '',
          bonus: '',
          lotCode: '',
          expiry: '',
          cost: '',
          discount: '',
          newPrice: ''
        }
      ])
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const update = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  const total = useMemo(
    () =>
      lines.reduce((sum, l) => {
        const q = intOf(l.qty)
        const c = money(l.cost)
        const d = money(l.discount)
        return Number.isFinite(q) && c !== null && d !== null ? sum + q * c - d : sum
      }, 0),
    [lines]
  )

  const build = (): PurchaseInput | string => {
    if (!supplierId) return 'Elija el proveedor.'
    if (lines.length === 0) return 'Agregue al menos un producto.'
    const items = []
    for (const [i, l] of lines.entries()) {
      const n = `Línea ${i + 1} (${l.info.name})`
      const qty = intOf(l.qty)
      const bonus = l.bonus.trim() === '' ? 0 : intOf(l.bonus)
      const cost = parsePriceInput(l.cost)
      const discount = money(l.discount)
      const newPrice = l.newPrice.trim() === '' ? null : parsePriceInput(l.newPrice)
      if (!Number.isInteger(qty) || qty < 1) return `${n}: indique la cantidad.`
      if (!Number.isInteger(bonus)) return `${n}: bonificación inválida.`
      if (!l.lotCode.trim()) return `${n}: indique el lote.`
      if (!isValidIsoDate(l.expiry)) return `${n}: indique el vencimiento.`
      if (cost === null) return `${n}: costo inválido (use punto decimal, p. ej. 12.50).`
      if (discount === null) return `${n}: descuento inválido.`
      if (l.newPrice.trim() !== '' && newPrice === null) return `${n}: precio de venta inválido.`
      items.push({
        productId: l.info.productId,
        unitId: l.unitId,
        qtyUnits: qty,
        bonusUnits: bonus,
        lotCode: l.lotCode.trim(),
        expiryDate: l.expiry,
        unitCostCents: cost,
        discountCents: discount,
        newSalePriceCents: newPrice
      })
    }
    const parsed = purchaseInputSchema.safeParse({
      supplierId,
      docType,
      docSeries: series.trim() || null,
      docNumber: number.trim(),
      issueDate,
      paymentCondition: condition,
      dueDate: condition === 'credito' ? dueDate || null : null,
      notes: notes.trim() || null,
      items,
      acceptShortExpiry: false
    })
    return parsed.success ? parsed.data : (parsed.error.issues[0]?.message ?? 'Revise los datos.')
  }

  const submit = async () => {
    setError(null)
    const input = build()
    if (typeof input === 'string') return setError(input)
    setBusy(true)
    try {
      const preview = await call('purchases.preview', input)
      setConfirm({ input, preview })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const register = async () => {
    if (!confirm) return
    setBusy(true)
    try {
      const p = await call('purchases.register', { ...confirm.input, acceptShortExpiry: confirm.preview.shortExpiry.length > 0 })
      toast.success(`Compra registrada: ${p.docLabel}`)
      setConfirm(null)
      onDone()
    } catch (e) {
      setConfirm(null)
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Registrar compra</CardTitle>
        <CardDescription>Al confirmar, la mercadería ingresa al stock por lote y se recalcula el costo promedio.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Proveedor" htmlFor="pu-supplier" className="lg:col-span-2">
            <NativeSelect id="pu-supplier" value={supplierId} onChange={(e) => chooseSupplier(e.target.value)}>
              <option value="">Elija un proveedor…</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.businessName} — {s.ruc}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Comprobante" htmlFor="pu-doctype">
            <NativeSelect id="pu-doctype" value={docType} onChange={(e) => setDocType(e.target.value as PurchaseDocType)}>
              {Object.entries(PURCHASE_DOC_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-[6rem_1fr] gap-2">
            <Field label="Serie" htmlFor="pu-series">
              <Input id="pu-series" maxLength={10} value={series} onChange={(e) => setSeries(e.target.value.toUpperCase())} />
            </Field>
            <Field label="Número" htmlFor="pu-number">
              <Input id="pu-number" maxLength={20} value={number} onChange={(e) => setNumber(e.target.value)} />
            </Field>
          </div>
          <Field label="Fecha de emisión" htmlFor="pu-issue">
            <Input id="pu-issue" type="date" max={limaDate()} value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </Field>
          <Field label="Condición de pago" htmlFor="pu-cond">
            <NativeSelect id="pu-cond" value={condition} onChange={(e) => setCondition(e.target.value as 'contado' | 'credito')}>
              <option value="contado">Contado</option>
              <option value="credito">Crédito</option>
            </NativeSelect>
          </Field>
          {condition === 'credito' && (
            <Field label="Vence el pago" htmlFor="pu-due">
              <Input id="pu-due" type="date" min={issueDate} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
          )}
          <Field label="Notas (opcional)" htmlFor="pu-notes" className={condition === 'credito' ? '' : 'lg:col-span-2'}>
            <Input id="pu-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>

        <Field label="Agregar producto" htmlFor="pu-product">
          <ProductPicker key={picker} id="pu-product" value={null} onChange={(p) => void addProduct(p)} />
        </Field>

        <div className="grid gap-3">
          {lines.map((l, i) => (
            <LineEditor key={l.key} index={i} line={l} canPrices={canPrices} onChange={(patch) => update(l.key, patch)} onRemove={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
          ))}
          {lines.length === 0 && <p className="text-sm text-muted-foreground">Busque un producto o escanee su código de barras para agregarlo.</p>}
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
          <p className="text-lg">
            Total del comprobante: <strong>{formatMoney(total)}</strong>
          </p>
          <Button size="lg" disabled={busy} onClick={() => void submit()}>
            Revisar y confirmar
          </Button>
        </div>
      </CardContent>

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="max-w-lg">
          <DialogTitle>Confirmar compra</DialogTitle>
          <DialogDescription>Revise los importes antes de ingresar la mercadería.</DialogDescription>
          {confirm && (
            <div className="grid gap-3 text-sm">
              <p>
                Subtotal: {formatMoney(confirm.preview.subtotalCents)} · IGV: {formatMoney(confirm.preview.igvCents)} · <strong>Total: {formatMoney(confirm.preview.totalCents)}</strong>
              </p>
              {confirm.preview.shortExpiry.length > 0 && (
                <div role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
                  <p className="font-medium">Vencimiento corto (menos de {confirm.preview.minMonths} meses):</p>
                  <ul className="mt-1 list-disc pl-5">
                    {confirm.preview.shortExpiry.map((w) => (
                      <li key={w.lineNo}>
                        {w.productName}: vence {w.expiryDate} ({w.months} {w.months === 1 ? 'mes' : 'meses'})
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1">Si confirma, la compra se registra igual y queda anotado en la auditoría.</p>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Volver
            </Button>
            <Button disabled={busy} onClick={() => void register()}>
              {confirm?.preview.shortExpiry.length ? 'Aceptar advertencias y registrar' : 'Registrar compra'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function LineEditor({
  index,
  line: l,
  canPrices,
  onChange,
  onRemove
}: {
  index: number
  line: Line
  canPrices: boolean
  onChange: (patch: Partial<Line>) => void
  onRemove: () => void
}) {
  const unit = l.info.units.find((u) => u.id === l.unitId)
  const qty = intOf(l.qty)
  const cost = parsePriceInput(l.cost)
  const discount = money(l.discount) ?? 0
  // Costo neto por unidad de compra (después del descuento) para sugerir el precio de venta.
  const netUnit = cost !== null && Number.isInteger(qty) && qty > 0 ? Math.round((cost * qty - discount) / qty) : null
  const suggested = netUnit !== null ? suggestedPriceCents(netUnit, l.info.marginBp) : null
  const id = (f: string) => `pl-${l.key}-${f}`

  return (
    <div className="grid gap-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">
          {index + 1}. {l.info.name}
          {l.info.lastCostCents != null && <span className="ml-2 text-sm font-normal text-muted-foreground">Último costo base: {formatMoney(l.info.lastCostCents)}</span>}
        </p>
        <Button variant="ghost" size="icon" aria-label={`Quitar ${l.info.name}`} onClick={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Field label="Unidad" htmlFor={id('unit')}>
          <NativeSelect id={id('unit')} value={l.unitId} onChange={(e) => onChange({ unitId: e.target.value })}>
            {l.info.units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} (×{u.factor})
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Cantidad" htmlFor={id('qty')}>
          <Input id={id('qty')} inputMode="numeric" value={l.qty} onChange={(e) => onChange({ qty: e.target.value })} />
        </Field>
        <Field label="Bonificación" htmlFor={id('bonus')}>
          <Input id={id('bonus')} inputMode="numeric" value={l.bonus} onChange={(e) => onChange({ bonus: e.target.value })} />
        </Field>
        <Field label="Lote" htmlFor={id('lot')}>
          <Input id={id('lot')} value={l.lotCode} onChange={(e) => onChange({ lotCode: e.target.value })} />
        </Field>
        <Field label="Vencimiento" htmlFor={id('exp')}>
          <Input id={id('exp')} type="date" value={l.expiry} onChange={(e) => onChange({ expiry: e.target.value })} />
        </Field>
        <Field label="Costo unit. (con IGV)" htmlFor={id('cost')}>
          <Input id={id('cost')} inputMode="decimal" value={l.cost} onChange={(e) => onChange({ cost: e.target.value })} />
        </Field>
        <Field label="Descuento total" htmlFor={id('disc')}>
          <Input id={id('disc')} inputMode="decimal" value={l.discount} onChange={(e) => onChange({ discount: e.target.value })} />
        </Field>
        {canPrices && (
          <Field label="Nuevo precio venta" htmlFor={id('price')} help={unit ? `Actual: ${formatMoney(unit.priceCents)}` : undefined}>
            <Input id={id('price')} inputMode="decimal" placeholder="Sin cambio" value={l.newPrice} onChange={(e) => onChange({ newPrice: e.target.value })} />
          </Field>
        )}
      </div>
      {canPrices && suggested !== null && unit && (
        <p className="text-sm text-muted-foreground">
          Precio sugerido por {unit.name} (margen {(l.info.marginBp / 100).toFixed(0)}%): {formatMoney(suggested)}{' '}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onChange({ newPrice: centsToInput(suggested) })}>
            Usar sugerido
          </Button>
        </p>
      )}
    </div>
  )
}
