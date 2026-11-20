import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, BarChart3, BookOpenCheck, FileSpreadsheet, FileText, Landmark, Loader2, Package, RefreshCw } from 'lucide-react'
import { addDays, limaDate } from '@shared/dates'
import {
  formatReportCell,
  formatReportDate,
  formatSummaryValue,
  isNumericColumn,
  REPORT_GROUPS,
  type ReportCatalogItem,
  type ReportDoc,
  type ReportFilterOptions,
  type ReportGroup,
  type ReportId,
  type ReportQueryInput,
  type ReportTable
} from '@shared/reports'
import { call, errorMessage } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, NativeSelect } from '@/components/ui/input'

type Preset = 'hoy' | 'ayer' | '7' | 'mes' | 'mes_anterior' | 'custom'

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'hoy', label: 'Hoy' },
  { id: 'ayer', label: 'Ayer' },
  { id: '7', label: 'Últimos 7 días' },
  { id: 'mes', label: 'Este mes' },
  { id: 'mes_anterior', label: 'Mes anterior' },
  { id: 'custom', label: 'Otras fechas' }
]

function lastDayOfMonth(month: string): string {
  // month = "YYYY-MM"
  return addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1)
}

function presetRange(p: Exclude<Preset, 'custom'>, today = limaDate()): { from: string; to: string } {
  switch (p) {
    case 'hoy':
      return { from: today, to: today }
    case 'ayer': {
      const d = addDays(today, -1)
      return { from: d, to: d }
    }
    case '7':
      return { from: addDays(today, -6), to: today }
    case 'mes':
      return { from: `${today.slice(0, 8)}01`, to: today }
    case 'mes_anterior': {
      const prev = addDays(`${today.slice(0, 8)}01`, -1)
      return { from: `${prev.slice(0, 8)}01`, to: prev }
    }
  }
}

const GROUP_ICONS: Record<ReportGroup, typeof BarChart3> = {
  ventas: BarChart3,
  inventario: Package,
  regulatorios: BookOpenCheck,
  contabilidad: Landmark
}

export default function ReportsPage() {
  const [catalog, setCatalog] = useState<ReportCatalogItem[] | null>(null)
  const [options, setOptions] = useState<ReportFilterOptions | null>(null)
  const [selected, setSelected] = useState<ReportId | null>(null)
  const [preset, setPreset] = useState<Preset>('mes')
  const [range, setRange] = useState(() => presetRange('mes'))
  const [month, setMonth] = useState(() => presetRange('mes_anterior').from.slice(0, 7))
  const [branchId, setBranchId] = useState<string | null>(null)
  const [userId, setUserId] = useState<string | null>(null)
  const [supplierId, setSupplierId] = useState<string | null>(null)
  const [doc, setDoc] = useState<ReportDoc | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const requestId = useRef(0)

  useEffect(() => {
    void (async () => {
      try {
        const [c, o] = await Promise.all([call('reports.catalog'), call('reports.filters')])
        setCatalog(c)
        setOptions(o)
        setSelected((s) => s ?? c[0]?.id ?? null)
      } catch (e) {
        setCatalog([])
        setError(errorMessage(e))
      }
    })()
  }, [])

  const info = catalog?.find((r) => r.id === selected) ?? null

  const query = useMemo<ReportQueryInput | null>(() => {
    if (!info) return null
    const period = info.monthly ? { from: `${month}-01`, to: lastDayOfMonth(month) } : range
    return {
      reportId: info.id,
      ...period,
      branchId,
      userId: info.filters.includes('userId') ? userId : null,
      supplierId: info.filters.includes('supplierId') ? supplierId : null
    }
  }, [info, range, month, branchId, userId, supplierId])

  const invalidRange = !!query && (!query.from || !query.to || query.from > query.to)

  async function load(q: ReportQueryInput) {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const d = await call('reports.preview', q)
      if (id === requestId.current) setDoc(d)
    } catch (e) {
      if (id === requestId.current) {
        setDoc(null)
        setError(errorMessage(e))
      }
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }

  // La vista previa se actualiza sola al cambiar de reporte o de filtros (las consultas son locales y rápidas).
  useEffect(() => {
    if (query && !invalidRange) void load(query)
  }, [query, invalidRange])

  async function exportAs(format: 'xlsx' | 'pdf') {
    if (!query) return
    setExporting(format)
    try {
      const r = await call('reports.export', { query, format })
      if (r.saved) toast.success(format === 'xlsx' ? 'Reporte exportado a Excel' : 'Reporte exportado a PDF', { description: r.path ?? undefined })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setExporting(null)
    }
  }

  function choosePreset(p: Preset) {
    setPreset(p)
    if (p !== 'custom') setRange(presetRange(p))
  }

  if (catalog === null) return <p className="p-6 text-muted-foreground">Cargando reportes…</p>
  if (catalog.length === 0) {
    return <p className="p-6 text-muted-foreground">{error ?? 'Su usuario no tiene reportes disponibles.'}</p>
  }

  const groups = (Object.keys(REPORT_GROUPS) as ReportGroup[]).filter((g) => catalog.some((r) => r.group === g))

  return (
    <div className="grid gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <nav aria-label="Reportes" className="grid content-start gap-5">
        <div>
          <h1 className="text-2xl font-semibold">Reportes</h1>
          <p className="text-sm text-muted-foreground">Elija un reporte, revise la vista previa y expórtelo a Excel o PDF.</p>
        </div>
        {groups.map((g) => {
          const Icon = GROUP_ICONS[g]
          return (
            <section key={g} className="grid gap-1.5">
              <h2 className="flex items-center gap-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Icon className="size-4" aria-hidden /> {REPORT_GROUPS[g]}
              </h2>
              {catalog
                .filter((r) => r.group === g)
                .map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelected(r.id)}
                    aria-current={r.id === selected ? 'page' : undefined}
                    className={cn(
                      'rounded-md border px-3 py-2.5 text-left transition-colors hover:bg-accent',
                      r.id === selected ? 'border-primary bg-primary/10 font-medium' : 'border-transparent'
                    )}
                  >
                    {r.title}
                  </button>
                ))}
            </section>
          )
        })}
      </nav>

      {info && (
        <main className="grid min-w-0 content-start gap-5">
          <header className="grid gap-1">
            <h2 className="text-xl font-semibold">{info.title}</h2>
            <p className="text-muted-foreground">{info.description}</p>
          </header>

          <section aria-label="Filtros" className="grid gap-4 rounded-lg border bg-card p-4">
            {info.monthly ? (
              <Field label="Mes a reportar" htmlFor="rep-month" className="max-w-xs">
                <Input id="rep-month" type="month" value={month} max={limaDate().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
              </Field>
            ) : (
              <div className="grid gap-3">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Periodo">
                  {PRESETS.map((p) => (
                    <Button key={p.id} size="sm" variant={preset === p.id ? 'default' : 'outline'} onClick={() => choosePreset(p.id)}>
                      {p.label}
                    </Button>
                  ))}
                </div>
                {preset === 'custom' && (
                  <div className="flex flex-wrap gap-3">
                    <Field label="Desde" htmlFor="rep-from" className="w-44">
                      <Input id="rep-from" type="date" value={range.from} max={range.to} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
                    </Field>
                    <Field label="Hasta" htmlFor="rep-to" className="w-44">
                      <Input id="rep-to" type="date" value={range.to} min={range.from} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
                    </Field>
                  </div>
                )}
              </div>
            )}
            {(options && options.branches.length > 1) || info.filters.length > 0 ? (
              <div className="flex flex-wrap gap-3">
                {options && options.branches.length > 1 && (
                  <Field label="Sucursal" htmlFor="rep-branch" className="w-56">
                    <NativeSelect id="rep-branch" value={branchId ?? ''} onChange={(e) => setBranchId(e.target.value || null)}>
                      <option value="">Mi sucursal</option>
                      {options.branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                )}
                {info.filters.includes('userId') && options && (
                  <Field label="Usuario" htmlFor="rep-user" className="w-64">
                    <NativeSelect id="rep-user" value={userId ?? ''} onChange={(e) => setUserId(e.target.value || null)}>
                      <option value="">Todos</option>
                      {options.users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                )}
                {info.filters.includes('supplierId') && options && (
                  <Field label="Proveedor" htmlFor="rep-supplier" className="w-72">
                    <NativeSelect id="rep-supplier" value={supplierId ?? ''} onChange={(e) => setSupplierId(e.target.value || null)}>
                      <option value="">Todos</option>
                      {options.suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                )}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <Button size="lg" onClick={() => void exportAs('xlsx')} disabled={!doc || loading || exporting !== null}>
                {exporting === 'xlsx' ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />}
                Exportar a Excel
              </Button>
              <Button size="lg" variant="outline" onClick={() => void exportAs('pdf')} disabled={!doc || loading || exporting !== null}>
                {exporting === 'pdf' ? <Loader2 className="animate-spin" aria-hidden /> : <FileText aria-hidden />}
                Exportar a PDF
              </Button>
              <Button variant="ghost" onClick={() => query && void load(query)} disabled={loading || invalidRange}>
                <RefreshCw className={cn(loading && 'animate-spin')} aria-hidden /> Actualizar
              </Button>
              {invalidRange && <span className="text-sm text-destructive">Revise las fechas: la fecha inicial debe ser anterior a la final.</span>}
            </div>
          </section>

          {error && (
            <p role="alert" className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">
              <AlertTriangle className="size-5 shrink-0" aria-hidden /> {error}
            </p>
          )}
          {doc && <ReportPreview doc={doc} loading={loading} />}
        </main>
      )}
    </div>
  )
}

function ReportPreview({ doc, loading }: { doc: ReportDoc; loading: boolean }) {
  const period = doc.from === doc.to ? formatReportDate(doc.from) : `${formatReportDate(doc.from)} al ${formatReportDate(doc.to)}`
  return (
    <section aria-label="Vista previa" aria-busy={loading} className={cn('grid gap-5 rounded-lg border bg-card p-5', loading && 'opacity-60')}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-primary pb-3">
        <div>
          <p className="text-lg font-semibold text-primary">{doc.issuer.tradeName || doc.issuer.businessName}</p>
          <p className="text-sm text-muted-foreground">{doc.subtitle}</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
          <dt className="text-muted-foreground">Periodo</dt>
          <dd className="font-medium">{period}</dd>
          <dt className="text-muted-foreground">Sucursal</dt>
          <dd className="font-medium">{doc.branchName}</dd>
          {doc.filters.map((f) => (
            <FilterRow key={f.label} label={f.label} value={f.value} />
          ))}
        </dl>
      </header>
      {doc.summary.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
          {doc.summary.map((s) => (
            <div key={s.label} className={cn('rounded-md border-l-4 p-3', s.tone === 'alerta' ? 'border-destructive bg-destructive/10' : 'border-primary bg-primary/10')}>
              <p className={cn('text-xs font-semibold uppercase tracking-wide', s.tone === 'alerta' ? 'text-destructive' : 'text-muted-foreground')}>{s.label}</p>
              <p className={cn('mt-1 text-xl font-semibold tabular-nums', s.tone === 'alerta' && 'text-destructive')}>{formatSummaryValue(s)}</p>
            </div>
          ))}
        </div>
      )}
      {doc.tables.map((t) => (
        <PreviewTable key={t.title} table={t} showTitle={doc.tables.length > 1} />
      ))}
      {doc.notes.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {doc.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

function FilterRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </>
  )
}

function PreviewTable({ table: t, showTitle }: { table: ReportTable; showTitle: boolean }) {
  const firstValue = t.totals ? t.totals.findIndex((v, k) => k > 0 && v !== null) : -1
  const span = firstValue > 1 ? firstValue : 1
  return (
    <div className="grid gap-2">
      {showTitle && <h3 className="text-base font-semibold">{t.title}</h3>}
      <div className="max-h-[32rem] overflow-auto rounded-md border">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-10">
            <tr>
              {t.columns.map((c) => (
                <th key={c.header} scope="col" className={cn('whitespace-nowrap bg-primary px-2 py-2 font-medium text-primary-foreground', isNumericColumn(c.type) ? 'text-right' : 'text-left')}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.length === 0 ? (
              <tr>
                <td colSpan={t.columns.length} className="p-6 text-center italic text-muted-foreground">
                  {t.empty}
                </td>
              </tr>
            ) : (
              t.rows.map((row, i) => {
                const flag = t.flags?.[i]
                return (
                  <tr key={i} className={cn('border-t even:bg-muted/40', flag === 'anulada' && 'text-muted-foreground line-through', flag === 'negativa' && 'italic')}>
                    {t.columns.map((c, k) => (
                      <td key={c.header} className={cn('px-2 py-1.5 align-top', isNumericColumn(c.type) ? 'whitespace-nowrap text-right tabular-nums' : 'text-left', (c.type === 'date' || c.type === 'datetime' || c.type === 'code') && 'whitespace-nowrap')}>
                        {formatReportCell(row[k] ?? null, c.type)}
                      </td>
                    ))}
                  </tr>
                )
              })
            )}
            {t.totals && t.rows.length > 0 && (
              <tr className="border-t-2 border-primary bg-primary/10 font-semibold">
                <td colSpan={span} className="px-2 py-2">
                  {String(t.totals[0] ?? 'TOTAL')}
                </td>
                {t.columns.slice(span).map((c, k) => (
                  <td key={c.header} className={cn('whitespace-nowrap px-2 py-2', isNumericColumn(c.type) && 'text-right tabular-nums')}>
                    {formatReportCell(t.totals![k + span] ?? null, c.type)}
                  </td>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {t.totalRows && t.totalRows > t.rows.length ? (
        <p className="text-sm text-muted-foreground">
          Vista previa: se muestran {t.rows.length.toLocaleString('en-US')} de {t.totalRows.toLocaleString('en-US')} filas. El archivo exportado incluye todas.
        </p>
      ) : null}
      {t.notes?.map((n) => (
        <p key={n} className="text-sm text-muted-foreground">
          {n}
        </p>
      ))}
    </div>
  )
}
