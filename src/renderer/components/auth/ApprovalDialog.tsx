import { useEffect, useState, type FormEvent } from 'react'
import { create } from 'zustand'
import { ShieldCheck } from 'lucide-react'
import { APPROVAL_ACTIONS, type ApprovalAction } from '@shared/auth'
import type { ApprovalGranted, Approver, InputOf } from '@shared/ipc/contract'

/** Contenido aprobado: solo datos JSON simples (se sella con un hash). */
export type ApprovalPayload = InputOf<'approvals.request'>['payload']
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, NativeSelect } from '@/components/ui/input'
import { PinInput } from './PinInput'

interface Pending {
  action: ApprovalAction
  payload: ApprovalPayload
  detail?: string | undefined
  resolve: (r: ApprovalGranted | null) => void
}

const useApprovalStore = create<{ pending: Pending | null }>(() => ({ pending: null }))

/**
 * Pide la autorización de un supervisor con su PIN. Devuelve la aprobación (para enviarla
 * junto con la operación) o null si se canceló. El contenido aprobado queda sellado con un hash.
 */
export function requestApproval(action: ApprovalAction, payload: ApprovalPayload, detail?: string): Promise<ApprovalGranted | null> {
  return new Promise((resolve) => {
    useApprovalStore.getState().pending?.resolve(null)
    useApprovalStore.setState({ pending: { action, payload, detail, resolve } })
  })
}

export function ApprovalHost() {
  const pending = useApprovalStore((s) => s.pending)
  const [approvers, setApprovers] = useState<Approver[] | null>(null)
  const [approverId, setApproverId] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!pending) return
    setApprovers(null)
    setPin('')
    setError(null)
    call('approvals.approvers', { action: pending.action })
      .then((list) => {
        setApprovers(list)
        setApproverId(list[0]?.id ?? '')
      })
      .catch((e) => setError(errorMessage(e)))
  }, [pending])

  const close = (result: ApprovalGranted | null) => {
    pending?.resolve(result)
    useApprovalStore.setState({ pending: null })
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!pending || !approverId || pin.length < 4) return
    setBusy(true)
    setError(null)
    try {
      close(await call('approvals.request', { action: pending.action, payload: pending.payload, approverId, pin }))
    } catch (err) {
      setError(errorMessage(err))
      setPin('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!pending} onOpenChange={(open) => !open && close(null)}>
      <DialogContent>
        <div className="flex items-center gap-3">
          <ShieldCheck className="size-8 text-primary" />
          <DialogTitle>Autorización requerida</DialogTitle>
        </div>
        <DialogDescription>
          {pending ? APPROVAL_ACTIONS[pending.action].label : ''}
          {pending?.detail ? ` — ${pending.detail}` : ''}. Un supervisor debe ingresar su PIN.
        </DialogDescription>
        {approvers && approvers.length === 0 ? (
          <p className="rounded-md bg-warning/15 px-3 py-2 text-sm">
            Ningún usuario con PIN puede autorizar esta acción. El administrador debe asignar un PIN en Configuración → Usuarios.
          </p>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="grid gap-4">
            <Field label="Supervisor" htmlFor="approval-approver">
              <NativeSelect id="approval-approver" value={approverId} onChange={(e) => setApproverId(e.target.value)} disabled={!approvers}>
                {approvers?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.fullName} — {a.roleLabel}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="PIN" htmlFor="approval-pin">
              <PinInput id="approval-pin" autoFocus value={pin} onChange={setPin} />
            </Field>
            {error && (
              <p role="alert" className="text-sm font-medium text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => close(null)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={busy || pin.length < 4 || !approverId}>
                {busy ? 'Verificando…' : 'Autorizar'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
