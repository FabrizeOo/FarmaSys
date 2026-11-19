import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ReorderSuggestion } from '@shared/purchases'
import { call, errorMessage } from '@/lib/api'
import { formatQty } from '@/lib/format'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DataTable, type Column } from '@/components/ui/data-table'

export function ReorderTab() {
  const [rows, setRows] = useState<ReorderSuggestion[]>([])
  useEffect(() => {
    call('purchases.reorder').then(setRows).catch((e) => toast.error(errorMessage(e)))
  }, [])

  const columns: Column<ReorderSuggestion>[] = [
    { id: 'name', header: 'Producto', width: '2fr', cell: (r) => <span className="font-medium">{r.productName}</span> },
    { id: 'stock', header: 'Stock vendible', width: '9rem', align: 'right', cell: (r) => formatQty(r.stockBase, r.baseUnitName) },
    { id: 'min', header: 'Mínimo', width: '8rem', align: 'right', cell: (r) => formatQty(r.minStockBase, r.baseUnitName) },
    { id: 'sold', header: 'Vendido 30 días', width: '9rem', align: 'right', cell: (r) => formatQty(r.soldLast30Base, r.baseUnitName) },
    { id: 'suggested', header: 'Pedir', width: '9rem', align: 'right', cell: (r) => <strong>{formatQty(r.suggestedBase, r.baseUnitName)}</strong> },
    { id: 'supplier', header: 'Último proveedor', width: '1.5fr', cell: (r) => r.lastSupplierName ?? '—' }
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pedido sugerido</CardTitle>
        <CardDescription>Productos bajo el stock mínimo o que no alcanzan para un mes de ventas. Cantidad sugerida = lo necesario para cubrir el mayor entre el mínimo y lo vendido en 30 días.</CardDescription>
      </CardHeader>
      <CardContent>
        <DataTable label="Pedido sugerido" rows={rows} columns={columns} rowKey={(r) => r.productId} height="calc(100vh - 22rem)" empty="No hay productos por pedir." />
      </CardContent>
    </Card>
  )
}
