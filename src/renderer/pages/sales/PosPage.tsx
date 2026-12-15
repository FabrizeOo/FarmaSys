import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Minus, PauseCircle, Plus, Search, Trash2, UserRound, X } from 'lucide-react'
import type { ProductRow } from '@shared/catalog'
import { SALE_DOC_TYPES, type CartPreview, type CashSessionInfo, type HeldSale, type SaleDetail, type SaleDocType } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { centsToInput, formatDate, formatMoney, formatQty, parsePriceInput } from '@/lib/format'
import { sessionGuard, useSession } from '@/stores/session'
import { useCart, type CartLine } from '@/stores/cart'
import { looksLikeCode, resolveProductCode, productLabel, useProductSearch } from '@/components/products/ProductPicker'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input, NativeSelect } from '@/components/ui/input'
import { Tabs, type TabItem } from '@/components/ui/tabs'
import { CustomerDialog } from './CustomerDialog'
import { OpenCash } from './OpenCash'
import { PaymentDialog } from './PaymentDialog'
import { SaleDoneDialog } from './SaleDoneDialog'
import { SalesTodayTab } from './SalesTodayTab'

type Tab = 'vender' | 'ventas'

export default function PosPage() {
  const session = useSession((s) => s.session)
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab | null) ?? 'vender'
  const [cash, setCash] = useState<CashSessionInfo | null | undefined>(undefined)

  useEffect(() => {
    const current = sessionGuard()
    setCash(undefined)
    call('cash.current')
      .then((c) => current() && setCash(c))
      .catch((e) => {
        if (!current()) return
        setCash(null)
        toast.error(errorMessage(e))
      })
  }, [session?.userId])

  const tabs: TabItem<Tab>[] = [
    { id: 'vender', label: 'Vender' },
    { id: 'ventas', label: 'Ventas de hoy' }
  ]
  if (cash === undefined) return null
  return (
    <div className="grid gap-4">
      <Tabs label="Secciones del punto de venta" tabs={tabs} value={tab} onChange={(id) => setParams({ tab: id })} />
      {tab === 'ventas' ? <SalesTodayTab /> : cash ? <Register key={session?.userId} /> : <OpenCash onOpened={setCash} />}
    </div>
  )
}

function Register() {
  const cart = useCart()
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const { rows } = useProductSearch(q, { limit: 12, delay: 80 })
  const [preview, setPreview] = useState<CartPreview | null>(null)
  const [held, setHeld] = useState<HeldSale[]>([])
  const [dialog, setDialog] = useState<'cliente' | 'pago' | null>(null)
  const [done, setDone] = useState<SaleDetail | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  // Vista previa calculada en el proceso main (precios, IGV, stock FEFO): la pantalla no decide importes.
  useEffect(() => {
    let cancelled = false
    const current = sessionGuard()
    const lines = cart.lines.map((l) => ({ productId: l.productId, unitId: l.unitId, qtyUnits: l.qty, lineDiscountCents: l.discountCents }))
    call('sales.preview', { docType: cart.docType, lines, globalDiscountCents: cart.globalDiscountCents })
      .then((p) => !cancelled && current() && setPreview(p))
      .catch((e) => !cancelled && current() && toast.error(errorMessage(e)))
    return () => {
      cancelled = true
    }
  }, [cart.lines, cart.docType, cart.globalDiscountCents])

  useEffect(() => {
    const current = sessionGuard()
    call('sales.held').then((h) => current() && setHeld(h)).catch(() => undefined)
  }, [])
  useEffect(() => setActive(0), [q])

  const addProduct = useCallback(
    async (p: ProductRow) => {
      const current = sessionGuard()
      setQ('')
      try {
        const d = await call('products.get', { id: p.id })
        if (!current()) return
        const units = d.units.filter((u) => u.active && u.priceCents > 0)
        const unit = p.matchedUnitId ? units.find((u) => u.id === p.matchedUnitId) : units.find((u) => u.isDefault) ?? units[0]
        if (!unit) return toast.error(`${p.name} no tiene precio de venta.`)
        const cheaper = d.equivalents.filter((e) => e.sellableBase > 0 && e.basePriceCents < p.basePriceCents).slice(0, 3)
        cart.add({ productId: p.id, name: productLabel(p), units, unitId: unit.id, qty: 1, discountCents: 0, cheaper })
      } catch (e) {
        if (current()) toast.error(errorMessage(e))
      } finally {
        if (current()) searchRef.current?.focus()
      }
    },
    [cart]
  )

  const hold = async () => {
    if (cart.lines.length === 0) return
    const current = sessionGuard()
    try {
      const label = cart.customer?.name ?? `Venta ${new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}`
      const lines = cart.lines.map((l) => ({ productId: l.productId, unitId: l.unitId, qtyUnits: l.qty, lineDiscountCents: l.discountCents }))
      const updated = await call('sales.hold', { label, payload: { docType: cart.docType, customerId: cart.customer?.id || null, customer: cart.customer, lines, globalDiscountCents: cart.globalDiscountCents } })
      if (!current()) return
      setHeld(updated)
      cart.clear()
      toast.success('Venta puesta en espera (F10)')
    } catch (e) {
      if (current()) toast.error(errorMessage(e))
    }
  }

  const resume = async (h: HeldSale) => {
    if (cart.lines.length > 0) return toast.error('Termine o ponga en espera la venta actual antes de retomar otra.')
    const current = sessionGuard()
    try {
      const customer = h.payload.customer ?? null
      if (!customer && h.payload.customerId) {
        toast.error('Esta venta antigua no contiene los datos del cliente. Se conserva en espera para evitar perderlos.')
        return
      }
      if (!current()) return
      const lines: CartLine[] = []
      for (const l of h.payload.lines) {
        const d = await call('products.get', { id: l.productId })
        if (!current()) return
        lines.push({ key: crypto.randomUUID(), productId: d.id, name: productLabel(d), units: d.units.filter((u) => u.active && u.priceCents > 0), unitId: l.unitId, qty: l.qtyUnits, discountCents: l.lineDiscountCents, cheaper: [] })
      }
      cart.load({ docType: h.payload.docType, customer, lines, globalDiscountCents: h.payload.globalDiscountCents })
      const updated = await call('sales.deleteHeld', { id: h.id })
      if (current()) setHeld(updated)
    } catch (e) {
      if (current()) toast.error(errorMessage(e))
    }
  }

  // Atajos: F2 buscar, F4 cliente, F9 cobrar, F10 en espera, Esc cancelar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || done) return
      if (e.key === 'F2') {
        e.preventDefault()
        searchRef.current?.focus()
      } else if (e.key === 'F4') {
        e.preventDefault()
        setDialog('cliente')
      } else if (e.key === 'F9') {
        e.preventDefault()
        if (cart.lines.length) setDialog('pago')
      } else if (e.key === 'F10') {
        e.preventDefault()
        void hold()
      } else if (e.key === 'Escape' && !q && cart.lines.length && window.confirm('¿Cancelar la venta actual? Se quitarán todos los productos.')) {
        cart.clear()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, rows.length - 1))
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0))
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (looksLikeCode(q)) {
        const current = sessionGuard()
        void resolveProductCode(q).then((p) => {
          if (p && current()) void addProduct(p.exactCodeMatch ? p : rows[active] ?? p)
        }).catch((e) => current() && toast.error(errorMessage(e)))
      } else {
        const pick = rows[active]
        if (pick) void addProduct(pick)
      }
    } else if (e.key === 'Escape') setQ('')
  }

  const lineView = (i: number) => preview?.lines[i]
  const stockProblem = preview?.lines.some((l) => l.lots === null) ?? false

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
      <div className="grid content-start gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            ref={searchRef}
            autoFocus
            aria-label="Buscar producto (F2)"
            placeholder="F2 · Escanee el código de barras o escriba nombre, principio activo o laboratorio"
            className="h-12 pl-10 text-lg"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onSearchKey}
          />
          {q && rows.length > 0 && (
            <ul role="listbox" aria-label="Resultados" className="absolute z-20 mt-1 max-h-96 w-full overflow-auto rounded-md border bg-popover shadow-md">
              {rows.map((p, i) => (
                <li
                  key={p.id}
                  role="option"
                  aria-selected={i === active}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 ${i === active ? 'bg-accent' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    void addProduct(p)
                  }}
                >
                  <span>
                    <span className="font-medium">{productLabel(p)}</span>
                    <span className="block text-sm text-muted-foreground">
                      {[p.dci, p.laboratory].filter(Boolean).join(' · ')} · Stock {formatQty(p.sellableBase, p.baseUnitName)}
                      {p.saleCondition !== 'libre' && ' · Requiere receta'}
                    </span>
                  </span>
                  <span className="whitespace-nowrap font-semibold">
                    {formatMoney(p.defaultPriceCents)} <span className="text-sm font-normal text-muted-foreground">/ {p.defaultUnitName}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <Card>
          <CardContent className="grid gap-2 p-3">
            {cart.lines.length === 0 && <p className="p-6 text-center text-muted-foreground">Escanee o busque un producto para empezar la venta.</p>}
            {cart.lines.map((l, i) => {
              const v = lineView(i)
              return (
                <div key={l.key} className="grid gap-2 rounded-md border p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 font-medium">
                      {l.name}
                      {v?.saleCondition === 'receta' && <Badge variant="warning" className="ml-2">Receta</Badge>}
                      {v?.saleCondition === 'controlado' && <Badge variant="destructive" className="ml-2">Controlado</Badge>}
                    </p>
                    <NativeSelect aria-label="Unidad" className="w-auto min-w-[12rem] max-w-full" value={l.unitId} onChange={(e) => cart.update(l.key, { unitId: e.target.value })}>
                      {l.units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} · {formatMoney(u.priceCents)}
                        </option>
                      ))}
                    </NativeSelect>
                    <div className="flex items-center">
                      <Button variant="outline" size="icon" aria-label="Menos" onClick={() => cart.update(l.key, { qty: Math.max(1, l.qty - 1) })}>
                        <Minus className="size-4" />
                      </Button>
                      <Input
                        aria-label="Cantidad"
                        className="w-16 text-center"
                        inputMode="numeric"
                        value={String(l.qty)}
                        onChange={(e) => {
                          const n = Number(e.target.value.replace(/\D/g, ''))
                          cart.update(l.key, { qty: Math.max(1, Math.min(n || 1, 100_000)) })
                        }}
                      />
                      <Button variant="outline" size="icon" aria-label="Más" onClick={() => cart.update(l.key, { qty: l.qty + 1 })}>
                        <Plus className="size-4" />
                      </Button>
                    </div>
                    <Input
                      aria-label="Descuento de la línea (S/)"
                      placeholder="Dscto."
                      className="w-24"
                      inputMode="decimal"
                      defaultValue={l.discountCents ? centsToInput(l.discountCents) : ''}
                      onBlur={(e) => cart.update(l.key, { discountCents: parsePriceInput(e.target.value || '0') ?? 0 })}
                    />
                    <span className="w-24 text-right font-semibold">{formatMoney(v?.totalCents)}</span>
                    <Button variant="ghost" size="icon" aria-label={`Quitar ${l.name}`} onClick={() => cart.remove(l.key)}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {v?.lots === null ? (
                      <span className="text-destructive">Stock vigente insuficiente: hay {v.availableBase} unidades sin vencer.</span>
                    ) : (
                      v?.lots?.map((x) => `Lote ${x.lotCode} (vence ${formatDate(x.expiryDate)}): ${x.qtyBase}`).join(' · ')
                    )}
                  </p>
                  {l.cheaper.length > 0 && (
                    <p className="text-sm">
                      Genérico más barato:{' '}
                      {l.cheaper.map((c) => (
                        <Button
                          key={c.id}
                          variant="link"
                          size="sm"
                          className="h-auto p-0 pr-3"
                          onClick={() => {
                            cart.remove(l.key)
                            void addProduct(c)
                          }}
                        >
                          {productLabel(c)} ({formatMoney(c.defaultPriceCents)} / {c.defaultUnitName})
                        </Button>
                      ))}
                    </p>
                  )}
                </div>
              )
            })}
          </CardContent>
        </Card>
      </div>

      <div className="grid content-start gap-3">
        <Card>
          <CardContent className="grid gap-3 p-4">
            <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Comprobante">
              {(Object.keys(SALE_DOC_TYPES) as SaleDocType[]).map((t) => (
                <Button key={t} role="radio" aria-checked={cart.docType === t} variant={cart.docType === t ? 'default' : 'outline'} onClick={() => cart.setDocType(t)}>
                  {SALE_DOC_TYPES[t]}
                </Button>
              ))}
            </div>
            <Button variant="outline" className="justify-start" onClick={() => setDialog('cliente')}>
              <UserRound className="mr-2 size-4" />
              {cart.customer ? `${cart.customer.name}${cart.customer.docNumber ? ` · ${cart.customer.docNumber}` : ''}` : 'F4 · Cliente (opcional en boleta)'}
              {cart.customer && (
                <X
                  className="ml-auto size-4"
                  aria-label="Quitar cliente"
                  onClick={(e) => {
                    e.stopPropagation()
                    cart.setCustomer(null)
                  }}
                />
              )}
            </Button>
            {preview?.requiresCustomerId && (!cart.customer || cart.customer.docType === 'SIN_DOC') && (
              <p role="alert" className="text-sm text-destructive">Boleta mayor a S/ 700: ingrese el DNI o CE del cliente.</p>
            )}
            {cart.docType === 'factura' && cart.customer?.docType !== 'RUC' && <p role="alert" className="text-sm text-destructive">La factura exige un cliente con RUC.</p>}
            <dl className="grid grid-cols-2 gap-y-1 text-sm">
              <dt>Op. gravadas</dt>
              <dd className="text-right">{formatMoney(preview?.opGravadasCents ?? 0)}</dd>
              {(preview?.opExoneradasCents ?? 0) > 0 && (
                <>
                  <dt>Op. exoneradas</dt>
                  <dd className="text-right">{formatMoney(preview?.opExoneradasCents)}</dd>
                </>
              )}
              {(preview?.opInafectasCents ?? 0) > 0 && (
                <>
                  <dt>Op. inafectas</dt>
                  <dd className="text-right">{formatMoney(preview?.opInafectasCents)}</dd>
                </>
              )}
              <dt>IGV</dt>
              <dd className="text-right">{formatMoney(preview?.igvCents ?? 0)}</dd>
              <dt>Descuento</dt>
              <dd className="text-right">{formatMoney(preview?.discountCents ?? 0)}</dd>
            </dl>
            <label className="flex items-center justify-between gap-2 text-sm">
              Descuento global (S/)
              <Input
                className="w-28 text-right"
                inputMode="decimal"
                key={cart.opId}
                defaultValue={cart.globalDiscountCents ? centsToInput(cart.globalDiscountCents) : ''}
                onBlur={(e) => cart.setGlobalDiscount(parsePriceInput(e.target.value || '0') ?? 0)}
              />
            </label>
            {preview?.needsDiscountApproval && <p className="text-sm text-amber-700 dark:text-amber-400">El descuento supera su límite: se pedirá PIN de supervisor.</p>}
            <p className="flex items-baseline justify-between border-t border-border pt-2 text-2xl font-bold">
              Total <span>{formatMoney(preview?.totalCents ?? 0)}</span>
            </p>
            <Button size="lg" className="h-14 text-lg" disabled={!cart.lines.length || stockProblem} onClick={() => setDialog('pago')}>
              F9 · Cobrar
            </Button>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" disabled={!cart.lines.length} onClick={() => void hold()}>
                <PauseCircle className="mr-2 size-4" />
                F10 · En espera
              </Button>
              <Button variant="outline" disabled={!cart.lines.length} onClick={() => window.confirm('¿Cancelar la venta actual?') && cart.clear()}>
                Esc · Cancelar
              </Button>
            </div>
          </CardContent>
        </Card>
        {held.length > 0 && (
          <Card>
            <CardContent className="grid gap-2 p-4">
              <p className="font-medium">Ventas en espera</p>
              {held.map((h) => (
                <div key={h.id} className="flex items-center justify-between gap-2 text-sm">
                  <Button variant="link" className="h-auto p-0" onClick={() => void resume(h)}>
                    {h.label} ({h.payload.lines.length} prod.)
                  </Button>
                  <Button variant="ghost" size="icon" aria-label={`Descartar ${h.label}`} onClick={() => void call('sales.deleteHeld', { id: h.id }).then(setHeld)}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>

      {dialog === 'cliente' && <CustomerDialog onClose={() => setDialog(null)} onPick={(c) => (cart.setCustomer(c), setDialog(null))} />}
      {dialog === 'pago' && preview && (
        <PaymentDialog
          preview={preview}
          onClose={() => setDialog(null)}
          onDone={(sale) => {
            setDialog(null)
            cart.clear()
            setDone(sale)
          }}
        />
      )}
      {done && (
        <SaleDoneDialog
          sale={done}
          onClose={() => {
            setDone(null)
            searchRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
