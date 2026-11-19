import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { ProductRow } from '@shared/catalog'
import { call } from '@/lib/api'
import { formatQty } from '@/lib/format'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Busca productos mientras se escribe (nombre, DCI, laboratorio o código de barras). */
export function useProductSearch(q: string, opts: { limit?: number; delay?: number } = {}): { rows: ProductRow[]; loading: boolean } {
  const [rows, setRows] = useState<ProductRow[]>([])
  const [loading, setLoading] = useState(false)
  const limit = opts.limit ?? 20
  const delay = opts.delay ?? 150
  useEffect(() => {
    let cancelled = false
    const text = q.trim()
    if (!text) {
      setRows([])
      return
    }
    setLoading(true)
    const id = window.setTimeout(() => {
      call('products.search', { q: text, limit })
        .then((r) => !cancelled && setRows(r))
        .catch(() => !cancelled && setRows([]))
        .finally(() => !cancelled && setLoading(false))
    }, delay)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [q, limit, delay])
  return { rows, loading }
}

export function productLabel(p: Pick<ProductRow, 'name' | 'concentration' | 'dosageForm'>): string {
  return [p.name, p.concentration, p.dosageForm].filter(Boolean).join(' · ')
}

/** Campo de búsqueda con lista desplegable para elegir un producto. */
export function ProductPicker({
  id,
  value,
  onChange,
  placeholder = 'Buscar por nombre, principio activo o código de barras',
  autoFocus
}: {
  id: string
  value: ProductRow | null
  onChange: (p: ProductRow | null) => void
  placeholder?: string
  autoFocus?: boolean
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const { rows, loading } = useProductSearch(q)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => setActive(0), [rows])
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const choose = (p: ProductRow) => {
    onChange(p)
    setQ('')
    setOpen(false)
  }

  if (value) {
    return (
      <div className="flex h-11 items-center justify-between gap-2 rounded-md border border-input bg-card px-3">
        <span className="truncate font-medium">{productLabel(value)}</span>
        <button type="button" className="rounded p-1 text-muted-foreground hover:bg-muted" onClick={() => onChange(null)} aria-label="Cambiar producto">
          <X className="size-4" />
        </button>
      </div>
    )
  }

  return (
    <div ref={boxRef} className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        id={id}
        role="combobox"
        aria-expanded={open && rows.length > 0}
        aria-controls={`${id}-list`}
        autoComplete="off"
        autoFocus={autoFocus}
        className="pl-9"
        placeholder={placeholder}
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((a) => Math.min(a + 1, rows.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(a - 1, 0))
          } else if (e.key === 'Enter' && rows[active]) {
            e.preventDefault()
            choose(rows[active])
          } else if (e.key === 'Escape') setOpen(false)
        }}
      />
      {open && q.trim() && (
        <ul id={`${id}-list`} role="listbox" className="absolute z-50 mt-1 max-h-80 w-full overflow-y-auto rounded-md border border-border bg-card shadow-lg">
          {rows.length === 0 ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">{loading ? 'Buscando…' : 'Sin resultados'}</li>
          ) : (
            rows.map((p, i) => (
              <li
                key={p.id}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault()
                  choose(p)
                }}
                onMouseEnter={() => setActive(i)}
                className={cn('cursor-pointer px-3 py-2', i === active && 'bg-muted')}
              >
                <div className="font-medium">{productLabel(p)}</div>
                <div className="text-xs text-muted-foreground">
                  {[p.dci, p.laboratory, `Stock ${formatQty(p.sellableBase, p.baseUnitName)}`].filter(Boolean).join(' · ')}
                </div>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
