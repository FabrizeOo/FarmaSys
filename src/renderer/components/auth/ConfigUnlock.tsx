import { useState, type FormEvent } from 'react'
import { Lock } from 'lucide-react'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field } from '@/components/ui/input'
import { useSession } from '@/stores/session'
import { PinInput } from './PinInput'

/** Tarjeta para entrar al modo configuración con el PIN propio. */
export function ConfigUnlock() {
  const setSession = useSession((s) => s.setSession)
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setSession(await call('config.unlock', { pin }))
    } catch (err) {
      setError(errorMessage(err))
      setPin('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <Lock className="size-6 text-primary" />
          <CardTitle>Modo configuración protegido</CardTitle>
        </div>
        <CardDescription>
          Usuarios, permisos, seguridad, datos de prueba y auditoría. Ingrese su PIN de supervisor para continuar.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-3">
          <Field label="Su PIN" htmlFor="config-pin" className="w-48">
            <PinInput id="config-pin" value={pin} onChange={setPin} />
          </Field>
          <Button type="submit" size="lg" disabled={busy || pin.length < 4}>
            {busy ? 'Verificando…' : 'Entrar'}
          </Button>
        </form>
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
