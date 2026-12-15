import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { SUNAT_MODES, type SunatConfig, type SunatMode } from '@shared/einvoice'
import { call, errorMessage } from '@/lib/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input, NativeSelect } from '@/components/ui/input'

/** Conexión con SUNAT (SEE del contribuyente, sin PSE/OSE de pago) e impresora de tickets. */
export function SunatSection() {
  const [review, setReview] = useState<import('@shared/sales').SeriesReview | null>(null)
  const [numbers, setNumbers] = useState<Record<string, string>>({})
  const [cfg, setCfg] = useState<SunatConfig | null>(null)
  const [mode, setMode] = useState<SunatMode>('simulado')
  const [solUser, setSolUser] = useState('')
  const [solPassword, setSolPassword] = useState('')
  const [certPassword, setCertPassword] = useState('')
  const [days, setDays] = useState('3')
  const [printers, setPrinters] = useState<{ name: string; isDefault: boolean }[]>([])
  const [printer, setPrinter] = useState('')
  const [busy, setBusy] = useState(false)

  const apply = (c: SunatConfig) => {
    setCfg(c)
    setMode(c.mode)
    setSolUser(c.solUser ?? '')
    setDays(String(c.deadlineDays))
    setSolPassword('')
    setCertPassword('')
  }
  useEffect(() => {
    call('einvoice.seriesReview').then(r => { setReview(r); setNumbers(Object.fromEntries(r.series.map(s => [s.id, String(Math.max(s.nextNumber, s.lastNumber + 1))]))) }).catch(e => toast.error(errorMessage(e)))
    call('einvoice.config').then(apply).catch((e) => toast.error(errorMessage(e)))
    call('printing.config')
      .then((p) => {
        setPrinters(p.printers)
        setPrinter(p.selected ?? '')
      })
      .catch(() => undefined)
  }, [])

  const save = async () => {
    setBusy(true)
    try {
      apply(await call('einvoice.saveConfig', { mode, solUser: solUser || null, solPassword: solPassword || null, certificatePassword: certPassword || null, deadlineDays: Number(days) || 3 }))
      await call('printing.save', { printer: printer || null })
      toast.success('Configuración guardada')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const loadCert = async () => {
    try {
      apply(await call('einvoice.loadCertificate'))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  if (!cfg) return null
  return (
    <div className="grid gap-5">
      {review?.required && <Card>
        <CardHeader><CardTitle>Verificar series después de restaurar</CardTitle>
          <CardDescription>La emisión de boletas, facturas y notas de crédito está bloqueada. Compruebe el Último número utilizado en SUNAT y en las otras computadoras, y confirme el siguiente de cada serie.</CardDescription></CardHeader>
        <CardContent className="grid gap-3">
          {review.series.map(s => <Field key={s.id} label={`${s.docType}: ${s.series}. Último número conocido: ${s.lastNumber} (${s.lastIssuedAt ?? 'sin ventas'})`} htmlFor={`series-${s.id}`}>
            <Input id={`series-${s.id}`} type="number" min={s.lastNumber + 1} value={numbers[s.id] ?? ''} onChange={e => setNumbers(v => ({ ...v, [s.id]: e.target.value }))} />
          </Field>)}
          <Button disabled={busy} onClick={async () => {
            setBusy(true)
            try {
              setReview(await call('einvoice.confirmSeries', { series: review.series.map(s => ({ id: s.id, nextNumber: Number(numbers[s.id]) })) }))
              toast.success('Series confirmadas. Emisión habilitada.')
            } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
          }}>Confirmar todos los siguientes números</Button>
        </CardContent>
      </Card>}
      <Card>
        <CardHeader>
          <CardTitle>Conexión con SUNAT</CardTitle>
          <CardDescription>
            Envío directo a SUNAT (Sistema de Emisión Electrónica del contribuyente), sin pagar a un proveedor. Necesita un usuario secundario SOL con
            permisos de emisión y, para producción, un certificado digital. Las claves se guardan cifradas solo en esta PC.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Modo de emisión" htmlFor="su-mode" className="sm:col-span-2">
            <NativeSelect id="su-mode" value={mode} onChange={(e) => setMode(e.target.value as SunatMode)}>
              {Object.entries(SUNAT_MODES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {mode !== 'simulado' && !cfg.sunatAvailable && (
            <p role="status" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm sm:col-span-2">
              El envío real a SUNAT se activa en una próxima actualización. Puede dejar todo configurado: los comprobantes quedan guardados como
              pendientes y se enviarán automáticamente cuando esté disponible.
            </p>
          )}
          <Field label="RUC de la farmacia" htmlFor="su-ruc">
            <Input id="su-ruc" value={cfg.ruc} disabled />
          </Field>
          <Field label="Usuario secundario SOL" htmlFor="su-user" help="Créelo en SUNAT Operaciones en Línea con perfil de emisión electrónica.">
            <Input id="su-user" value={solUser} onChange={(e) => setSolUser(e.target.value.toUpperCase())} autoComplete="off" />
          </Field>
          <Field label="Clave SOL" htmlFor="su-pass" help={cfg.hasSolPassword ? 'Ya hay una clave guardada. Escriba otra solo para cambiarla.' : undefined}>
            <Input id="su-pass" type="password" value={solPassword} onChange={(e) => setSolPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="Días para enviar cada comprobante" htmlFor="su-days" help="Plazo de envío a SUNAT (por defecto 3). Valide con su contador.">
            <Input id="su-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <div className="grid gap-2 sm:col-span-2">
            <p className="text-sm font-medium">Certificado digital (.pfx)</p>
            <div className="flex flex-wrap items-center gap-3">
              {cfg.certificateName ? <Badge variant="success">{cfg.certificateName}</Badge> : <Badge variant="muted">Sin certificado</Badge>}
              <Button variant="outline" onClick={() => void loadCert()}>
                {cfg.certificateName ? 'Cambiar certificado' : 'Cargar certificado'}
              </Button>
            </div>
          </div>
          <Field label="Clave del certificado" htmlFor="su-cert" help={cfg.hasCertificatePassword ? 'Ya hay una clave guardada.' : undefined}>
            <Input id="su-cert" type="password" value={certPassword} onChange={(e) => setCertPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Impresora de tickets</CardTitle>
          <CardDescription>Impresora térmica de 80 mm instalada en Windows. Si no elige una, se mostrará el cuadro de impresión.</CardDescription>
        </CardHeader>
        <CardContent>
          <Field label="Impresora" htmlFor="su-printer">
            <NativeSelect id="su-printer" value={printer} onChange={(e) => setPrinter(e.target.value)}>
              <option value="">Preguntar cada vez</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                  {p.isDefault ? ' (predeterminada)' : ''}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </CardContent>
      </Card>
      <Button size="lg" className="justify-self-start" disabled={busy} onClick={() => void save()}>
        Guardar
      </Button>
      <DocLookupCard />
    </div>
  )
}

/** Token del servicio de consulta DNI (RENIEC) / RUC (SUNAT): se guarda cifrado en esta PC. */
function DocLookupCard() {
  const [hasToken, setHasToken] = useState<boolean | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    call('doclookup.config').then((c) => setHasToken(c.hasToken)).catch((e) => toast.error(errorMessage(e)))
  }, [])
  const save = async (value: string | null) => {
    setBusy(true)
    try {
      const c = await call('doclookup.saveConfig', { token: value })
      setHasToken(c.hasToken)
      setToken('')
      toast.success(value ? 'Token guardado. La consulta de DNI/RUC está activa.' : 'Token eliminado.')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Consulta de DNI y RUC {hasToken !== null && <Badge variant={hasToken ? 'success' : 'muted'}>{hasToken ? 'Activa' : 'Sin configurar'}</Badge>}
        </CardTitle>
        <CardDescription>
          Al escribir un DNI o RUC en la venta se completan el nombre y la dirección del cliente (servicio apiperu.dev). Requiere internet; sin conexión se escriben a mano.
          El token se guarda cifrado solo en esta computadora.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <Field label={hasToken ? 'Nuevo token (deje vacío para conservar el actual)' : 'Token (Bearer)'} htmlFor="dl-token">
          <Input id="dl-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <Button disabled={busy || token.trim().length < 20} onClick={() => void save(token.trim())}>
          Guardar token
        </Button>
        {hasToken && (
          <Button variant="outline" disabled={busy} onClick={() => window.confirm('¿Quitar el token? La consulta de DNI/RUC dejará de funcionar.') && void save(null)}>
            Quitar
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
