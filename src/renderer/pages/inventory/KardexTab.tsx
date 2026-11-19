import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Download } from 'lucide-react'
import { formatLimaDateTime } from '@shared/dates'
import type { ProductRow } from '@shared/catalog'
import type { KardexPage, KardexRow } from '@shared/inventory'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatInt, formatMicro, formatMoney } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { ProductPicker } from '@/components/products/ProductPicker'

export function KardexTab({ productId, onProduct }: { productId: string | null; onProduct: (id: string | null) => void }) {
  const [product, setProduct] = useState<ProductRow | null>(null)
  const [lots, setLots] = useState<{ lotId: string; lotCode: string; expiryDate: string }[]>([])
  const [lotId, setLotId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState<KardexPage | null>(null)

  // Producto indicado en la dirección (desde Productos o Alertas).
  useEffect(() => {
    if (!productId) {
      setProduct(null)
      setPage(null)
      return
    }
    call('products.get', { id: productId })
      .then((p) => {
        setProduct(p)
        setLots(p.lots)
        setLotId('')
      })
      .catch((e) => toast.error(errorMessage(e)))
  }, [productId])

  const query = useMemo(
    () => (productId ? { productId, lotId: lotId || null, from: from || null, to: to || null } : null),
    [productId, lotId, from, to]
  )

  useEffect(() => {
    if (!query) return
    call('inventory.kardex', query)
      .then(setPage)
      .catch((e) => toast.error(errorMessage(e)))
  }, [query])

  const exportXlsx = async () => {
    if (!query) return
    try {
      const r = await call('inventory.exportKardex', query)
      if (r.saved) toast.success('Kardex exportado')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const columns = useMemo<Column<KardexRow>[]>(() => {
    const cols: Column<KardexRow>[] = [
      { id: 'at', header: 'Fecha', width: '8.5rem', cell: (r) => formatLimaDateTime(r.occurredAt) },
      {
        id: 'type',
        header: 'Movimiento',
        width: 'minmax(10rem, 1.5fr)',
        cell: (r) => (
          <div className="min-w-0">
            <div className="truncate font-medium">{r.typeLabel}</div>
            <div className="truncate text-xs text-muted-foreground">{[r.reason, r.userName].filter(Boolean).join(' · ')}</div>
          </div>
        )
      },
      {
        id: 'lot',
        header: 'Lote',
        width: '7.5rem',
        cell: (r) => (
          <div className="min-w-0 text-xs">
            <div className="truncate font-mono">{r.lotCode}</div>
            <div className="text-muted-foreground">vence {formatDate(r.expiryDate)}</div>
          </div>
        )
      },
      { id: 'in', header: 'Entrada', width: '5rem', align: 'right', cell: (r) => (r.qtyIn ? <span className="text-success">{formatInt(r.qtyIn)}</span> : '') },
      { id: 'out', header: 'Salida', width: '5rem', align: 'right', cell: (r) => (r.qtyOut ? <span className="text-destructive">{formatInt(r.qtyOut)}</span> : '') },
      { id: 'bal', header: 'Saldo', width: '5.5rem', align: 'right', cell: (r) => <span className="font-semibold">{formatInt(r.balance)}</span> }
    ]
    if (page?.withCosts) {
      cols.push(
        { id: 'cost', header: 'Costo unit.', width: '6.5rem', align: 'right', cell: (r) => formatMicro(r.unitCostMicro) },
        { id: 'avg', header: 'Costo prom.', width: '6.5rem', align: 'right', cell: (r) => formatMicro(r.avgCostMicro) },
        { id: 'val', header: 'Valorizado', width: '7.5rem', align: 'right', cell: (r) => (r.valueCents === null ? '—' : formatMoney(r.valueCents)) }
      )
    }
    return cols
  }, [page?.withCosts])

  return (
    <div className="grid gap-4">
      <div className="grid items-end gap-3 md:grid-cols-[minmax(18rem,2fr)_1fr_10rem_10rem_auto]">
        <Field label="Producto" htmlFor="kx-product">
          <ProductPicker
            id="kx-product"
            value={product}
            onChange={(p) => {
              setProduct(p)
              setLots([])
              setLotId('')
              onProduct(p?.id ?? null)
            }}
            autoFocus={!productId}
          />
        </Field>
        <Field label="Lote" htmlFor="kx-lot">
          <NativeSelect id="kx-lot" value={lotId} onChange={(e) => setLotId(e.target.value)} disabled={!product}>
            <option value="">Todos los lotes</option>
            {(page?.lots ?? lots).map((l) => (
              <option key={l.lotId} value={l.lotId}>
                {l.lotCode} ({formatDate(l.expiryDate)})
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Desde" htmlFor="kx-from">
          <Input id="kx-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta" htmlFor="kx-to">
          <Input id="kx-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Button variant="outline" onClick={() => void exportXlsx()} disabled={!page}>
          <Download /> Excel
        </Button>
      </div>

      {page ? (
        <>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span>
              Unidad: <strong>{page.baseUnitName}</strong>
            </span>
            {(page.from || page.lotId) && (
              <span>
                Saldo inicial: <strong>{formatInt(page.openingBalance)}</strong>
                {page.withCosts && page.openingValueCents != null && ` · ${formatMoney(page.openingValueCents)}`}
              </span>
            )}
            <span>
              Saldo final: <strong>{formatInt(page.rows.at(-1)?.balance ?? page.openingBalance)}</strong>
            </span>
            <span className="text-muted-foreground">{page.rows.length} movimientos</span>
          </div>
          <DataTable minWidth={page.withCosts ? '71rem' : '48rem'} label="Kardex" rows={page.rows} columns={columns} rowKey={(r) => r.id} empty="Sin movimientos en el rango elegido." height="calc(100vh - 22rem)" />
        </>
      ) : (
        <p className="text-muted-foreground">Elija un producto para ver su kardex.</p>
      )}
    </div>
  )
}
