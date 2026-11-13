import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ClipboardCheck } from 'lucide-react'
import { formatLimaDateTime } from '@shared/dates'
import type { PendingApproval } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import { useCan } from '@/stores/session'

/**
 * Cola de revisión: autorizaciones con PIN hechas sin conexión al servidor (PLAN.md §5).
 * Un supervisor distinto del que autorizó confirma o rechaza cada una.
 */
export function ReviewQueueCard() {
  const allowed = useCan('revision.supervisar')
  const [items, setItems] = useState<PendingApproval[] | null>(null)
  const [reviewing, setReviewing] = useState<PendingApproval | null>(null)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)

  const load = () => {
    call('approvals.pending')
      .then(setItems)
      .catch(() => setItems([]))
  }
  useEffect(() => {
    if (allowed) load()
  }, [allowed])

  if (!allowed || !items || items.length === 0) return null

  const decide = async (decision: 'revisada' | 'rechazada') => {
    if (!reviewing) return
    if (notes.trim().length < 3) {
      toast.error('Escriba una observación breve.')
      return
    }
    setBusy(true)
    try {
      await call('approvals.review', { id: reviewing.id, decision, notes })
      toast.success(decision === 'revisada' ? 'Autorización confirmada' : 'Autorización marcada como rechazada')
      setReviewing(null)
      setNotes('')
      load()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <ClipboardCheck className="size-6 text-warning" />
          <CardTitle>Autorizaciones por revisar ({items.length})</CardTitle>
        </div>
        <CardDescription>Se dieron con PIN sin conexión al servidor. Confirme que fueron correctas.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          {(showAll ? items : items.slice(0, 8)).map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="w-36 shrink-0 tabular-nums text-muted-foreground">{formatLimaDateTime(a.approvedAt)}</span>
              <span className="shrink-0 font-medium">{a.actionLabel}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={`Autorizó ${a.approverName} · pidió ${a.requesterName}`}>
                autorizó {a.approverName} · pidió {a.requesterName}
              </span>
              <Button size="sm" variant="outline" className="shrink-0" onClick={() => setReviewing(a)}>
                Revisar
              </Button>
            </li>
          ))}
        </ul>
        {items.length > 8 && (
          <Button variant="link" size="sm" className="px-0" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Ver menos' : `Ver las ${items.length} autorizaciones`}
          </Button>
        )}
      </CardContent>

      <Dialog open={!!reviewing} onOpenChange={(o) => !o && !busy && setReviewing(null)}>
        <DialogContent>
          <DialogTitle>Revisar autorización</DialogTitle>
          <DialogDescription>
            {reviewing?.actionLabel} — autorizó {reviewing?.approverName} el{' '}
            {reviewing ? formatLimaDateTime(reviewing.approvedAt) : ''}.
          </DialogDescription>
          <Field label="Observación" htmlFor="review-notes">
            <Input id="review-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej.: verificado con el ticket" />
          </Field>
          <DialogFooter>
            <Button variant="destructive" disabled={busy} onClick={() => void decide('rechazada')}>
              Rechazar
            </Button>
            <Button disabled={busy} onClick={() => void decide('revisada')}>
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
