import { useEffect, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import type { ProductDetail } from '@shared/catalog'
import { isValidIsoDate, limaDate } from '@shared/dates'
import { call, errorMessage } from '@/lib/api'
import { formatQty, pluralUnit } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useCan } from '@/stores/session'
import { productLabel } from '@/components/products/ProductPicker'

interface Line {
  lotCode: string
  expiryDate: string
  qty: string
  cost: string
}

const emptyLine = (): Line => ({ lotCode: '', expiryDate: '', qty: '', cost: '' })

/** Carga del stock con el que la farmacia empieza a usar el sistema (una sola vez por producto). */
export function InitialStockDialog({
  open,
  product,
  onClose,
  onSaved
}: {
  open: boolean
  product: ProductDetail
  onClose: () => void
  onSaved: (p: ProductDetail) => void
}) {
  const canCost = useCan('costos.ver')
  const [lines, setLines] = useState<Line[]>([emptyLine()])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) {
      setLines([emptyLine()])
      setError(null)
    }
  }, [open])

  const update = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const today = limaDate()

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    const parsed = []
    for (const [i, l] of lines.entries()) {
      const n = i + 1
      if (!l.lotCode.trim()) return setError(`Fila ${n}: indique el lote.`)
      if (!isValidIsoDate(l.expiryDate)) return setError(`Fila ${n}: fecha de vencimiento inválida.`)
      const qty = Number(l.qty)
      if (!Number.isInteger(qty) || qty <= 0) return setError(`Fila ${n}: cantidad inválida.`)
      let cost: number | null = null
      if (canCost && l.cost.trim()) {
        const t = l.cost.trim().replace(',', '.')
        if (!/^\d{1,6}(\.\d{1,4})?$/.test(t)) return setError(`Fila ${n}: costo inválido (hasta 4 decimales).`)
        cost = Number(t) * 100
      }
      parsed.push({ lotCode: l.lotCode.trim(), expiryDate: l.expiryDate, qtyBase: qty, unitCostCents: cost })
    }
    setBusy(true)
    try {
      const saved = await call('inventory.initialStock', { productId: product.id, lines: parsed })
      toast.success('Inventario inicial registrado')
      onSaved(saved)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogTitle>Inventario inicial</DialogTitle>
        <DialogDescription>
          {productLabel(product)}. Ingrese lo que hay hoy en el estante, por lote, en {pluralUnit(product.baseUnitName, 2)} (unidad mínima). Solo se puede hacer
          una vez; después el stock entra por compras.
        </DialogDescription>
        <form onSubmit={(e) => void submit(e)} className="grid gap-3" noValidate>
          <div className={`grid gap-2 text-sm font-medium ${canCost ? 'grid-cols-[1fr_10rem_8rem_9rem_auto]' : 'grid-cols-[1fr_10rem_8rem_auto]'}`}>
            <span>Lote</span>
            <span>Vencimiento</span>
            <span>Cantidad</span>
            {canCost && <span>Costo por {product.baseUnitName} (S/)</span>}
            <span />
          </div>
          {lines.map((l, i) => (
            <div key={i} className={`grid items-center gap-2 ${canCost ? 'grid-cols-[1fr_10rem_8rem_9rem_auto]' : 'grid-cols-[1fr_10rem_8rem_auto]'}`}>
              <Input aria-label={`Lote fila ${i + 1}`} value={l.lotCode} maxLength={30} onChange={(e) => update(i, { lotCode: e.target.value })} />
              <Input aria-label={`Vencimiento fila ${i + 1}`} type="date" value={l.expiryDate} onChange={(e) => update(i, { expiryDate: e.target.value })} />
              <Input aria-label={`Cantidad fila ${i + 1}`} type="number" min={1} step={1} value={l.qty} onChange={(e) => update(i, { qty: e.target.value })} />
              {canCost && (
                <Input aria-label={`Costo fila ${i + 1}`} inputMode="decimal" placeholder="0.0000" value={l.cost} onChange={(e) => update(i, { cost: e.target.value })} />
              )}
              <Button type="button" variant="ghost" size="icon" aria-label="Quitar fila" disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                <Trash2 className="!size-4" />
              </Button>
            </div>
          ))}
          {lines.some((l) => isValidIsoDate(l.expiryDate) && l.expiryDate < today) && (
            <p className="rounded-md bg-warning/15 px-3 py-2 text-sm">Hay lotes ya vencidos: quedarán bloqueados para la venta.</p>
          )}
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => setLines((ls) => [...ls, emptyLine()])} disabled={lines.length >= 50}>
              <Plus className="!size-4" /> Otro lote
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Total: {formatQty(lines.reduce((s, l) => s + (Number.isInteger(Number(l.qty)) ? Number(l.qty) : 0), 0), product.baseUnitName)}
          </p>
          {error && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Guardando…' : 'Registrar'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
