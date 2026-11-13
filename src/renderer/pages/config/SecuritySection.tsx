import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/input'

export function SecuritySection() {
  const [inactivity, setInactivity] = useState('')
  const [lockout, setLockout] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    call('security.get')
      .then((s) => {
        setInactivity(String(s.inactivityMinutes))
        setLockout(String(s.lockoutMinutes))
      })
      .catch((e) => toast.error(errorMessage(e)))
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      await call('security.update', { inactivityMinutes: Number(inactivity), lockoutMinutes: Number(lockout) })
      toast.success('Seguridad actualizada')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Seguridad</CardTitle>
        <CardDescription>Tras 5 intentos fallidos de contraseña o PIN el usuario se bloquea temporalmente.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Cerrar sesión tras inactividad (minutos)"
          htmlFor="sec-inactivity"
          help="0 = nunca. Recomendado: 15."
        >
          <Input id="sec-inactivity" inputMode="numeric" value={inactivity} onChange={(e) => setInactivity(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Duración del bloqueo (minutos)" htmlFor="sec-lockout" help="El administrador puede desbloquear antes.">
          <Input id="sec-lockout" inputMode="numeric" value={lockout} onChange={(e) => setLockout(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <div className="sm:col-span-2">
          <Button onClick={() => void save()} disabled={saving || inactivity === '' || lockout === ''}>
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
