import { useState } from 'react'
import { limaDate } from '@shared/dates'
import {
  SALE_PAYMENT_METHODS,
  controlledApprovalPayload,
  discountApprovalPayload,
  prescriptionInputSchema,
  type CartPreview,
  type PrescriptionInput,
  type SaleDetail,
  type SaleInput,
  type SalePaymentMethod
} from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { centsToInput, formatMoney, parsePriceInput } from '@/lib/format'
import { sessionGuard } from '@/stores/session'
import { useCart } from '@/stores/cart'
import { requestApproval } from '@/components/auth/ApprovalDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'

interface PayRow {
  method: SalePaymentMethod
  amount: string
  reference: string
}

const EMPTY_RX: PrescriptionInput = {
  doctorName: '',
  doctorCmp: '',
  patientName: '',
  patientDocNumber: null,
  prescriptionDate: limaDate(),
  specialPrescriptionNumber: null,
  notes: null
}

export function PaymentDialog({ preview, onClose, onDone }: { preview: CartPreview; onClose: () => void; onDone: (sale: SaleDetail) => void }) {
  const cart = useCart()
  const total = preview.totalCents
  const [rows, setRows] = useState<PayRow[]>([{ method: 'efectivo', amount: centsToInput(total), reference: '' }])
  const [received, setReceived] = useState('')
  const [rx, setRx] = useState<PrescriptionInput>(cart.prescription ?? EMPTY_RX)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const amounts = rows.map((r) => parsePriceInput(r.amount))
  const sum = amounts.reduce<number>((s, a) => s + (a ?? 0), 0)
  const cashAmount = rows.reduce((s, r, i) => s + (r.method === 'efectivo' ? (amounts[i] ?? 0) : 0), 0)
  const receivedCents = received.trim() ? parsePriceInput(received) : cashAmount
  const change = receivedCents !== null && receivedCents >= cashAmount ? receivedCents - cashAmount : null
  const setRow = (i: number, patch: Partial<PayRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const setRxField = <K extends keyof PrescriptionInput>(k: K, v: PrescriptionInput[K]) => setRx((p) => ({ ...p, [k]: v }))

  const confirm = async () => {
    const current = sessionGuard()
    setError(null)
    if (amounts.some((a) => a === null || a <= 0)) return setError('Revise los montos de pago.')
    if (rows.filter((r) => r.method === 'efectivo').length > 1) return setError('Registre el efectivo en una sola línea de pago.')
    if (sum !== total) return setError(`Los pagos suman ${formatMoney(sum)} y el total es ${formatMoney(total)}.`)
    if (cashAmount > 0 && (receivedCents === null || receivedCents < cashAmount)) return setError('El efectivo recibido no alcanza.')
    const lines = cart.lines.map((l) => ({ productId: l.productId, unitId: l.unitId, qtyUnits: l.qty, lineDiscountCents: l.discountCents }))
    let prescription: PrescriptionInput | null = null
    if (preview.needsPrescription) {
      const parsed = prescriptionInputSchema.safeParse(rx)
      if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Complete los datos de la receta.')
      if (preview.needsControlledApproval && !parsed.data.specialPrescriptionNumber) return setError('Ingrese el N.° de receta especial (producto controlado).')
      prescription = parsed.data
      cart.setPrescription(prescription)
    }

    // Autorizaciones con PIN, selladas al contenido exacto de la venta.
    let discountApprovalId: string | null = null
    if (preview.needsDiscountApproval) {
      const a = await requestApproval('venta.descuento', discountApprovalPayload({ lines, globalDiscountCents: cart.globalDiscountCents }), `Descuento de ${formatMoney(preview.discountCents)}`)
      if (!current() || !a) return
      discountApprovalId = a.approvalId
    }
    let controlledApprovalId: string | null = null
    if (preview.needsControlledApproval) {
      const a = await requestApproval('venta.controlado', controlledApprovalPayload({ lines, prescription }, preview.controlledProductIds), 'Venta de producto controlado')
      if (!current() || !a) return
      controlledApprovalId = a.approvalId
    }

    if (!current()) return
    const hasSavedCustomer = !!cart.customer?.id
    const input: SaleInput = {
      opId: cart.opId,
      docType: cart.docType,
      customerId: hasSavedCustomer ? cart.customer!.id : null,
      customer: !hasSavedCustomer && cart.customer ? { docType: cart.customer.docType, docNumber: cart.customer.docNumber, name: cart.customer.name, address: cart.customer.address, phone: cart.customer.phone, email: cart.customer.email } : null,
      lines,
      globalDiscountCents: cart.globalDiscountCents,
      payments: rows.map((r, i) => ({
        method: r.method,
        amountCents: amounts[i]!,
        receivedCents: r.method === 'efectivo' ? receivedCents : null,
        reference: r.reference.trim() || null
      })),
      prescription,
      discountApprovalId,
      controlledApprovalId
    }
    setBusy(true)
    try {
      const sale = await call('sales.register', input)
      if (current()) onDone(sale)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>Cobrar {formatMoney(total)}</DialogTitle>
        <DialogDescription>Puede combinar varios medios de pago. El vuelto se calcula solo sobre el efectivo.</DialogDescription>
        <div className="grid max-h-[65vh] gap-4 overflow-auto pr-1">
          {preview.needsPrescription && (
            <fieldset className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
              <legend className="px-1 font-medium">{preview.needsControlledApproval ? 'Receta especial (producto controlado)' : 'Receta médica'}</legend>
              <Field label="Médico" htmlFor="rx-doc">
                <Input id="rx-doc" value={rx.doctorName} onChange={(e) => setRxField('doctorName', e.target.value)} />
              </Field>
              <Field label="CMP" htmlFor="rx-cmp">
                <Input id="rx-cmp" inputMode="numeric" value={rx.doctorCmp} onChange={(e) => setRxField('doctorCmp', e.target.value.replace(/\D/g, ''))} />
              </Field>
              <Field label="Paciente" htmlFor="rx-pat">
                <Input id="rx-pat" value={rx.patientName} onChange={(e) => setRxField('patientName', e.target.value)} />
              </Field>
              <Field label="Fecha de la receta" htmlFor="rx-date">
                <Input id="rx-date" type="date" max={limaDate()} value={rx.prescriptionDate} onChange={(e) => setRxField('prescriptionDate', e.target.value)} />
              </Field>
              {preview.needsControlledApproval && (
                <Field label="N.° de receta especial" htmlFor="rx-special">
                  <Input id="rx-special" value={rx.specialPrescriptionNumber ?? ''} onChange={(e) => setRxField('specialPrescriptionNumber', e.target.value || null)} />
                </Field>
              )}
              <Field label="DNI del paciente (opcional)" htmlFor="rx-dni">
                <Input id="rx-dni" value={rx.patientDocNumber ?? ''} onChange={(e) => setRxField('patientDocNumber', e.target.value || null)} />
              </Field>
            </fieldset>
          )}

          <div className="grid gap-2">
            {rows.map((r, i) => (
              <div key={i} className="grid grid-cols-[10rem_1fr_1fr_auto] items-end gap-2">
                <Field label="Medio" htmlFor={`pay-m-${i}`}>
                  <NativeSelect id={`pay-m-${i}`} value={r.method} onChange={(e) => setRow(i, { method: e.target.value as SalePaymentMethod })}>
                    {Object.entries(SALE_PAYMENT_METHODS).map(([k, v]) => (
                      <option key={k} value={k} disabled={k === 'efectivo' && r.method !== 'efectivo' && rows.some((x) => x.method === 'efectivo')}>
                        {v}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label="Monto (S/)" htmlFor={`pay-a-${i}`}>
                  <Input id={`pay-a-${i}`} inputMode="decimal" value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} />
                </Field>
                <Field label={r.method === 'efectivo' ? '—' : 'N.° de operación'} htmlFor={`pay-r-${i}`}>
                  <Input id={`pay-r-${i}`} disabled={r.method === 'efectivo'} value={r.reference} onChange={(e) => setRow(i, { reference: e.target.value })} />
                </Field>
                <Button variant="ghost" disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  Quitar
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              className="justify-self-start"
              disabled={rows.length >= 4}
              onClick={() => setRows((rs) => [...rs, { method: 'yape', amount: centsToInput(Math.max(total - sum, 0)), reference: '' }])}
            >
              Agregar otro medio de pago
            </Button>
          </div>

          {cashAmount > 0 && (
            <div className="grid grid-cols-2 items-end gap-3">
              <Field label="Efectivo recibido (S/)" htmlFor="pay-received">
                <Input id="pay-received" autoFocus inputMode="decimal" placeholder={centsToInput(cashAmount)} value={received} onChange={(e) => setReceived(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void confirm()} />
              </Field>
              <p className="pb-2 text-2xl font-bold">Vuelto: {change === null ? '—' : formatMoney(change)}</p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Volver
          </Button>
          <Button size="lg" disabled={busy} onClick={() => void confirm()}>
            Confirmar venta
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
