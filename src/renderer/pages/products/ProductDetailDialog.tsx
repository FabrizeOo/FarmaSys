import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { History, PackagePlus, Pencil, Power, SlidersHorizontal } from 'lucide-react'
import { SALE_CONDITIONS, type ProductDetail } from '@shared/catalog'
import { formatLimaDateTime } from '@shared/dates'
import { TAX_AFFECTATIONS } from '@shared/tax'
import { call, errorMessage } from '@/lib/api'
import { formatDate, formatMicro, formatMoney, formatQty } from '@/lib/format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tabs } from '@/components/ui/tabs'
import { AdjustDialog } from '@/components/products/AdjustDialog'
import { productLabel } from '@/components/products/ProductPicker'
import { useCan } from '@/stores/session'
import { InitialStockDialog } from './InitialStockDialog'
import { ProductFormDialog } from './ProductFormDialog'

type Tab = 'lotes' | 'genericos' | 'precios' | 'datos'

export function ExpiryBadge({ days, expired }: { days: number; expired: boolean }) {
  if (expired) return <Badge variant="destructive">Vencido</Badge>
  if (days <= 30) return <Badge variant="destructive">Vence en {days} d</Badge>
  if (days <= 90) return <Badge variant="warning">Vence en {days} d</Badge>
  return null
}

export function ProductDetailDialog({ productId, onClose, onChanged }: { productId: string | null; onClose: () => void; onChanged: () => void }) {
  const navigate = useNavigate()
  const canEdit = useCan('productos.editar')
  const canAdjust = useCan('inventario.ajustar')
  const canKardex = useCan('inventario.ver')
  const [p, setP] = useState<ProductDetail | null>(null)
  const [tab, setTab] = useState<Tab>('lotes')
  const [editing, setEditing] = useState(false)
  const [adjusting, setAdjusting] = useState(false)
  const [initial, setInitial] = useState(false)

  const load = (id: string) =>
    call('products.get', { id })
      .then(setP)
      .catch((e) => toast.error(errorMessage(e)))

  useEffect(() => {
    setP(null)
    setTab('lotes')
    if (productId) void load(productId)
  }, [productId])

  const refresh = (next?: ProductDetail) => {
    if (next) setP(next)
    else if (productId) void load(productId)
    onChanged()
  }

  const toggleActive = async () => {
    if (!p) return
    if (p.active && !window.confirm(`¿Desactivar "${p.name}"? Ya no aparecerá en el punto de venta.`)) return
    try {
      refresh(await call('products.setActive', { id: p.id, active: !p.active }))
      toast.success(p.active ? 'Producto desactivado' : 'Producto activado')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <>
      <Dialog open={!!productId && !editing && !adjusting && !initial} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-4xl">
          {!p ? (
            <>
              <DialogTitle>Producto</DialogTitle>
              <DialogDescription>Cargando…</DialogDescription>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
                <div>
                  <DialogTitle>{productLabel(p)}</DialogTitle>
                  <DialogDescription>
                    {[p.dci, p.laboratory, `Código ${p.internalCode}`].filter(Boolean).join(' · ')}
                  </DialogDescription>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {!p.active && <Badge variant="muted">Inactivo</Badge>}
                  {p.saleCondition !== 'libre' && (
                    <Badge variant={p.saleCondition === 'controlado' ? 'destructive' : 'warning'}>{SALE_CONDITIONS[p.saleCondition]}</Badge>
                  )}
                  {p.isGeneric && <Badge>Genérico</Badge>}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-4">
                <Stat label="Stock vendible" value={formatQty(p.sellableBase, p.baseUnitName)} warn={p.sellableBase < p.minStockBase} />
                <Stat label="Vencido (bloqueado)" value={formatQty(p.expiredBase, p.baseUnitName)} warn={p.expiredBase > 0} />
                <Stat label={`Precio (${p.defaultUnitName})`} value={formatMoney(p.defaultPriceCents)} />
                {p.avgCostMicro !== undefined ? (
                  <Stat label={`Costo promedio (${p.baseUnitName})`} value={formatMicro(p.avgCostMicro)} />
                ) : (
                  <Stat label="Stock mínimo" value={formatQty(p.minStockBase, p.baseUnitName)} />
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {canEdit && (
                  <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                    <Pencil className="!size-4" /> Editar
                  </Button>
                )}
                {canAdjust && !p.hasMovements && (
                  <Button size="sm" variant="outline" onClick={() => setInitial(true)}>
                    <PackagePlus className="!size-4" /> Inventario inicial
                  </Button>
                )}
                {canAdjust && (
                  <Button size="sm" variant="outline" onClick={() => setAdjusting(true)}>
                    <SlidersHorizontal className="!size-4" /> Ajustar stock
                  </Button>
                )}
                {canKardex && (
                  <Button size="sm" variant="outline" onClick={() => navigate(`/inventario?tab=kardex&producto=${p.id}`)}>
                    <History className="!size-4" /> Ver kardex
                  </Button>
                )}
                {canEdit && (
                  <Button size="sm" variant="ghost" onClick={() => void toggleActive()}>
                    <Power className="!size-4" /> {p.active ? 'Desactivar' : 'Activar'}
                  </Button>
                )}
              </div>

              <Tabs<Tab>
                label="Detalle del producto"
                value={tab}
                onChange={setTab}
                tabs={[
                  { id: 'lotes', label: `Lotes (${p.lots.length})` },
                  { id: 'genericos', label: `Equivalentes (${p.equivalents.length})` },
                  { id: 'precios', label: 'Precios' },
                  { id: 'datos', label: 'Datos' }
                ]}
              />

              {tab === 'lotes' &&
                (p.lots.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Sin stock. {p.hasMovements ? '' : 'Registre el inventario inicial o una compra.'}</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="text-left text-muted-foreground">
                      <tr>
                        <th className="py-1.5 font-medium">Lote</th>
                        <th className="font-medium">Vencimiento</th>
                        <th className="text-right font-medium">Cantidad</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {p.lots.map((l) => (
                        <tr key={l.lotId} className="border-t border-border">
                          <td className="py-2 font-mono">{l.lotCode}</td>
                          <td>{formatDate(l.expiryDate)}</td>
                          <td className="text-right">{formatQty(l.qtyBase, p.baseUnitName)}</td>
                          <td className="pl-3 text-right">
                            <ExpiryBadge days={l.daysToExpiry} expired={l.expired} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {tab === 'genericos' &&
                (p.equivalents.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {p.dci ? 'No hay otros productos con el mismo principio activo, concentración y forma.' : 'Registre el principio activo (DCI) para ver equivalentes.'}
                  </p>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="text-left text-muted-foreground">
                      <tr>
                        <th className="py-1.5 font-medium">Producto</th>
                        <th className="font-medium">Laboratorio</th>
                        <th className="text-right font-medium">Precio por {p.baseUnitName}</th>
                        <th className="text-right font-medium">Stock</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.equivalents.map((g) => (
                        <tr key={g.id} className="border-t border-border">
                          <td className="py-2">{g.name}</td>
                          <td>{g.laboratory ?? '—'}</td>
                          <td className={`text-right ${g.basePriceCents < p.basePriceCents ? 'font-semibold text-success' : ''}`}>{formatMoney(g.basePriceCents)}</td>
                          <td className="text-right">{formatQty(g.sellableBase, g.baseUnitName)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {tab === 'precios' && (
                <div className="grid gap-4">
                  <div className="flex flex-wrap gap-2">
                    {p.units
                      .filter((u) => u.active)
                      .map((u) => (
                        <div key={u.id} className="rounded-md border border-border px-3 py-2 text-sm">
                          <div className="text-muted-foreground">
                            {u.name} {u.factor > 1 && `(x${u.factor})`} {u.isDefault && '· por defecto'}
                          </div>
                          <div className="text-lg font-semibold">{formatMoney(u.priceCents)}</div>
                        </div>
                      ))}
                  </div>
                  <table className="w-full text-sm">
                    <thead className="text-left text-muted-foreground">
                      <tr>
                        <th className="py-1.5 font-medium">Fecha</th>
                        <th className="font-medium">Unidad</th>
                        <th className="text-right font-medium">Antes</th>
                        <th className="text-right font-medium">Ahora</th>
                        <th className="pl-3 font-medium">Usuario / motivo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.priceHistory.map((h, i) => (
                        <tr key={i} className="border-t border-border">
                          <td className="py-2">{formatLimaDateTime(h.changedAt)}</td>
                          <td>{h.unitName}</td>
                          <td className="text-right">{formatMoney(h.oldPriceCents)}</td>
                          <td className="text-right font-medium">{formatMoney(h.newPriceCents)}</td>
                          <td className="pl-3 text-muted-foreground">{[h.changedBy, h.reason].filter(Boolean).join(' · ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === 'datos' && (
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                  <Item k="Presentación" v={p.presentation} />
                  <Item k="Categoría" v={p.category} />
                  <Item k="Registro sanitario" v={p.sanitaryRegistration} />
                  <Item k="Código DIGEMID" v={p.digemidCode} />
                  <Item k="Afectación IGV" v={TAX_AFFECTATIONS[p.taxAffectation].label} />
                  <Item k="Ubicación" v={p.shelfLocation} />
                  <Item k="Stock mínimo" v={formatQty(p.minStockBase, p.baseUnitName)} />
                  <Item k="Códigos de barras" v={p.barcodes.map((b) => b.barcode + (b.unitName ? ` (${b.unitName})` : '')).join(', ') || null} />
                  <Item k="Notas" v={p.notes} />
                </dl>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {p && (
        <>
          <ProductFormDialog
            open={editing}
            product={p}
            onClose={() => setEditing(false)}
            onSaved={(np) => {
              setEditing(false)
              refresh(np)
            }}
          />
          <InitialStockDialog
            open={initial}
            product={p}
            onClose={() => setInitial(false)}
            onSaved={(np) => {
              setInitial(false)
              refresh(np)
            }}
          />
          <AdjustDialog
            open={adjusting}
            productId={p.id}
            onClose={() => setAdjusting(false)}
            onDone={() => {
              setAdjusting(false)
              refresh()
            }}
          />
        </>
      )}
    </>
  )
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold ${warn ? 'text-destructive' : ''}`}>{value}</div>
    </div>
  )
}

function Item({ k, v }: { k: string; v: string | null }) {
  return (
    <div className="flex justify-between gap-3 border-b border-border/60 py-1.5">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="text-right">{v || '—'}</dd>
    </div>
  )
}
