import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { addDays, formatLimaDateTime, limaDate } from '@shared/dates'
import { cashReopenApprovalPayload, type CashHistoryRow, type CashSessionSummary } from '@shared/cash'
import { SALE_PAYMENT_METHODS } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { formatMoney, parsePriceInput } from '@/lib/format'
import { useCan } from '@/stores/session'
import { requestApproval } from '@/components/auth/ApprovalDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { Tabs, type TabItem } from '@/components/ui/tabs'
import { OpenCash } from '../sales/OpenCash'

type Tab = 'mi_caja' | 'historial'

export default function CashPage() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab | null) ?? 'mi_caja'
  const tabs: TabItem<Tab>[] = [
    { id: 'mi_caja', label: 'Mi caja' },
    { id: 'historial', label: 'Historial de cajas' }
  ]
  return (
    <div className="grid gap-5">
      <Tabs label="Secciones de caja" tabs={tabs} value={tab} onChange={(id) => setParams({ tab: id })} />
      {tab === 'mi_caja' ? <MyCash /> : <History />}
    </div>
  )
}

function MyCash() {
  const [summary, setSummary] = useState<CashSessionSummary | null | undefined>(undefined)
  const [dialog, setDialog] = useState<'ingreso' | 'egreso' | 'cierre' | null>(null)
  const [closed, setClosed] = useState<CashSessionSummary | null>(null)
  const load = () => call('cash.summary', { sessionId: null }).then(setSummary).catch((e) => toast.error(errorMessage(e)))
  useEffect(() => void load(), [])

  if (summary === undefined) return null
  if (closed) return <SummaryCard summary={closed} actions={<Button onClick={() => (setClosed(null), void load())}>Listo</Button>} />
  if (!summary) return <OpenCash onOpened={() => void load()} />
  return (
    <>
      <SummaryCard
        summary={summary}
        actions={
          <>
            <Button variant="outline" onClick={() => setDialog('ingreso')}>
              Registrar ingreso
            </Button>
            <Button variant="outline" onClick={() => setDialog('egreso')}>
              Registrar egreso
            </Button>
            <Button size="lg" onClick={() => setDialog('cierre')}>
              Cerrar caja
            </Button>
          </>
        }
      />
      {(dialog === 'ingreso' || dialog === 'egreso') && (
        <MovementDialog
          type={dialog}
          onClose={() => setDialog(null)}
          onDone={(s) => {
            setSummary(s)
            setDialog(null)
          }}
        />
      )}
      {dialog === 'cierre' && (
        <CloseDialog
          summary={summary}
          onClose={() => setDialog(null)}
          onDone={(s) => {
            setDialog(null)
            setClosed(s)
          }}
        />
      )}
    </>
  )
}

function SummaryCard({ summary: s, actions }: { summary: CashSessionSummary; actions?: React.ReactNode }) {
  const methods = s.methods.filter((m) => m.method === 'efectivo' || m.expectedCents !== 0 || m.salesCents !== 0 || (m.countedCents ?? 0) !== 0)
  const closed = s.status === 'cerrada'
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>
            Caja de {s.userName} · {s.terminalName} {closed ? <Badge variant="muted">Cerrada</Badge> : <Badge variant="success">Abierta</Badge>}
            {s.reopenedAt && (
              <Badge variant="warning" className="ml-2">
                Reabierta
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Abierta {formatLimaDateTime(s.openedAt)}
            {s.closedAt && ` · cerrada ${formatLimaDateTime(s.closedAt)}${s.closedByName ? ` por ${s.closedByName}` : ''}`} · {s.salesCount} ventas ·{' '}
            {formatMoney(s.salesTotalCents)}
            {s.voidsCount > 0 && ` · ${s.voidsCount} anulaciones`}
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions}
          <Button variant="outline" onClick={() => void call('cash.print', { sessionId: s.id, format: '80mm' }).then((r) => !r.ok && toast.error(r.error ?? 'No se pudo imprimir.'))}>
            Imprimir
          </Button>
          <Button variant="outline" onClick={() => void call('cash.pdf', { sessionId: s.id }).then((r) => r.saved && toast.success('PDF guardado'))}>
            PDF
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left">
              <tr>
                <th className="p-2">Medio</th>
                <th className="p-2 text-right">Apertura</th>
                <th className="p-2 text-right">Ventas</th>
                <th className="p-2 text-right">Devoluciones</th>
                <th className="p-2 text-right">Ingresos</th>
                <th className="p-2 text-right">Egresos</th>
                <th className="p-2 text-right">Esperado</th>
                {closed && <th className="p-2 text-right">Contado</th>}
                {closed && <th className="p-2 text-right">Diferencia</th>}
              </tr>
            </thead>
            <tbody>
              {methods.map((m) => (
                <tr key={m.method} className="border-t">
                  <td className="p-2 font-medium">{SALE_PAYMENT_METHODS[m.method]}</td>
                  <td className="p-2 text-right">{formatMoney(m.openingCents)}</td>
                  <td className="p-2 text-right">{formatMoney(m.salesCents)}</td>
                  <td className="p-2 text-right">{formatMoney(m.refundsCents)}</td>
                  <td className="p-2 text-right">{formatMoney(m.ingresosCents)}</td>
                  <td className="p-2 text-right">{formatMoney(m.egresosCents)}</td>
                  <td className="p-2 text-right font-semibold">{formatMoney(m.expectedCents)}</td>
                  {closed && <td className="p-2 text-right">{formatMoney(m.countedCents)}</td>}
                  {closed && (
                    <td className={`p-2 text-right font-semibold ${m.differenceCents ? (m.differenceCents > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-destructive') : ''}`}>
                      {formatMoney(m.differenceCents)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {closed && s.differenceCents !== null && (
          <p className="text-lg">
            {s.differenceCents === 0 ? 'La caja cuadra.' : s.differenceCents > 0 ? `Sobrante: ${formatMoney(s.differenceCents)}` : `Faltante: ${formatMoney(-s.differenceCents)}`}
            {s.closingNotes && <span className="block text-sm text-muted-foreground">Observaciones: {s.closingNotes}</span>}
          </p>
        )}
        {s.movements.length > 0 && (
          <div className="grid gap-1 text-sm">
            <p className="font-medium">Ingresos y egresos</p>
            {s.movements.map((m) => (
              <p key={m.id}>
                {formatLimaDateTime(m.occurredAt).slice(-5)} · {m.type === 'ingreso' ? 'Ingreso' : 'Egreso'} {formatMoney(m.amountCents)} · {m.reason} ({m.userName})
              </p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function MovementDialog({ type, onClose, onDone }: { type: 'ingreso' | 'egreso'; onClose: () => void; onDone: (s: CashSessionSummary) => void }) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [opId] = useState(() => crypto.randomUUID())
  const save = async () => {
    const cents = parsePriceInput(amount)
    if (!cents) return setError('Ingrese un monto válido.')
    if (reason.trim().length < 5) return setError('Explique el motivo (mínimo 5 caracteres).')
    setBusy(true)
    try {
      onDone(await call('cash.movement', { opId, type, amountCents: cents, reason: reason.trim() }))
      toast.success(type === 'ingreso' ? 'Ingreso registrado' : 'Egreso registrado')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>{type === 'ingreso' ? 'Ingreso de efectivo' : 'Egreso de efectivo'}</DialogTitle>
        <DialogDescription>{type === 'ingreso' ? 'Por ejemplo: sencillo adicional.' : 'Por ejemplo: pago de un servicio o retiro del dueño.'} Queda en la auditoría.</DialogDescription>
        <Field label="Monto (S/)" htmlFor="mv-amount">
          <Input id="mv-amount" autoFocus inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Motivo" htmlFor="mv-reason">
          <Input id="mv-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            Registrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CloseDialog({ summary, onClose, onDone }: { summary: CashSessionSummary; onClose: () => void; onDone: (s: CashSessionSummary) => void }) {
  // Se cuentan el efectivo y los medios con movimiento (sin mostrar el esperado: arqueo a ciegas).
  const methods = summary.methods.filter((m) => m.method === 'efectivo' || m.salesCents !== 0 || m.refundsCents !== 0)
  const [counted, setCounted] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const close = async () => {
    const counts = []
    for (const m of methods) {
      const raw = (counted[m.method] ?? '').trim()
      const negative = m.method !== 'efectivo' && raw.startsWith('-')
      const abs = parsePriceInput(negative ? raw.slice(1) : raw)
      if (abs === null) return setError(`Ingrese el monto contado de ${SALE_PAYMENT_METHODS[m.method]} (0 si no hay).`)
      const cents = negative ? -abs : abs
      counts.push({ method: m.method, countedCents: cents })
    }
    if (!window.confirm('¿Cerrar la caja? Después no podrá vender hasta abrir otra.')) return
    setBusy(true)
    try {
      onDone(await call('cash.close', { sessionId: summary.id, counts, notes: notes.trim() || null }))
      toast.success('Caja cerrada')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>Cerrar caja (arqueo)</DialogTitle>
        <DialogDescription>
          Cuente el efectivo y revise los cobros de cada medio (Yape, tarjeta…). Ingrese lo que realmente tiene; en medios electrónicos use un
          monto negativo si hubo más devoluciones que cobros.
        </DialogDescription>
        <div className="grid gap-3">
          {methods.map((m) => (
            <Field key={m.method} label={`${SALE_PAYMENT_METHODS[m.method]} contado (S/)`} htmlFor={`cl-${m.method}`}>
              <Input id={`cl-${m.method}`} inputMode="decimal" value={counted[m.method] ?? ''} onChange={(e) => setCounted((c) => ({ ...c, [m.method]: e.target.value }))} />
            </Field>
          ))}
          <Field label="Observaciones (obligatorias si hay diferencia)" htmlFor="cl-notes">
            <Input id="cl-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={busy} onClick={() => void close()}>
            Cerrar caja
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function History() {
  const all = useCan('caja.ver_todas')
  const [from, setFrom] = useState(addDays(limaDate(), -7))
  const [to, setTo] = useState(limaDate())
  const [userId, setUserId] = useState('')
  const [terminalId, setTerminalId] = useState('')
  const [filters, setFilters] = useState<{ users: { id: string; name: string }[]; terminals: { id: string; name: string }[] }>({ users: [], terminals: [] })
  const [rows, setRows] = useState<CashHistoryRow[]>([])
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    if (all) call('cash.filters').then(setFilters).catch(() => undefined)
  }, [all])
  const load = () =>
    call('cash.history', { from, to, userId: userId || null, terminalId: terminalId || null })
      .then(setRows)
      .catch((e) => toast.error(errorMessage(e)))
  useEffect(() => void load(), [from, to, userId, terminalId])

  const columns: Column<CashHistoryRow>[] = [
    { id: 'opened', header: 'Apertura', width: '10rem', cell: (r) => formatLimaDateTime(r.openedAt) },
    { id: 'user', header: 'Usuario', width: '1.5fr', cell: (r) => r.userName },
    { id: 'pc', header: 'PC', width: '1fr', cell: (r) => r.terminalName },
    { id: 'sales', header: 'Ventas', width: '8rem', align: 'right', cell: (r) => formatMoney(r.salesTotalCents) },
    {
      id: 'diff',
      header: 'Diferencia',
      width: '8rem',
      align: 'right',
      cell: (r) => (r.differenceCents === null ? '—' : <span className={r.differenceCents < 0 ? 'text-destructive' : ''}>{formatMoney(r.differenceCents)}</span>)
    },
    {
      id: 'status',
      header: 'Estado',
      width: '9rem',
      cell: (r) => (
        <>
          {r.status === 'abierta' ? <Badge variant="success">Abierta</Badge> : <Badge variant="muted">Cerrada</Badge>}
          {r.reopened && <Badge variant="warning" className="ml-1">Reabierta</Badge>}
        </>
      )
    }
  ]

  return (
    <Card>
      <CardContent className="grid gap-4 pt-6">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Desde" htmlFor="ch-from">
            <Input id="ch-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Hasta" htmlFor="ch-to">
            <Input id="ch-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          {all && (
            <>
              <Field label="Usuario" htmlFor="ch-user">
                <NativeSelect id="ch-user" value={userId} onChange={(e) => setUserId(e.target.value)}>
                  <option value="">Todos</option>
                  {filters.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Computadora" htmlFor="ch-pc">
                <NativeSelect id="ch-pc" value={terminalId} onChange={(e) => setTerminalId(e.target.value)}>
                  <option value="">Todas</option>
                  {filters.terminals.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </>
          )}
        </div>
        <DataTable label="Historial de cajas" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={(r) => setOpen(r.id)} height="calc(100vh - 22rem)" empty="No hay cajas en este rango." />
      </CardContent>
      {open && <HistoryDialog id={open} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </Card>
  )
}

function HistoryDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [s, setS] = useState<CashSessionSummary | null>(null)
  const [reason, setReason] = useState('')
  const [reopening, setReopening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    call('cash.summary', { sessionId: id })
      .then(setS)
      .catch((e) => setError(errorMessage(e)))
  }, [id])

  const reopen = async () => {
    if (!s) return
    if (reason.trim().length < 5) return setError('Explique el motivo (mínimo 5 caracteres).')
    const payload = cashReopenApprovalPayload({ sessionId: s.id, reason })
    const a = await requestApproval('caja.reabrir', payload, `Caja de ${s.userName}`)
    if (!a) return
    try {
      setS(await call('cash.reopen', { ...payload, approvalId: a.approvalId }))
      toast.success('Caja reabierta')
      setReopening(false)
      onChanged()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogTitle>Detalle de caja</DialogTitle>
        <DialogDescription>Esperado, contado y diferencias por medio de pago.</DialogDescription>
        <div className="max-h-[65vh] overflow-auto">{s && <SummaryCard summary={s} />}</div>
        {reopening && (
          <Field label="Motivo de la reapertura" htmlFor="ro-reason" help="Requiere PIN de supervisor. El arqueo anterior queda en la auditoría.">
            <Input id="ro-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cerrar
          </Button>
          {s?.status === 'cerrada' && (
            <Button variant="destructive" onClick={() => (reopening ? void reopen() : setReopening(true))}>
              {reopening ? 'Confirmar reapertura' : 'Reabrir caja'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
