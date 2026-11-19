import { useState } from 'react'
import type { ProductRow } from '@shared/catalog'
import { ADJUSTMENT_TYPES, MOVEMENT_TYPES, type AdjustmentType } from '@shared/inventory'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field } from '@/components/ui/input'
import { AdjustDialog } from '@/components/products/AdjustDialog'
import { ProductPicker } from '@/components/products/ProductPicker'
import { formatQty } from '@/lib/format'

/** Registrar ajustes, mermas y bajas: siempre con motivo y autorización con PIN. */
export function AdjustTab() {
  const [product, setProduct] = useState<ProductRow | null>(null)
  const [type, setType] = useState<AdjustmentType | null>(null)
  const [done, setDone] = useState(0)

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>Ajustes, mermas y bajas</CardTitle>
        <CardDescription>
          Cada movimiento queda en el kardex con su motivo, el usuario y el supervisor que lo autorizó. Las compras se registran en el módulo Compras.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Field label="Producto" htmlFor="adj-product">
          <ProductPicker key={done} id="adj-product" value={product} onChange={setProduct} autoFocus />
        </Field>
        {product && (
          <p className="text-sm text-muted-foreground">
            Stock vendible: {formatQty(product.sellableBase, product.baseUnitName)}
            {product.expiredBase > 0 && ` · vencido: ${formatQty(product.expiredBase, product.baseUnitName)}`}
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {ADJUSTMENT_TYPES.map((t) => (
            <Button key={t} variant={t === 'ajuste_positivo' ? 'outline' : 'secondary'} size="lg" disabled={!product} onClick={() => setType(t)}>
              {MOVEMENT_TYPES[t]}
            </Button>
          ))}
        </div>
      </CardContent>
      <AdjustDialog
        open={!!type}
        productId={product?.id ?? null}
        initialType={type ?? 'ajuste_negativo'}
        onClose={() => setType(null)}
        onDone={() => {
          setType(null)
          setProduct(null)
          setDone((n) => n + 1)
        }}
      />
    </Card>
  )
}
