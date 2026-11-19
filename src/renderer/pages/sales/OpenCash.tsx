import { useState } from 'react'
import { toast } from 'sonner'
import type { CashSessionInfo } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { parsePriceInput } from '@/lib/format'
import { useCan } from '@/stores/session'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/input'

/** No se puede vender sin caja abierta: apertura con el monto inicial en efectivo. */
export function OpenCash({ onOpened }: { onOpened: (c: CashSessionInfo) => void }) {
  const canOpen = useCan('caja.operar')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)

  const open = async () => {
    const cents = parsePriceInput(amount || '0')
    if (cents === null) return toast.error('Monto inválido. Use punto decimal, por ejemplo 150.00')
    setBusy(true)
    try {
      onOpened(await call('cash.open', { openingCents: cents }))
      toast.success('Caja abierta')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>Abrir caja</CardTitle>
        <CardDescription>Para vender, primero abra su caja con el efectivo inicial (sencillo).</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {canOpen ? (
          <>
            <Field label="Efectivo inicial (S/)" htmlFor="cash-open">
              <Input id="cash-open" inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void open()} />
            </Field>
            <Button size="lg" disabled={busy} onClick={() => void open()}>
              Abrir caja
            </Button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Su usuario no puede abrir caja. Pida a un encargado que lo haga.</p>
        )}
      </CardContent>
    </Card>
  )
}
