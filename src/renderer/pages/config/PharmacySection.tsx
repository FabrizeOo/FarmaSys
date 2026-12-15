import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ImageUp, Trash2 } from 'lucide-react'
import { pharmacyInputSchema, type PharmacyInfo, type PharmacyInput } from '@shared/pharmacy'
import { call, errorMessage } from '@/lib/api'
import { useCan } from '@/stores/session'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/input'

type Form = {
  razonSocial: string
  nombreComercial: string
  direccionFiscal: string
  direccionLocal: string
  distrito: string
  telefono: string
  autorizacionSanitaria: string
  dtNombre: string
  dtCqfp: string
}

const toForm = (p: PharmacyInfo): Form => ({
  razonSocial: p.razonSocial,
  nombreComercial: p.nombreComercial,
  direccionFiscal: p.direccionFiscal,
  direccionLocal: p.direccionLocal ?? '',
  distrito: p.distrito ?? '',
  telefono: p.telefono ?? '',
  autorizacionSanitaria: p.autorizacionSanitaria ?? '',
  dtNombre: p.directorTecnico.nombre,
  dtCqfp: p.directorTecnico.cqfp
})

/** Datos de la farmacia que salen en comprobantes y reportes (CLAUDE.md §5.10), y su logo. */
export function PharmacySection() {
  const canEdit = useCan('config.editar')
  const [info, setInfo] = useState<PharmacyInfo | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  const apply = (p: PharmacyInfo) => {
    setInfo(p)
    setForm(toForm(p))
  }
  useEffect(() => {
    call('pharmacy.get').then(apply).catch((e) => toast.error(errorMessage(e)))
  }, [])

  if (!info || !form) return null
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f))

  const save = async () => {
    const input: PharmacyInput = {
      razonSocial: form.razonSocial,
      nombreComercial: form.nombreComercial,
      direccionFiscal: form.direccionFiscal,
      direccionLocal: form.direccionLocal,
      distrito: form.distrito,
      telefono: form.telefono,
      autorizacionSanitaria: form.autorizacionSanitaria,
      directorTecnico: { nombre: form.dtNombre, cqfp: form.dtCqfp }
    }
    const parsed = pharmacyInputSchema.safeParse(input)
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])))
      return
    }
    setErrors({})
    setBusy(true)
    try {
      apply(await call('pharmacy.save', input))
      toast.success('Datos de la farmacia guardados. Se usarán en los próximos comprobantes y reportes.')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const logo = async (action: 'load' | 'remove') => {
    if (action === 'remove' && !window.confirm('¿Quitar el logo? Los comprobantes y reportes saldrán sin logo.')) return
    setBusy(true)
    try {
      const p = await call(action === 'load' ? 'pharmacy.loadLogo' : 'pharmacy.removeLogo')
      setInfo(p)
      if (action === 'remove') toast.success('Logo quitado.')
      else if (p.logo) toast.success('Logo guardado.')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const field = (k: keyof Form, label: string, id: string, errKey: string = k, extra?: React.ComponentProps<typeof Input>) => (
    <Field label={label} htmlFor={id} error={errors[errKey]}>
      <Input id={id} value={form[k]} onChange={set(k)} disabled={!canEdit || busy} aria-invalid={!!errors[errKey]} {...extra} />
    </Field>
  )

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Logo</CardTitle>
          <CardDescription>Aparece en boletas, facturas, tickets, reporte de caja y reportes PDF/Excel. Imagen PNG o JPG de hasta 256 KB.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-4">
          <div className="flex h-24 w-48 items-center justify-center rounded-md border bg-white p-2">
            {info.logo ? <img src={info.logo} alt="Logo de la farmacia" className="max-h-full max-w-full object-contain" /> : <span className="text-sm text-muted-foreground">Sin logo</span>}
          </div>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={() => void logo('load')}>
                <ImageUp className="mr-2 size-4" /> {info.logo ? 'Cambiar logo' : 'Cargar logo'}
              </Button>
              {info.logo && (
                <Button variant="ghost" disabled={busy} onClick={() => void logo('remove')}>
                  <Trash2 className="mr-2 size-4" /> Quitar
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Datos de la empresa</CardTitle>
          <CardDescription>
            RUC <strong>{info.ruc}</strong>. El RUC no se puede cambiar aquí porque las series y comprobantes enviados a SUNAT dependen de él.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {field('razonSocial', 'Razón social', 'ph-rs')}
          {field('nombreComercial', 'Nombre comercial', 'ph-nc')}
          <div className="sm:col-span-2">{field('direccionFiscal', 'Dirección fiscal', 'ph-df')}</div>
          {field('dtNombre', 'Director Técnico (Q.F.)', 'ph-dt', 'directorTecnico.nombre')}
          {field('dtCqfp', 'N.° de colegiatura (CQFP)', 'ph-cq', 'directorTecnico.cqfp')}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Local: {info.branchName}</CardTitle>
          <CardDescription>Datos del establecimiento donde está esta computadora. Si la dirección del local queda vacía, se imprime la dirección fiscal.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">{field('direccionLocal', 'Dirección del local', 'ph-dl')}</div>
          {field('distrito', 'Distrito', 'ph-di')}
          {field('telefono', 'Teléfono', 'ph-te', 'telefono', { inputMode: 'tel' })}
          {field('autorizacionSanitaria', 'N.° de autorización sanitaria', 'ph-as')}
        </CardContent>
      </Card>

      {canEdit && (
        <Button size="lg" className="justify-self-start" disabled={busy} onClick={() => void save()}>
          Guardar datos
        </Button>
      )}
    </div>
  )
}
