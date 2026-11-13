import { useState, type FormEvent } from 'react'
import { Eye, EyeOff, Info, LogIn, Pill } from 'lucide-react'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { useSession } from '@/stores/session'

const END_REASONS: Record<string, string> = {
  inactividad: 'Su sesión se cerró por inactividad. Vuelva a ingresar.',
  desactivado: 'Su usuario ya no está disponible. Consulte al administrador.',
  bloqueado: 'Su usuario se bloqueó por intentos fallidos de contraseña. Espere o pida al administrador que lo desbloquee.'
}

export default function LoginPage() {
  const demo = useSession((s) => s.demo)
  const reason = useSession((s) => s.lastEndReason)
  const setSession = useSession((s) => s.setSession)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('Ingrese su usuario y contraseña.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      setSession(await call('auth.login', { username, password }))
    } catch (err) {
      setError(errorMessage(err))
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-screen="login" className="flex h-screen items-start justify-center overflow-y-auto bg-background p-6">
      <div className="my-auto w-full max-w-md">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <Pill className="size-9" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight">FarmaSys</h1>
          <p className="text-muted-foreground">Ingrese con su usuario para empezar</p>
        </div>

        <form onSubmit={(e) => void submit(e)} className="grid gap-5 rounded-lg border border-border bg-card p-6 shadow-card" noValidate>
          {reason && END_REASONS[reason] && !error && (
            <p className="rounded-md bg-warning/15 px-3 py-2 text-sm" role="status">
              {END_REASONS[reason]}
            </p>
          )}
          <Field label="Usuario" htmlFor="login-user">
            <Input
              id="login-user"
              autoFocus
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="h-12 text-lg"
            />
          </Field>
          <Field label="Contraseña" htmlFor="login-pass">
            <div className="relative">
              <Input
                id="login-pass"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-12 pr-12 text-lg"
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                className="absolute right-1 top-1 flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                {show ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
              </button>
            </div>
          </Field>
          {error && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" disabled={busy} className="w-full">
            <LogIn /> {busy ? 'Verificando…' : 'Ingresar'}
          </Button>
        </form>

        {demo && (
          <div className="mt-5 flex gap-3 rounded-lg border border-border bg-card p-4 text-sm">
            <Info className="mt-0.5 size-5 shrink-0 text-primary" />
            <div>
              <p className="font-medium">Datos de prueba cargados</p>
              <p className="text-muted-foreground">
                Usuarios: <code>demo.admin</code>, <code>demo.qf</code>, <code>demo.cajero</code>, <code>demo.almacen</code>.
                Contraseña: <code>demo1234</code>. PIN de supervisor (admin y QF): <code>1234</code>.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
