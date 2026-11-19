import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import type { ProductDetail } from '@shared/catalog'
import { isValidIsoDate } from '@shared/dates'
import {
  ADJUSTMENT_TYPES,
  MOVEMENT_TYPES,
  adjustmentApprovalAction,
  adjustmentApprovalPayload,
  type AdjustmentType
} from '@shared/inventory'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatQty } from '@/lib/format'
import { requestApproval } from '@/components/auth/ApprovalDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { productLabel } from './ProductPicker'

const NEW_LOT = '__nuevo__'

const HELP: Record<AdjustmentType, string> = {
  ajuste_positivo: 'Ingresa mercadería que no estaba registrada (no use esto para compras).',
  ajuste_negativo: 'Retira unidades que faltan o se registraron de más.',
  merma: 'Producto dañado, roto o deteriorado.',
  baja_vencimiento: 'Retira un lote vencido del inventario.'
}

/** Ajuste, merma o baja de un lote: motivo obligatorio y PIN de supervisor. */
export function AdjustDialog({
  open,
  productId,
  initialType = 'ajuste_negativo',
  initialLotId,
  onClose,
  onDone
}: {
  open: boolean
  productId: string | null
  initialType?: AdjustmentType
  initialLotId?: string | null
  onClose: () => void
  onDone: () => void
}) {
  const [product, setProduct] = useState<ProductDetail | null>(null)
  const [type, setType] = useState<AdjustmentType>(initialType)
  const [lotId, setLotId] = useState('')
  const [newCode, setNewCode] = useState('')
  const [newExpiry, setNewExpiry] = useState('')
  const [unitId, setUnitId] = useState('')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || !productId) return
    setType(initialType)
    setLotId(initialLotId ?? '')
    setNewCode('')
    setNewExpiry('')
    setQty('')
    setReason('')
    setError(null)
    call('products.get', { id: productId })
      .then((p) => {
        setProduct(p)
        setUnitId(p.units.find((u) => u.factor === 1)?.id ?? '')
      })
      .catch((e) => setError(errorMessage(e)))
  }, [open, productId, initialType, initialLotId])

  const lots = useMemo(() => {
    const all = product?.lots ?? []
    if (type === 'baja_vencimiento') return all.filter((l) => l.expired && l.qtyBase > 0)
    if (type === 'ajuste_positivo') return all
    return all.filter((l) => l.qtyBase > 0)
  }, [product, type])
  useEffect(() => {
    if (lotId && lotId !== NEW_LOT && !lots.some((l) => l.lotId === lotId)) setLotId('')
  }, [lots, lotId])

  const unit = product?.units.find((u) => u.id === unitId)
  const qtyNum = Number(qty)
  const qtyBase = unit && Number.isInteger(qtyNum) && qtyNum > 0 ? qtyNum * unit.factor : 0
  const lot = lots.find((l) => l.lotId === lotId)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!product) return
    setError(null)
    if (!lotId) return setError('Elija el lote.')
    if (lotId === NEW_LOT && (!newCode.trim() || !isValidIsoDate(newExpiry))) return setError('Indique el código y el vencimiento del lote nuevo.')
    if (!qtyBase) return setError('Indique una cantidad entera mayor a 0.')
    if (lot && type !== 'ajuste_positivo' && qtyBase > lot.qtyBase) {
      return setError(`El lote solo tiene ${formatQty(lot.qtyBase, product.baseUnitName)}.`)
    }
    if (reason.trim().length < 5) return setError('Explique el motivo (mínimo 5 caracteres).')
    const input = {
      type,
      productId: product.id,
      lotId: lotId === NEW_LOT ? null : lotId,
      newLot: lotId === NEW_LOT ? { lotCode: newCode.trim(), expiryDate: newExpiry } : null,
      qtyBase,
      reason: reason.trim()
    }
    const detail = `${productLabel(product)}: ${type === 'ajuste_positivo' ? '+' : '−'}${formatQty(qtyBase, product.baseUnitName)}`
    const approval = await requestApproval(adjustmentApprovalAction(type), adjustmentApprovalPayload(input), detail)
    if (!approval) return
    setBusy(true)
    try {
      await call('inventory.adjust', { ...input, approvalId: approval.approvalId })
      toast.success(`${MOVEMENT_TYPES[type]} registrado`)
      onDone()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogTitle>Ajustar stock</DialogTitle>
        <DialogDescription>{product ? productLabel(product) : 'Cargando…'}</DialogDescription>
        <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
          <Field label="Tipo de movimiento" htmlFor="adj-type" help={HELP[type]}>
            <NativeSelect id="adj-type" value={type} onChange={(e) => setType(e.target.value as AdjustmentType)}>
              {ADJUSTMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {MOVEMENT_TYPES[t]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Lote" htmlFor="adj-lot">
            <NativeSelect id="adj-lot" value={lotId} onChange={(e) => setLotId(e.target.value)}>
              <option value="">Elija un lote…</option>
              {lots.map((l) => (
                <option key={l.lotId} value={l.lotId}>
                  {l.lotCode} — vence {formatDate(l.expiryDate)}
                  {l.expired ? ' (VENCIDO)' : ''} — {formatQty(l.qtyBase, product?.baseUnitName ?? 'unidad')}
                </option>
              ))}
              {type === 'ajuste_positivo' && <option value={NEW_LOT}>+ Lote nuevo (no registrado)</option>}
            </NativeSelect>
          </Field>
          {type === 'baja_vencimiento' && lots.length === 0 && product && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm">Este producto no tiene lotes vencidos con stock.</p>
          )}
          {lotId === NEW_LOT && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Código de lote" htmlFor="adj-newcode">
                <Input id="adj-newcode" value={newCode} onChange={(e) => setNewCode(e.target.value)} maxLength={30} />
              </Field>
              <Field label="Vencimiento" htmlFor="adj-newexp">
                <Input id="adj-newexp" type="date" value={newExpiry} onChange={(e) => setNewExpiry(e.target.value)} />
              </Field>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Cantidad" htmlFor="adj-qty" help={unit && unit.factor > 1 && qtyBase ? `= ${formatQty(qtyBase, product?.baseUnitName ?? '')}` : undefined}>
              <Input id="adj-qty" type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
            </Field>
            <Field label="Unidad" htmlFor="adj-unit">
              <NativeSelect id="adj-unit" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
                {product?.units
                  .filter((u) => u.active)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} {u.factor > 1 ? `(x${u.factor})` : ''}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
          </div>
          <Field label="Motivo *" htmlFor="adj-reason">
            <Input id="adj-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Ej.: frasco roto al reponer el estante" />
          </Field>
          {error && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={busy || !product}>
              {busy ? 'Registrando…' : 'Continuar (pedir PIN)'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
