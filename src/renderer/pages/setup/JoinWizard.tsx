import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ArrowLeft, Check, Cloud, Monitor, RefreshCw, Store } from 'lucide-react'
import type { JoinPreview } from '@shared/ipc/contract'
import { ApiError, call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useSession } from '@/stores/session'

/**
 * PC nueva en una farmacia que ya usa la nube: el administrador autoriza esta PC con su usuario,
 * se registra (recibe series propias) y descarga todos los datos.
 */
export function JoinWizard({ onBack, resuming }: { onBack: () => void; resuming: boolean }) {
  const load = useSession((s) => s.load)
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [preview, setPreview] = useState<JoinPreview | null>(null)
  const [branchId, setBranchId] = useState<string>('')
  const [name, setName] = useState('Caja 2')
  const [kind, setKind] = useState<'caja' | 'administracion'>('caja')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ step: string; done: number | null } | null>(null)

  useEffect(() => {
    if (!busy || !preview) return
    const id = window.setInterval(() => void call('setup.joinProgress').then(setProgress).catch(() => undefined), 1000)
    return () => window.clearInterval(id)
  }, [busy, preview])

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.fields) setErrors(e.fields)
    toast.error(errorMessage(e))
  }

  const check = async () => {
    setErrors({})
    setBusy(true)
    try {
      const p = await call('setup.joinPreview', { url, publishableKey: key, username, password })
      setPreview(p)
      setBranchId(p.defaultBranchId ?? '')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const join = async () => {
    setErrors({})
    setBusy(true)
    try {
      await call('setup.join', { url, publishableKey: key, username, password, terminalName: name, kind, branchId: branchId || null })
      toast.success('¡Listo! Esta PC ya tiene los datos de la farmacia. Ingrese con su usuario.')
      await load()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <div className="grid gap-6">
      <div className="flex items-center gap-3">
        <Cloud className="size-8 text-primary" />
        <div>
          <h1 className="text-2xl font-bold">Unirse a una farmacia existente</h1>
          <p className="text-sm text-muted-foreground">Para agregar esta computadora a una farmacia que ya usa FarmaSys con la nube.</p>
        </div>
      </div>
      {resuming && (
        <p className="rounded-md bg-warning/15 p-3 text-sm" role="status">
          La descarga anterior quedó a medias. Ingrese los mismos datos para continuar donde quedó.
        </p>
      )}

      {!preview ? (
        <section className="grid gap-4">
          <p className="text-sm">
            Pida estos datos al administrador. Los encuentra en la PC principal, en <strong>Configuración → Nube</strong>.
          </p>
          <Field label="Dirección del proyecto" htmlFor="join-url" error={errors['url']} help="Ej.: https://abcdefgh.supabase.co">
            <Input id="join-url" value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Clave pública" htmlFor="join-key" error={errors['publishableKey']} help="Empieza con sb_publishable_">
            <Input id="join-key" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Usuario administrador" htmlFor="join-user" error={errors['username']}>
              <Input id="join-user" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
            </Field>
            <Field label="Contraseña" htmlFor="join-pass" error={errors['password']}>
              <Input id="join-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
          </div>
          <Nav onBack={onBack} disabled={busy}>
            <Button onClick={() => void check()} disabled={busy || !url || !key || !username || !password}>
              {busy ? 'Verificando…' : 'Siguiente'}
            </Button>
          </Nav>
        </section>
      ) : (
        <section className="grid gap-4">
          <p className="text-sm">
            Farmacia: <strong>{preview.pharmacyName ?? 'sin nombre'}</strong>
          </p>
          {preview.branches.length > 1 && (
            <Field label="Sucursal de esta PC" htmlFor="join-branch">
              <NativeSelect id="join-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} disabled={busy}>
                {preview.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <Field label="Nombre de esta PC" htmlFor="join-name" error={errors['terminalName']} help="Aparece en los comprobantes y en el historial de caja.">
            <Input id="join-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} disabled={busy} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Uso de esta PC">
            <Choice active={kind === 'caja'} onClick={() => setKind('caja')} icon={Monitor} title="PC de caja" disabled={busy}>
              Para vender. No descarga costos, compras ni auditoría.
            </Choice>
            <Choice active={kind === 'administracion'} onClick={() => setKind('administracion')} icon={Store} title="PC de administración" disabled={busy}>
              Descarga todo, incluidos costos y compras.
            </Choice>
          </div>
          {busy && (
            <p className="flex items-center gap-2 text-sm" role="status" aria-live="polite">
              <RefreshCw className="size-4 animate-spin" />
              {progress?.step ?? 'Conectando…'}
              {progress?.done ? ` (${progress.done.toLocaleString('es-PE')} registros)` : ''}
              <span className="text-muted-foreground">No cierre el programa.</span>
            </p>
          )}
          <Nav onBack={() => setPreview(null)} disabled={busy}>
            <Button onClick={() => void join()} disabled={busy || !name.trim()}>
              <Check /> {busy ? 'Descargando…' : 'Unir esta PC'}
            </Button>
          </Nav>
        </section>
      )}
    </div>
  )
}

function Nav({ onBack, disabled, children }: { onBack: () => void; disabled: boolean; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-t border-border pt-5">
      <Button variant="outline" onClick={onBack} disabled={disabled}>
        <ArrowLeft /> Atrás
      </Button>
      {children}
    </div>
  )
}

function Choice(props: { active: boolean; onClick: () => void; icon: typeof Monitor; title: string; disabled: boolean; children: React.ReactNode }) {
  const Icon = props.icon
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.active}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cn(
        'flex flex-col items-start gap-1 rounded-lg border-2 bg-card p-4 text-left transition-colors hover:bg-muted disabled:opacity-60',
        props.active ? 'border-primary' : 'border-border'
      )}
    >
      <Icon className={cn('size-6', props.active ? 'text-primary' : 'text-muted-foreground')} />
      <span className="font-semibold">{props.title}</span>
      <span className="text-sm text-muted-foreground">{props.children}</span>
    </button>
  )
}
