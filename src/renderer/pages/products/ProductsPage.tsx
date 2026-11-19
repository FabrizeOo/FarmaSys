import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { FileSpreadsheet, Plus, Search } from 'lucide-react'
import { PRODUCT_FILTERS, type CatalogOptions, type ProductFilter, type ProductRow } from '@shared/catalog'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatMicro, formatMoney, formatQty } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Input, NativeSelect } from '@/components/ui/input'
import { useCan } from '@/stores/session'
import { ImportDialog } from './ImportDialog'
import { ProductDetailDialog } from './ProductDetailDialog'
import { ProductFormDialog } from './ProductFormDialog'

export default function ProductsPage() {
  const canEdit = useCan('productos.editar')
  const canImport = useCan('productos.importar')
  const withCosts = useCan('costos.ver')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<ProductFilter>('todos')
  const [categoryId, setCategoryId] = useState('')
  const [rows, setRows] = useState<ProductRow[] | null>(null)
  const [options, setOptions] = useState<CatalogOptions | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  const load = useCallback(() => {
    const n = ++seq.current
    call('products.search', { q, filter, categoryId: categoryId || null, limit: 500 })
      .then((r) => n === seq.current && setRows(r))
      .catch((e) => toast.error(errorMessage(e)))
  }, [q, filter, categoryId])

  useEffect(() => {
    const id = window.setTimeout(load, q ? 150 : 0)
    return () => window.clearTimeout(id)
  }, [load, q])

  useEffect(() => {
    call('catalog.options').then(setOptions).catch(() => undefined)
  }, [])

  // F2: buscar (igual que en el punto de venta).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const columns = useMemo<Column<ProductRow>[]>(() => {
    const cols: Column<ProductRow>[] = [
      {
        id: 'name',
        header: 'Producto',
        width: 'minmax(14rem, 3fr)',
        cell: (p) => (
          <div className="min-w-0">
            <div className="truncate font-medium">
              {p.name} {p.concentration && <span className="text-muted-foreground">{p.concentration}</span>}
            </div>
            <div className="truncate text-xs text-muted-foreground">{[p.dci, p.dosageForm, p.internalCode].filter(Boolean).join(' · ')}</div>
          </div>
        )
      },
      { id: 'lab', header: 'Laboratorio', width: 'minmax(7rem, 1.2fr)', cell: (p) => <span className="truncate">{p.laboratory ?? '—'}</span> },
      {
        id: 'stock',
        header: 'Stock',
        width: '9rem',
        align: 'right',
        cell: (p) => (
          <div className="text-right">
            <div className={p.sellableBase < p.minStockBase ? 'font-semibold text-destructive' : ''}>{formatQty(p.sellableBase, p.baseUnitName)}</div>
            {p.expiredBase > 0 && <div className="text-xs text-destructive">{formatQty(p.expiredBase, p.baseUnitName)} vencido</div>}
          </div>
        )
      },
      { id: 'expiry', header: 'Próx. venc.', width: '6.5rem', align: 'center', cell: (p) => formatDate(p.nearestExpiry) },
      {
        id: 'price',
        header: 'Precio',
        width: '6.5rem',
        align: 'right',
        cell: (p) => (
          <div className="text-right">
            <div className="font-medium">{formatMoney(p.defaultPriceCents)}</div>
            <div className="text-xs text-muted-foreground">{p.defaultUnitName}</div>
          </div>
        )
      }
    ]
    if (withCosts) cols.push({ id: 'cost', header: 'Costo prom.', width: '7rem', align: 'right', cell: (p) => formatMicro(p.avgCostMicro) })
    cols.push({
      id: 'status',
      header: '',
      width: '6rem',
      align: 'right',
      cell: (p) =>
        !p.active ? (
          <Badge variant="muted">Inactivo</Badge>
        ) : p.saleCondition === 'controlado' ? (
          <Badge variant="destructive">Controlado</Badge>
        ) : p.saleCondition === 'receta' ? (
          <Badge variant="warning">Receta</Badge>
        ) : null
    })
    return cols
  }, [withCosts])

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            autoFocus
            className="pl-9"
            placeholder="Buscar por nombre, principio activo, laboratorio o código de barras (F2)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Buscar productos"
          />
        </div>
        <NativeSelect className="w-auto" value={filter} onChange={(e) => setFilter(e.target.value as ProductFilter)} aria-label="Filtro">
          {Object.entries(PRODUCT_FILTERS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect className="w-auto" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Categoría">
          <option value="">Todas las categorías</option>
          {options?.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
        {canImport && (
          <Button variant="outline" onClick={() => setImporting(true)}>
            <FileSpreadsheet /> Importar Excel
          </Button>
        )}
        {canEdit && (
          <Button onClick={() => setCreating(true)}>
            <Plus /> Nuevo producto
          </Button>
        )}
      </div>

      <DataTable
        label="Productos"
        minWidth={withCosts ? '63rem' : '55rem'}
        rows={rows ?? []}
        columns={columns}
        rowKey={(p) => p.id}
        onRowClick={(p) => setSelected(p.id)}
        rowClassName={(p) => (p.active ? undefined : 'opacity-60')}
        empty={rows === null ? 'Cargando…' : q ? 'Ningún producto coincide con la búsqueda.' : 'Todavía no hay productos. Créelos uno por uno o impórtelos desde Excel.'}
      />
      {rows && rows.length >= 500 && <p className="text-sm text-muted-foreground">Se muestran los primeros 500. Escriba para buscar.</p>}

      <ProductDetailDialog productId={selected} onClose={() => setSelected(null)} onChanged={load} />
      <ProductFormDialog
        open={creating}
        product={null}
        onClose={() => setCreating(false)}
        onSaved={(p) => {
          setCreating(false)
          load()
          setSelected(p.id)
        }}
      />
      <ImportDialog open={importing} onClose={() => setImporting(false)} onImported={load} />
    </div>
  )
}
