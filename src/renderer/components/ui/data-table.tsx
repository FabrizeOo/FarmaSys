import { useMemo, useRef, type ReactNode } from 'react'
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { cn } from '@/lib/utils'

export interface Column<T> {
  id: string
  header: string
  cell: (row: T) => ReactNode
  /** Ancho CSS de la columna (p. ej. '8rem' o '2fr'). */
  width?: string
  align?: 'left' | 'right' | 'center'
}

const features = tableFeatures({})

/**
 * Tabla virtualizada: solo dibuja las filas visibles (fluida con miles de productos en PCs antiguas).
 * TanStack Table arma el modelo de filas; TanStack Virtual decide qué filas se dibujan.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function DataTable<T extends Record<string, any>>({
  rows,
  columns,
  rowKey,
  onRowClick,
  rowHeight = 52,
  height = 'calc(100vh - 16rem)',
  empty,
  label,
  rowClassName,
  minWidth = '48rem'
}: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  rowHeight?: number
  height?: string
  empty?: ReactNode
  label: string
  rowClassName?: (row: T) => string | undefined
  /** Ancho mínimo de la tabla: en ventanas angostas aparece desplazamiento horizontal (encabezado incluido). */
  minWidth?: string
}) {
  const helper = useMemo(() => createColumnHelper<typeof features, T>(), [])
  const defs = useMemo(
    () => helper.columns(columns.map((c) => helper.display({ id: c.id, header: c.header, cell: ({ row }) => c.cell(row.original) }))),
    [helper, columns]
  )
  const table = useTable({ features, columns: defs, data: rows, getRowId: (r: T) => rowKey(r) })
  const modelRows = table.getRowModel().rows
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: modelRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8
  })
  const template = columns.map((c) => c.width ?? '1fr').join(' ')
  const alignClass = (a: Column<T>['align']) => (a === 'right' ? 'justify-end text-right' : a === 'center' ? 'justify-center text-center' : '')

  return (
    <div
      ref={scrollRef}
      role="table"
      aria-label={label}
      aria-rowcount={modelRows.length}
      className="overflow-auto rounded-lg border border-border bg-card"
      style={{ height, maxHeight: height }}
    >
      <div style={{ minWidth }}>
        <div
          role="row"
          className="sticky top-0 z-10 grid gap-3 border-b border-border bg-muted px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          style={{ gridTemplateColumns: template }}
        >
          {columns.map((c) => (
            <div role="columnheader" key={c.id} className={cn('flex items-center', alignClass(c.align))}>
              {c.header}
            </div>
          ))}
        </div>
        {modelRows.length === 0 ? (
          <div className="flex items-center justify-center p-12 text-center text-muted-foreground">{empty ?? 'Sin resultados'}</div>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = modelRows[item.index]!
              return (
                <div
                  role="row"
                  key={row.id}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(row.original) : undefined}
                  className={cn(
                    'absolute left-0 grid w-full items-center gap-3 border-b border-border/60 px-4 text-sm',
                    onRowClick && 'cursor-pointer hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-none',
                    rowClassName?.(row.original)
                  )}
                  style={{ gridTemplateColumns: template, height: item.size, transform: `translateY(${item.start}px)` }}
                >
                  {row.getAllCells().map((cell, i) => (
                    <div role="cell" key={cell.id} className={cn('flex min-w-0 items-center', alignClass(columns[i]?.align))}>
                      <table.FlexRender cell={cell} />
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
