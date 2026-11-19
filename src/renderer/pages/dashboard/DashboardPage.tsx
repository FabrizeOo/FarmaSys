import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarClock, CloudOff, FileWarning, Minus, PackageX, RefreshCw, ShieldCheck, TrendingDown } from 'lucide-react'
import { addDays, limaDate } from '@shared/dates'
import type { DashboardBranch, DashboardData, DayCard, NamedAmount, TopProduct } from '@shared/dashboard'
import { NO_MOVEMENT_DAYS } from '@shared/dashboard'
import type { SyncStatus } from '@shared/ipc/contract'
import { SALE_PAYMENT_METHODS } from '@shared/sales'
import { call, errorMessage, subscribe } from '@/lib/api'
import { formatDate, formatInt, formatMoney, formatQty } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input, NativeSelect } from '@/components/ui/input'

type Preset = 'hoy' | '7' | '30' | 'mes'

function presetRange(p: Preset, today = limaDate()): { from: string; to: string } {
  if (p === 'hoy') return { from: today, to: today }
  if (p === '7') return { from: addDays(today, -6), to: today }
  if (p === 'mes') return { from: `${today.slice(0, 8)}01`, to: today }
  return { from: addDays(today, -29), to: today }
}

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'hoy', label: 'Hoy' },
  { id: '7', label: 'Últimos 7 días' },
  { id: '30', label: 'Últimos 30 días' },
  { id: 'mes', label: 'Este mes' }
]

/** Montos en céntimos → soles con abreviatura para ejes ("S/ 1.2 mil"). */
function axisSoles(cents: number): string {
  const soles = cents / 100
  if (soles >= 1000) return `S/ ${(soles / 1000).toLocaleString('es-PE', { maximumFractionDigits: 1 })} mil`
  return `S/ ${soles.toLocaleString('es-PE', { maximumFractionDigits: 0 })}`
}

export default function DashboardPage() {
  const [range, setRange] = useState(() => presetRange('30'))
  const [preset, setPreset] = useState<Preset | null>('30')
  const [branchId, setBranchId] = useState<string | null>(null)
  const [branches, setBranches] = useState<DashboardBranch[]>([])
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    if (!range.from || !range.to) return
    setLoading(true)
    call('dashboard.data', { from: range.from, to: range.to, branchId })
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false))
  }, [range.from, range.to, branchId])

  useEffect(() => load(), [load])
  useEffect(() => {
    call('dashboard.branches').then(setBranches).catch((e) => toast.error(errorMessage(e)))
  }, [])

  // Con un periodo relativo activo (Hoy, 7 días…), Actualizar recalcula las fechas: la pantalla puede quedar abierta pasada la medianoche.
  const refresh = () => {
    if (preset) {
      const r = presetRange(preset)
      if (r.from !== range.from || r.to !== range.to) return setRange(r)
    }
    load()
  }

  const choose = (p: Preset) => {
    setPreset(p)
    setRange(presetRange(p))
  }

  return (
    <div className="grid gap-5">
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Periodo">
            {PRESETS.map((p) => (
              <Button key={p.id} variant={preset === p.id ? 'default' : 'outline'} onClick={() => choose(p.id)} aria-pressed={preset === p.id}>
                {p.label}
              </Button>
            ))}
          </div>
          <Field label="Desde" htmlFor="dash-from">
            <Input
              id="dash-from"
              type="date"
              value={range.from}
              max={range.to}
              onChange={(e) => (setPreset(null), setRange((r) => ({ ...r, from: e.target.value })))}
            />
          </Field>
          <Field label="Hasta" htmlFor="dash-to">
            <Input
              id="dash-to"
              type="date"
              value={range.to}
              min={range.from}
              max={limaDate()}
              onChange={(e) => (setPreset(null), setRange((r) => ({ ...r, to: e.target.value })))}
            />
          </Field>
          {branches.length > 1 && (
            <Field label="Sucursal" htmlFor="dash-branch">
              <NativeSelect id="dash-branch" value={branchId ?? ''} onChange={(e) => setBranchId(e.target.value || null)}>
                <option value="">Mi sucursal</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <Button variant="outline" className="ml-auto" onClick={refresh} disabled={loading}>
            <RefreshCw className={cn(loading && 'animate-spin')} /> Actualizar
          </Button>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-destructive">
          <CardContent className="p-4 text-destructive">{error}</CardContent>
        </Card>
      )}

      {data && <Dashboard data={data} ownBranch={branchId === null} />}
    </div>
  )
}

function Dashboard({ data, ownBranch }: { data: DashboardData; ownBranch: boolean }) {
  const isToday = data.to === limaDate()
  const dayLabel = isToday ? 'hoy' : `el ${formatDate(data.to)}`
  return (
    <>
      <Alerts data={data} links={ownBranch} />

      <section aria-label="Resumen del día" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi title={`Ventas de ${dayLabel}`} pick={(d) => d.salesCents} format={formatMoney} data={data} />
        <Kpi title="Número de ventas" pick={(d) => d.count} format={formatInt} data={data} />
        <Kpi title="Ticket promedio" pick={(d) => d.avgTicketCents} format={formatMoney} data={data} />
        {data.canSeeCosts && <Kpi title="Utilidad bruta" pick={(d) => d.profitCents ?? 0} format={formatMoney} data={data} />}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Ventas por día</CardTitle>
          <CardDescription>
            Del {formatDate(data.from)} al {formatDate(data.to)}: {formatMoney(data.range.salesCents)} en {formatInt(data.range.count)} ventas
            {data.canSeeCosts && <> · utilidad bruta {formatMoney(data.range.profitCents)}</>}
            {data.linesWithoutCost > 0 && <> · {formatInt(data.linesWithoutCost)} líneas sin costo no suman a la utilidad</>}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MoneyBars
            label="Ventas por día"
            data={data.daily.map((d) => ({ key: d.date, label: formatDate(d.date).slice(0, 5), salesCents: d.salesCents, count: d.count }))}
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Ventas por hora</CardTitle>
            <CardDescription>Suma del periodo, en hora de Lima.</CardDescription>
          </CardHeader>
          <CardContent>
            <MoneyBars
              label="Ventas por hora"
              data={data.hourly.filter((h) => h.hour >= 6 || h.count > 0).map((h) => ({ key: String(h.hour), label: `${h.hour}h`, salesCents: h.salesCents, count: h.count }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Por medio de pago</CardTitle>
            <CardDescription>Montos cobrados (sin vuelto).</CardDescription>
          </CardHeader>
          <CardContent>
            <HBars rows={data.byMethod.map((m) => ({ label: SALE_PAYMENT_METHODS[m.method], salesCents: m.salesCents, count: m.count }))} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Por categoría</CardTitle>
          </CardHeader>
          <CardContent>
            <HBars rows={data.byCategory} max={8} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Por usuario</CardTitle>
          </CardHeader>
          <CardContent>
            <HBars rows={data.byUser} max={8} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <TopList title="Top 10 por cantidad" rows={data.topByQty} value={(p) => formatQty(p.qtyBase, p.baseUnitName)} sub={(p) => formatMoney(p.salesCents)} />
        {data.topByProfit && (
          <TopList title="Top 10 por utilidad" rows={data.topByProfit} value={(p) => formatMoney(p.profitCents)} sub={(p) => `vendido ${formatMoney(p.salesCents)}`} />
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <InventoryCard data={data} />
        <IdleCard data={data} />
      </div>
    </>
  )
}

function Delta({ current, previous, label }: { current: number; previous: number; label: string }) {
  if (previous === 0 && current === 0) {
    return (
      <span className="flex items-center gap-1 text-muted-foreground">
        <Minus className="size-4" /> igual que {label}
      </span>
    )
  }
  if (previous === 0) return <span className="text-muted-foreground">sin datos de {label}</span>
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100)
  const up = pct > 0
  const Icon = pct === 0 ? Minus : up ? ArrowUpRight : ArrowDownRight
  return (
    <span className={cn('flex items-center gap-1', pct === 0 ? 'text-muted-foreground' : up ? 'text-success' : 'text-destructive')}>
      <Icon className="size-4" aria-hidden />
      {pct === 0 ? 'igual' : `${up ? '+' : ''}${pct}%`} vs {label}
    </span>
  )
}

function Kpi({ title, pick, format, data }: { title: string; pick: (d: DayCard) => number; format: (n: number) => string; data: DashboardData }) {
  const value = pick(data.today)
  return (
    <Card>
      <CardContent className="grid gap-1 p-5">
        <p className="text-sm font-medium text-muted-foreground">{title}</p>
        <p className="text-3xl font-bold tabular-nums">{format(value)}</p>
        <div className="grid gap-0.5 text-sm">
          <Delta current={value} previous={pick(data.yesterday)} label="ayer" />
          <Delta current={value} previous={pick(data.lastWeek)} label={`el ${formatDate(data.lastWeek.date).slice(0, 5)}`} />
        </div>
      </CardContent>
    </Card>
  )
}

function AlertChip({ to, icon, label, count, tone }: { to?: string | undefined; icon: ReactNode; label: string; count: number | string; tone: 'warning' | 'destructive' | 'muted' }) {
  const body = (
    <span
      className={cn(
        'flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium',
        tone === 'destructive' && 'border-destructive/40 bg-destructive/10 text-destructive',
        tone === 'warning' && 'border-warning/50 bg-warning/15 text-warning-foreground dark:text-warning',
        tone === 'muted' && 'border-border bg-muted text-muted-foreground'
      )}
    >
      {icon}
      <span className="tabular-nums">{count}</span> {label}
    </span>
  )
  return to ? <Link to={to}>{body}</Link> : body
}

/** `links` = false al ver otra sucursal: Inventario muestra siempre la sucursal propia, el enlace llevaría a otros lotes. */
function Alerts({ data, links }: { data: DashboardData; links: boolean }) {
  const [sync, setSync] = useState<SyncStatus | null>(null)
  useEffect(() => {
    call('sync.status').then(setSync).catch(() => undefined)
    return subscribe('sync.status', setSync)
  }, [])
  const a = data.alerts
  const chips: ReactNode[] = []
  if (a.expired > 0) chips.push(<AlertChip key="exp" to={links ? '/inventario?tab=alertas' : undefined} icon={<PackageX className="size-4" />} count={a.expired} label={a.expired === 1 ? 'lote vencido con stock' : 'lotes vencidos con stock'} tone="destructive" />)
  if (a.expiring > 0) chips.push(<AlertChip key="ing" to={links ? '/inventario?tab=alertas' : undefined} icon={<CalendarClock className="size-4" />} count={a.expiring} label={a.expiring === 1 ? 'lote por vencer' : 'lotes por vencer'} tone="warning" />)
  if (a.lowStock > 0) chips.push(<AlertChip key="low" to={links ? '/inventario?tab=alertas' : undefined} icon={<TrendingDown className="size-4" />} count={a.lowStock} label={a.lowStock === 1 ? 'producto con stock bajo' : 'productos con stock bajo'} tone="warning" />)
  if (a.einvoiceRejected > 0) chips.push(<AlertChip key="rej" icon={<FileWarning className="size-4" />} count={a.einvoiceRejected} label={a.einvoiceRejected === 1 ? 'comprobante rechazado por SUNAT' : 'comprobantes rechazados por SUNAT'} tone="destructive" />)
  if (a.einvoicePending > 0) chips.push(<AlertChip key="pend" icon={<FileWarning className="size-4" />} count={a.einvoicePending} label={a.einvoicePending === 1 ? 'comprobante por enviar a SUNAT' : 'comprobantes por enviar a SUNAT'} tone="warning" />)
  if (a.reviewQueue) chips.push(<AlertChip key="rev" to={links ? '/' : undefined} icon={<ShieldCheck className="size-4" />} count={a.reviewQueue} label={a.reviewQueue === 1 ? 'aprobación sin internet por revisar' : 'aprobaciones sin internet por revisar'} tone="warning" />)
  if (sync?.state === 'sin_conexion' || sync?.state === 'pendiente') {
    chips.push(<AlertChip key="sync" icon={<CloudOff className="size-4" />} count={sync.pending} label={sync.pending === 1 ? 'cambio sin sincronizar' : 'cambios sin sincronizar'} tone="muted" />)
  }
  return (
    <section aria-label="Alertas" className="flex flex-wrap items-center gap-2">
      {chips.length > 0 ? (
        <>
          <AlertTriangle className="size-5 text-warning" aria-hidden />
          {chips}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Sin alertas pendientes.</p>
      )}
    </section>
  )
}

interface BarDatum {
  key: string
  label: string
  salesCents: number
  count: number
}

function BarTip({ active, payload }: { active?: boolean; payload?: { payload: BarDatum }[] }) {
  const d = active ? payload?.[0]?.payload : undefined
  if (!d) return null
  return (
    <div className="rounded-md border border-border bg-card px-3 py-2 text-sm shadow-card">
      <p className="font-semibold">{d.label}</p>
      <p className="tabular-nums">{formatMoney(d.salesCents)}</p>
      <p className="text-muted-foreground">{formatInt(d.count)} ventas</p>
    </div>
  )
}

/** Barras de una sola serie (color primario del tema), sin animación para PCs antiguas. */
function MoneyBars({ data, label }: { data: BarDatum[]; label: string }) {
  if (data.every((d) => d.count === 0)) return <p className="py-10 text-center text-muted-foreground">No hay ventas en este periodo.</p>
  return (
    <div className="h-64" role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }} minTickGap={12} />
          <YAxis tickFormatter={axisSoles} tickLine={false} axisLine={false} width={72} tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }} />
          <Tooltip content={<BarTip />} cursor={{ fill: 'var(--muted)' }} isAnimationActive={false} />
          <Bar dataKey="salesCents" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Barras horizontales simples en HTML (livianas, con texto siempre visible). */
function HBars({ rows, max = 10 }: { rows: NamedAmount[]; max?: number }) {
  const shown = rows.filter((r) => r.salesCents > 0).slice(0, max)
  if (shown.length === 0) return <p className="py-6 text-center text-muted-foreground">Sin ventas en este periodo.</p>
  const top = Math.max(...shown.map((r) => r.salesCents))
  const total = rows.reduce((s, r) => s + r.salesCents, 0)
  return (
    <ul className="grid gap-3">
      {shown.map((r) => (
        <li key={r.label} className="grid gap-1" title={`${r.label}: ${formatMoney(r.salesCents)} · ${formatInt(r.count)} ventas`}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate font-medium">{r.label}</span>
            <span className="shrink-0 tabular-nums">
              {formatMoney(r.salesCents)} <span className="text-muted-foreground">({total > 0 ? Math.round((r.salesCents / total) * 100) : 0}%)</span>
            </span>
          </div>
          <div className="h-2 rounded-full bg-muted">
            <div className="h-2 rounded-full bg-primary" style={{ width: `${Math.max(2, (r.salesCents / top) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

function TopList({ title, rows, value, sub }: { title: string; rows: TopProduct[]; value: (p: TopProduct) => string; sub: (p: TopProduct) => string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground">Sin ventas en este periodo.</p>
        ) : (
          <ol className="divide-y divide-border">
            {rows.map((p, i) => (
              <li key={p.productId} className="flex items-center gap-3 py-2">
                <span className="w-6 text-right font-semibold text-muted-foreground">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate font-medium" title={p.name}>
                  {p.name}
                </span>
                <span className="text-right tabular-nums">
                  <span className="block font-semibold">{value(p)}</span>
                  <span className="block text-xs text-muted-foreground">{sub(p)}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}

function InventoryCard({ data }: { data: DashboardData }) {
  const inv = data.inventory
  return (
    <Card>
      <CardHeader>
        <CardTitle>Valor del inventario</CardTitle>
        <CardDescription>Stock vigente (sin vencidos), al día de hoy.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {inv.costCents !== null && (
          <div>
            <p className="text-sm text-muted-foreground">A costo (sin IGV)</p>
            <p className="text-2xl font-bold tabular-nums">{formatMoney(inv.costCents)}</p>
          </div>
        )}
        <div>
          <p className="text-sm text-muted-foreground">A precio de venta</p>
          <p className="text-2xl font-bold tabular-nums">{formatMoney(inv.priceCents)}</p>
        </div>
        {inv.expiredCostCents !== null && inv.expiredCostCents > 0 && (
          <p className="text-sm text-destructive">Vencido (a costo): {formatMoney(inv.expiredCostCents)}</p>
        )}
        {inv.costCents !== null && inv.productsWithoutCost > 0 && (
          <p className="text-sm text-muted-foreground">{formatInt(inv.productsWithoutCost)} productos con stock no tienen costo registrado y no se cuentan a costo.</p>
        )}
      </CardContent>
    </Card>
  )
}

function IdleCard({ data }: { data: DashboardData }) {
  return (
    <Card className="xl:col-span-2">
      <CardHeader>
        <CardTitle>Sin movimiento en {NO_MOVEMENT_DAYS} días</CardTitle>
        <CardDescription>
          {data.idleTotal === 0
            ? 'Todos los productos con stock se vendieron en los últimos 90 días.'
            : `${formatInt(data.idleTotal)} productos con stock no se venden desde hace más de ${NO_MOVEMENT_DAYS} días${data.idleTotal > data.idle.length ? ` (se muestran ${data.idle.length})` : ''}.`}
        </CardDescription>
      </CardHeader>
      {data.idle.length > 0 && (
        <CardContent>
          <div className="max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-card text-left text-muted-foreground">
                <tr>
                  <th className="py-2 font-medium">Producto</th>
                  <th className="py-2 text-right font-medium">Stock</th>
                  <th className="py-2 text-right font-medium">Última venta</th>
                  {data.canSeeCosts && <th className="py-2 text-right font-medium">Valor a costo</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.idle.map((p) => (
                  <tr key={p.productId}>
                    <td className="py-2 pr-2 font-medium">{p.name}</td>
                    <td className="py-2 text-right tabular-nums">{formatQty(p.qtyBase, p.baseUnitName)}</td>
                    <td className="py-2 text-right tabular-nums">{p.lastSaleDate ? formatDate(p.lastSaleDate) : 'Nunca'}</td>
                    {data.canSeeCosts && <td className="py-2 text-right tabular-nums">{formatMoney(p.costCents)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      )}
    </Card>
  )
}
