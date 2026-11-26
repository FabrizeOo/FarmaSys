import { useEffect, useState, type ReactNode } from 'react'
import { Controller, useForm, type FieldPath } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, Building2, Check, Cloud, FlaskConical, HardDrive, Pill, Receipt, ShieldCheck } from 'lucide-react'
import { setupInputSchema } from '@shared/setup'
import { ApiError, call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useSession } from '@/stores/session'
import { JoinWizard } from './JoinWizard'

const formSchema = setupInputSchema
  .extend({ confirm: z.object({ password: z.string(), pin: z.string() }) })
  .superRefine((v, ctx) => {
    if (v.confirm.password !== v.admin.password) {
      ctx.addIssue({ code: 'custom', path: ['confirm', 'password'], message: 'Las contraseñas no coinciden' })
    }
    if (v.confirm.pin !== v.admin.pin) {
      ctx.addIssue({ code: 'custom', path: ['confirm', 'pin'], message: 'Los PIN no coinciden' })
    }
  })

type FormIn = z.input<typeof formSchema>
type FormOut = z.output<typeof formSchema>

const STEPS: { title: string; icon: typeof Building2; fields: FieldPath<FormIn>[] }[] = [
  {
    title: 'Farmacia',
    icon: Building2,
    fields: [
      'pharmacy.ruc',
      'pharmacy.razonSocial',
      'pharmacy.nombreComercial',
      'pharmacy.direccion',
      'pharmacy.distrito',
      'pharmacy.telefono',
      'pharmacy.autorizacionSanitaria',
      'pharmacy.directorTecnico.nombre',
      'pharmacy.directorTecnico.cqfp'
    ]
  },
  { title: 'Comprobantes', icon: Receipt, fields: ['billing.igvRateBp', 'billing.boletaSeries', 'billing.facturaSeries', 'terminal.name'] },
  {
    title: 'Administrador',
    icon: ShieldCheck,
    fields: ['admin.fullName', 'admin.username', 'admin.password', 'confirm.password', 'admin.pin', 'confirm.pin']
  },
  { title: 'Nube', icon: Cloud, fields: [] }
]

function Welcome({ onStart, onJoin }: { onStart: () => void; onJoin: () => void }) {
  const load = useSession((s) => s.load)
  const [busy, setBusy] = useState(false)
  const loadDemo = async () => {
    setBusy(true)
    try {
      await call('setup.loadDemo')
      toast.success('Datos de prueba cargados. Ingrese con un usuario de prueba.')
      await load()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-6 text-center">
      <div className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
        <Pill className="size-9" />
      </div>
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Bienvenido a FarmaSys</h1>
        <p className="mt-2 text-muted-foreground">Configuremos su farmacia. Toma unos 3 minutos.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={onStart}
          className="flex flex-col items-start gap-2 rounded-lg border-2 border-primary bg-card p-5 text-left transition-colors hover:bg-muted"
        >
          <Building2 className="size-7 text-primary" />
          <span className="text-lg font-semibold">Configurar mi farmacia</span>
          <span className="text-sm text-muted-foreground">Datos reales: RUC, comprobantes y usuario administrador.</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void loadDemo()}
          className="flex flex-col items-start gap-2 rounded-lg border-2 border-border bg-card p-5 text-left transition-colors hover:bg-muted disabled:opacity-60"
        >
          <FlaskConical className="size-7 text-muted-foreground" />
          <span className="text-lg font-semibold">{busy ? 'Cargando…' : 'Probar con datos de ejemplo'}</span>
          <span className="text-sm text-muted-foreground">
            Productos, ventas y usuarios ficticios. Se borran después desde Configuración.
          </span>
        </button>
        <button
          type="button"
          onClick={onJoin}
          className="flex flex-col items-start gap-2 rounded-lg border-2 border-border bg-card p-5 text-left transition-colors hover:bg-muted sm:col-span-2"
        >
          <Cloud className="size-7 text-muted-foreground" />
          <span className="text-lg font-semibold">Unirse a una farmacia existente</span>
          <span className="text-sm text-muted-foreground">
            Para agregar esta computadora a una farmacia que ya usa FarmaSys con la nube. Descarga sus productos, usuarios y ventas.
          </span>
        </button>
      </div>
    </div>
  )
}

export default function SetupWizard() {
  const load = useSession((s) => s.load)
  const [started, setStarted] = useState(false)
  const [joining, setJoining] = useState(false)
  const [resuming, setResuming] = useState(false)
  useEffect(() => {
    call('setup.status')
      .then((st) => {
        if (st.joining) {
          setJoining(true)
          setResuming(true)
        }
      })
      .catch(() => undefined)
  }, [])
  const [step, setStep] = useState(0)
  const [saving, setSaving] = useState(false)
  const form = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(formSchema),
    mode: 'onTouched',
    defaultValues: {
      pharmacy: {
        ruc: '',
        razonSocial: '',
        nombreComercial: '',
        direccion: '',
        distrito: '',
        telefono: '',
        autorizacionSanitaria: '',
        directorTecnico: { nombre: '', cqfp: '' }
      },
      billing: { igvRateBp: 1800, boletaSeries: 'B001', facturaSeries: 'F001' },
      terminal: { name: 'Caja 1' },
      admin: { fullName: '', username: '', password: '', pin: '' },
      confirm: { password: '', pin: '' }
    }
  })
  const { register, formState, trigger, handleSubmit, control, setError } = form
  const err = (path: string): string | undefined => {
    let node: unknown = formState.errors
    for (const part of path.split('.')) node = (node as Record<string, unknown> | undefined)?.[part]
    return (node as { message?: string } | undefined)?.message
  }
  const reg = (path: FieldPath<FormIn>) => ({ id: path, 'aria-invalid': err(path) ? true : undefined, ...register(path) })

  if (joining) {
    return (
      <Shell>
        <JoinWizard onBack={() => setJoining(false)} resuming={resuming} />
      </Shell>
    )
  }

  if (!started) {
    return (
      <Shell>
        <Welcome onStart={() => setStarted(true)} onJoin={() => setJoining(true)} />
      </Shell>
    )
  }

  const next = async () => {
    const ok = await trigger(STEPS[step]!.fields, { shouldFocus: true })
    if (ok) setStep((s) => Math.min(s + 1, STEPS.length - 1))
  }

  const submit = handleSubmit(async (values) => {
    setSaving(true)
    try {
      const { confirm: _confirm, ...data } = values
      await call('setup.complete', data)
      toast.success('¡Listo! Su farmacia quedó configurada. Ingrese con su usuario.')
      await load()
    } catch (e) {
      if (e instanceof ApiError && e.fields) {
        for (const [k, msg] of Object.entries(e.fields)) setError(k as FieldPath<FormIn>, { message: msg })
      }
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  })

  return (
    <Shell>
      <ol className="mb-8 flex items-center justify-between gap-2" aria-label="Pasos">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex flex-1 items-center gap-2">
            <span
              className={cn(
                'flex size-9 shrink-0 items-center justify-center rounded-full border-2 text-sm font-semibold',
                i < step && 'border-primary bg-primary text-primary-foreground',
                i === step && 'border-primary text-primary',
                i > step && 'border-border text-muted-foreground'
              )}
            >
              {i < step ? <Check className="size-4" /> : i + 1}
            </span>
            <span className={cn('hidden text-sm font-medium sm:inline', i !== step && 'text-muted-foreground')}>{s.title}</span>
          </li>
        ))}
      </ol>

      <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-6">
        {step === 0 && (
          <section className="grid gap-4 sm:grid-cols-2">
            <h2 className="text-xl font-semibold sm:col-span-2">Datos de la farmacia</h2>
            <Field label="RUC" htmlFor="pharmacy.ruc" error={err('pharmacy.ruc')}>
              <Input inputMode="numeric" maxLength={11} {...reg('pharmacy.ruc')} />
            </Field>
            <Field label="Razón social" htmlFor="pharmacy.razonSocial" error={err('pharmacy.razonSocial')}>
              <Input {...reg('pharmacy.razonSocial')} />
            </Field>
            <Field label="Nombre comercial" htmlFor="pharmacy.nombreComercial" error={err('pharmacy.nombreComercial')}>
              <Input {...reg('pharmacy.nombreComercial')} />
            </Field>
            <Field label="Teléfono (opcional)" htmlFor="pharmacy.telefono" error={err('pharmacy.telefono')}>
              <Input inputMode="tel" {...reg('pharmacy.telefono')} />
            </Field>
            <Field label="Dirección fiscal" htmlFor="pharmacy.direccion" error={err('pharmacy.direccion')} className="sm:col-span-2">
              <Input {...reg('pharmacy.direccion')} />
            </Field>
            <Field label="Distrito (opcional)" htmlFor="pharmacy.distrito" error={err('pharmacy.distrito')}>
              <Input {...reg('pharmacy.distrito')} />
            </Field>
            <Field
              label="N.° de autorización sanitaria (opcional)"
              htmlFor="pharmacy.autorizacionSanitaria"
              error={err('pharmacy.autorizacionSanitaria')}
            >
              <Input {...reg('pharmacy.autorizacionSanitaria')} />
            </Field>
            <Field label="Director Técnico (Q.F.)" htmlFor="pharmacy.directorTecnico.nombre" error={err('pharmacy.directorTecnico.nombre')}>
              <Input {...reg('pharmacy.directorTecnico.nombre')} />
            </Field>
            <Field label="CQFP del Director Técnico" htmlFor="pharmacy.directorTecnico.cqfp" error={err('pharmacy.directorTecnico.cqfp')}>
              <Input {...reg('pharmacy.directorTecnico.cqfp')} />
            </Field>
          </section>
        )}

        {step === 1 && (
          <section className="grid gap-4 sm:grid-cols-2">
            <h2 className="text-xl font-semibold sm:col-span-2">Comprobantes e impuestos</h2>
            <Field label="IGV (%)" htmlFor="billing.igvRateBp" error={err('billing.igvRateBp')} help="En Perú es 18 %.">
              <Controller
                control={control}
                name="billing.igvRateBp"
                render={({ field }) => (
                  <Input
                    id="billing.igvRateBp"
                    inputMode="decimal"
                    defaultValue={String((field.value ?? 0) / 100)}
                    onBlur={field.onBlur}
                    onChange={(e) => {
                      const n = Number(e.target.value.replace(',', '.'))
                      field.onChange(Number.isFinite(n) ? Math.round(n * 100) : NaN)
                    }}
                  />
                )}
              />
            </Field>
            <Field label="Nombre de esta computadora" htmlFor="terminal.name" error={err('terminal.name')} help="Ej.: Caja 1, Mostrador.">
              <Input {...reg('terminal.name')} />
            </Field>
            <Field label="Serie de boletas" htmlFor="billing.boletaSeries" error={err('billing.boletaSeries')}>
              <Input className="uppercase" maxLength={4} {...reg('billing.boletaSeries')} />
            </Field>
            <Field label="Serie de facturas" htmlFor="billing.facturaSeries" error={err('billing.facturaSeries')}>
              <Input className="uppercase" maxLength={4} {...reg('billing.facturaSeries')} />
            </Field>
            <p className="text-sm text-muted-foreground sm:col-span-2">
              Las notas de crédito usan las series BC01 y FC01, y las notas de venta NV01. La conexión con SUNAT (facturación
              electrónica), el logo y la impresora de tickets se configuran después en <strong>Configuración</strong>.
            </p>
          </section>
        )}

        {step === 2 && (
          <section className="grid gap-4 sm:grid-cols-2">
            <h2 className="text-xl font-semibold sm:col-span-2">Usuario administrador</h2>
            <Field label="Nombre y apellido" htmlFor="admin.fullName" error={err('admin.fullName')}>
              <Input {...reg('admin.fullName')} />
            </Field>
            <Field label="Usuario para ingresar" htmlFor="admin.username" error={err('admin.username')} help="Ej.: maria.lopez">
              <Input autoCapitalize="none" spellCheck={false} {...reg('admin.username')} />
            </Field>
            <Field label="Contraseña" htmlFor="admin.password" error={err('admin.password')} help="Mínimo 8 caracteres, con letras y números.">
              <Input type="password" autoComplete="new-password" {...reg('admin.password')} />
            </Field>
            <Field label="Repita la contraseña" htmlFor="confirm.password" error={err('confirm.password')}>
              <Input type="password" autoComplete="new-password" {...reg('confirm.password')} />
            </Field>
            <Field
              label="PIN de supervisor"
              htmlFor="admin.pin"
              error={err('admin.pin')}
              help="4 a 6 dígitos. Sirve para autorizar anulaciones, ajustes y entrar a Configuración."
            >
              <Input type="password" inputMode="numeric" maxLength={6} autoComplete="off" {...reg('admin.pin')} />
            </Field>
            <Field label="Repita el PIN" htmlFor="confirm.pin" error={err('confirm.pin')}>
              <Input type="password" inputMode="numeric" maxLength={6} autoComplete="off" {...reg('confirm.pin')} />
            </Field>
          </section>
        )}

        {step === 3 && (
          <section className="grid gap-4">
            <h2 className="text-xl font-semibold">¿Cómo trabajará esta farmacia?</h2>
            <div className="flex gap-4 rounded-lg border-2 border-primary bg-card p-5">
              <HardDrive className="size-7 shrink-0 text-primary" />
              <div>
                <p className="text-lg font-semibold">Solo esta computadora</p>
                <p className="text-sm text-muted-foreground">
                  Todo funciona sin internet y los datos quedan en esta PC, con respaldos automáticos varias veces al día.
                </p>
              </div>
            </div>
            <div className="flex gap-4 rounded-lg border-2 border-dashed border-border p-5 opacity-70">
              <Cloud className="size-7 shrink-0 text-muted-foreground" />
              <div>
                <p className="text-lg font-semibold">Varias computadoras / respaldo en la nube</p>
                <p className="text-sm text-muted-foreground">
                  Se puede activar más adelante desde Configuración → Nube, sin perder lo que registre ahora.
                </p>
              </div>
            </div>
          </section>
        )}

        <div className="flex justify-between gap-3 border-t border-border pt-5">
          <Button variant="outline" onClick={() => (step === 0 ? setStarted(false) : setStep(step - 1))} disabled={saving}>
            <ArrowLeft /> Atrás
          </Button>
          {step < STEPS.length - 1 ? (
            <Button onClick={() => void next()}>
              Siguiente <ArrowRight />
            </Button>
          ) : (
            <Button type="submit" disabled={saving}>
              <Check /> {saving ? 'Guardando…' : 'Terminar'}
            </Button>
          )}
        </div>
      </form>
    </Shell>
  )
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div data-screen="setup" className="flex h-screen items-start justify-center overflow-y-auto bg-background p-6">
      <div className="my-auto w-full max-w-2xl rounded-lg border border-border bg-card p-6 shadow-card sm:p-8">{children}</div>
    </div>
  )
}
