import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Cloud, CloudOff, Link2, RefreshCw, ShieldAlert } from 'lucide-react'
import type { CloudStatus } from '@shared/ipc/contract'
import { formatLimaDateTime } from '@shared/dates'
import { ApiError, call, errorMessage, subscribe } from '@/lib/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/input'

/** Configuración → Nube: conectar esta PC a Supabase (primera PC) y ver el estado de la sincronización. */
export function CloudSection() {
  const [status, setStatus] = useState<CloudStatus | null>(null)
  const load = useCallback(() => call('cloud.status').then(setStatus).catch((e) => toast.error(errorMessage(e))), [])

  useEffect(() => {
    void load()
    const off = subscribe('sync.status', () => void load())
    return off
  }, [load])

  // Mientras conecta, muestra el avance.
  useEffect(() => {
    if (!status?.connecting) return
    const id = window.setInterval(() => void load(), 1000)
    return () => window.clearInterval(id)
  }, [status?.connecting, load])

  if (!status) return null
  return status.connected ? <Connected status={status} onChange={setStatus} /> : <ConnectForm status={status} onDone={setStatus} reload={load} />
}

function Connected({ status, onChange }: { status: CloudStatus; onChange: (s: CloudStatus) => void }) {
  const [busy, setBusy] = useState(false)
  const syncNow = async () => {
    setBusy(true)
    try {
      const st = await call('cloud.syncNow')
      onChange(st)
      if (st.sync.state === 'atencion') toast.warning('Sincronizado, pero hay avisos que revisar en esta pantalla.')
      else toast.success('Sincronización completa')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const offline = status.sync.state === 'sin_conexion'
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {offline ? <CloudOff className="size-5 text-destructive" /> : <Cloud className="size-5 text-success" />}
            Conectada a la nube
          </CardTitle>
          <CardDescription>
            Esta PC comparte sus datos con las demás computadoras de la farmacia y los respalda en la nube. Si se corta el internet, puede seguir
            vendiendo: los cambios se envían solos al volver la conexión.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <Item label="Estado">
              <Badge variant={offline ? 'destructive' : status.pending > 0 || status.sync.state === 'atencion' ? 'warning' : 'success'}>
                {offline ? 'Sin conexión' : status.pending > 0 ? `Pendiente (${status.pending})` : status.sync.state === 'atencion' ? 'Revisar avisos' : 'Sincronizado'}
              </Badge>
            </Item>
            <Item label="Última sincronización">{status.sync.lastSyncAt ? formatLimaDateTime(status.sync.lastSyncAt) : 'Todavía no'}</Item>
            <Item label="Nombre de esta PC">{status.terminalName ?? '—'}</Item>
            <Item label="Qué descarga">{status.scopes.includes('costos') ? 'Todo (PC de administración)' : 'Datos generales (PC de caja)'}</Item>
            <Item label="Proyecto">
              <span className="break-all">{status.url}</span>
            </Item>
          </dl>
          {status.lastError && (
            <p className="rounded-md bg-muted p-3 text-sm" role="status">
              {status.lastError}
            </p>
          )}
          {status.rejected > 0 && (
            <p className="flex gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
              <ShieldAlert className="size-4 shrink-0" />
              {status.rejected} cambio(s) fueron rechazados por la nube. Quedaron guardados en esta PC; comuníquese con soporte para revisarlos.
            </p>
          )}
          {status.lostAccounts.length > 0 && (
            <p className="flex gap-2 rounded-md bg-warning/15 p-3 text-sm" role="alert">
              <ShieldAlert className="size-4 shrink-0" />
              El cambio de contraseña de {status.lostAccounts.join(', ')} no llegó a la nube (se cerró el programa o la contraseña anterior no
              coincidía). Restablezca su contraseña en Configuración → Usuarios para que pueda ingresar en otras PCs.
            </p>
          )}
          {status.accountProblem && status.lostAccounts.length === 0 && <p className="text-sm text-muted-foreground">{status.accountProblem}</p>}
          {status.stuck > 0 && (
            <p className="text-sm text-destructive">{status.stuck} dato(s) descargados no se pudieron guardar tras varios intentos. Comuníquese con soporte.</p>
          )}
          {status.inbox > status.stuck && (
            <p className="text-sm text-muted-foreground">{status.inbox - status.stuck} dato(s) descargados esperan a otros para completarse; se reintentan solos.</p>
          )}
          {!status.onlineUser && (
            <p className="text-sm text-muted-foreground">
              Usted ingresó sin internet. Los cambios de usuarios, roles y PIN se envían a la nube recién cuando un administrador vuelva a
              ingresar con internet.
            </p>
          )}
          {status.pendingAccounts > 0 && (
            <p className="text-sm text-muted-foreground">
              {status.pendingAccounts} usuario(s) esperan que se active su ingreso en otras PCs (necesita internet).
            </p>
          )}
          <div>
            <Button size="lg" onClick={() => void syncNow()} disabled={busy}>
              <RefreshCw className={busy ? 'animate-spin' : undefined} /> {busy ? 'Sincronizando…' : 'Sincronizar ahora'}
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Agregar otra computadora</CardTitle>
          <CardDescription>
            En la PC nueva, instale FarmaSys y en la primera pantalla elija <strong>“Unirse a una farmacia existente”</strong>. Necesitará la
            dirección y la clave pública del proyecto (las mismas de arriba) y el usuario y contraseña de un administrador.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  )
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  )
}

function ConnectForm({ status, onDone, reload }: { status: CloudStatus; onDone: (s: CloudStatus) => void; reload: () => Promise<unknown> }) {
  const [url, setUrl] = useState(status.url ?? '')
  const [key, setKey] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<'probe' | 'connect' | null>(null)
  const [probed, setProbed] = useState(false)

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.fields) setErrors(e.fields)
    toast.error(errorMessage(e))
  }

  const probe = async () => {
    setErrors({})
    setBusy('probe')
    try {
      await call('cloud.probe', { url, publishableKey: key })
      setProbed(true)
      toast.success('El proyecto de Supabase responde correctamente')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(null)
    }
  }

  const connect = async () => {
    setErrors({})
    setBusy('connect')
    const poll = window.setInterval(() => void reload(), 1000)
    try {
      onDone(await call('cloud.connect', { url, publishableKey: key, bootstrapCode: code, password }))
      toast.success('¡Listo! Esta PC quedó conectada a la nube.')
    } catch (e) {
      fail(e)
      void reload()
    } finally {
      window.clearInterval(poll)
      setBusy(null)
      setPassword('')
    }
  }

  const working = busy === 'connect' || status.connecting
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Link2 className="size-5" /> Conectar a la nube
        </CardTitle>
        <CardDescription>
          Opcional. Sirve para tener varias computadoras con los mismos datos y un respaldo en internet. Sin nube, esta PC funciona
          completa igual que ahora. Siga la guía GUIA_SUPABASE.md para crear el proyecto.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {status.resumable && (
          <p className="rounded-md bg-warning/15 p-3 text-sm" role="status">
            La conexión anterior quedó a medias. Ingrese los mismos datos y presione “Conectar” para continuar donde quedó.
          </p>
        )}
        <Field label="Dirección del proyecto (Project URL)" htmlFor="cloud-url" error={errors['url']} help="Ej.: https://abcdefgh.supabase.co">
          <Input id="cloud-url" value={url} onChange={(e) => (setUrl(e.target.value), setProbed(false))} autoComplete="off" disabled={working} />
        </Field>
        <Field label="Clave pública (publishable key)" htmlFor="cloud-key" error={errors['publishableKey']} help="Empieza con sb_publishable_. Nunca use la clave secreta aquí.">
          <Input id="cloud-key" value={key} onChange={(e) => (setKey(e.target.value), setProbed(false))} autoComplete="off" disabled={working} />
        </Field>
        <div>
          <Button variant="outline" onClick={() => void probe()} disabled={busy !== null || working || !url || !key}>
            {busy === 'probe' ? 'Probando…' : probed ? 'Conexión verificada ✓' : 'Probar conexión'}
          </Button>
        </div>
        <Field label="Código de arranque" htmlFor="cloud-code" error={errors['bootstrapCode']} help="El código de un solo uso que se cargó en Supabase (GUIA_SUPABASE.md §4).">
          <Input id="cloud-code" type="password" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" disabled={working} />
        </Field>
        <Field
          label="Su contraseña"
          htmlFor="cloud-password"
          error={errors['password']}
          help="La misma con la que ingresa a FarmaSys. Será también su contraseña para entrar desde otras PCs."
        >
          <Input id="cloud-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" disabled={working} />
        </Field>
        {working && (
          <p className="flex items-center gap-2 text-sm" role="status" aria-live="polite">
            <RefreshCw className="size-4 animate-spin" />
            {status.progress?.step ?? 'Conectando…'}
            {status.progress?.done ? ` (${status.progress.done.toLocaleString('es-PE')} registros)` : ''}
            <span className="text-muted-foreground">No cierre el programa. Puede tardar unos minutos.</span>
          </p>
        )}
        <div>
          <Button size="lg" onClick={() => void connect()} disabled={busy !== null || working || !url || !key || !code || !password}>
            <Cloud /> {working ? 'Conectando…' : 'Conectar esta PC a la nube'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
