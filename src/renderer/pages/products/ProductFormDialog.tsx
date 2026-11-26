import { useEffect, useState } from 'react'
import { PHARMACY_UNITS } from '@shared/units'
import { useFieldArray, useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import {
  DOSAGE_FORMS,
  SALE_CONDITIONS,
  productInputSchema,
  type CatalogOptions,
  type ProductDetail,
  type ProductInput,
  type SaleCondition
} from '@shared/catalog'
import { TAX_AFFECTATIONS, type TaxAffectation } from '@shared/tax'
import { ApiError, call, errorMessage } from '@/lib/api'
import { centsToInput, parsePriceInput } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, Label, NativeSelect } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useCan } from '@/stores/session'

interface UnitRow {
  id?: string | undefined
  name: string
  factor: string
  price: string
  isDefault: boolean
}

interface FormValues {
  internalCode: string
  name: string
  dci: string
  concentration: string
  dosageForm: string
  presentation: string
  laboratoryName: string
  categoryName: string
  sanitaryRegistration: string
  digemidCode: string
  saleCondition: SaleCondition
  taxAffectation: TaxAffectation
  minStockBase: string
  shelfLocation: string
  isGeneric: boolean
  active: boolean
  notes: string
  units: UnitRow[]
  barcodes: { barcode: string; unitName: string }[]
  priceReason: string
}

function toForm(p: ProductDetail | null): FormValues {
  if (!p) {
    return {
      internalCode: '',
      name: '',
      dci: '',
      concentration: '',
      dosageForm: '',
      presentation: '',
      laboratoryName: '',
      categoryName: '',
      sanitaryRegistration: '',
      digemidCode: '',
      saleCondition: 'libre',
      taxAffectation: 'gravado',
      minStockBase: '0',
      shelfLocation: '',
      isGeneric: false,
      active: true,
      notes: '',
      units: [{ name: 'tableta', factor: '1', price: '', isDefault: true }],
      barcodes: [],
      priceReason: ''
    }
  }
  return {
    internalCode: p.internalCode,
    name: p.name,
    dci: p.dci ?? '',
    concentration: p.concentration ?? '',
    dosageForm: p.dosageForm ?? '',
    presentation: p.presentation ?? '',
    laboratoryName: p.laboratory ?? '',
    categoryName: p.category ?? '',
    sanitaryRegistration: p.sanitaryRegistration ?? '',
    digemidCode: p.digemidCode ?? '',
    saleCondition: p.saleCondition,
    taxAffectation: p.taxAffectation,
    minStockBase: String(p.minStockBase),
    shelfLocation: p.shelfLocation ?? '',
    isGeneric: p.isGeneric,
    active: p.active,
    notes: p.notes ?? '',
    units: p.units
      .filter((u) => u.active)
      .map((u) => ({ id: u.id, name: u.name, factor: String(u.factor), price: centsToInput(u.priceCents), isDefault: u.isDefault })),
    barcodes: p.barcodes.map((b) => ({ barcode: b.barcode, unitName: b.unitName ?? '' })),
    priceReason: ''
  }
}

/** Crear o editar un producto con sus unidades de venta, precios y códigos de barras. */
export function ProductFormDialog({
  open,
  product,
  onClose,
  onSaved
}: {
  open: boolean
  product: ProductDetail | null
  onClose: () => void
  onSaved: (p: ProductDetail) => void
}) {
  const canPrices = useCan('precios.editar')
  const [options, setOptions] = useState<CatalogOptions | null>(null)
  const form = useForm<FormValues>({ defaultValues: toForm(product) })
  const { register, handleSubmit, formState, setError, reset, watch, control, setValue } = form
  const units = useFieldArray({ control, name: 'units' })
  const barcodes = useFieldArray({ control, name: 'barcodes' })
  const e = formState.errors

  useEffect(() => {
    if (!open) return
    reset(toForm(product))
    call('catalog.options').then(setOptions).catch(() => setOptions(null))
  }, [open, product, reset])

  const unitNames = watch('units').map((u) => u.name.trim()).filter(Boolean)
  const pricesChanged =
    !!product &&
    watch('units').some((u) => {
      const old = product.units.find((x) => x.id === u.id)
      return !old || parsePriceInput(u.price) !== old.priceCents
    })

  const submit = handleSubmit(async (v) => {
    let bad = false
    const parsedUnits = v.units.map((u, i) => {
      const price = canPrices ? parsePriceInput(u.price || '0') : (product?.units.find((x) => x.id === u.id)?.priceCents ?? 0)
      if (price === null) {
        setError(`units.${i}.price`, { message: 'Precio inválido (ej. 12.50)' })
        bad = true
      }
      return { ...(u.id ? { id: u.id } : {}), name: u.name, factor: Number(u.factor), priceCents: price ?? 0, isDefault: u.isDefault, active: true }
    })
    if (bad) return
    const input: ProductInput = {
      internalCode: v.internalCode,
      name: v.name,
      dci: v.dci,
      concentration: v.concentration,
      dosageForm: v.dosageForm,
      presentation: v.presentation,
      laboratoryName: v.laboratoryName,
      categoryName: v.categoryName,
      sanitaryRegistration: v.sanitaryRegistration,
      digemidCode: v.digemidCode,
      saleCondition: v.saleCondition,
      taxAffectation: v.taxAffectation,
      baseUnitName: v.units.find((u) => u.factor === '1')?.name ?? 'unidad',
      minStockBase: Number(v.minStockBase || '0'),
      shelfLocation: v.shelfLocation,
      isGeneric: v.isGeneric,
      active: v.active,
      notes: v.notes,
      units: parsedUnits,
      barcodes: v.barcodes.filter((b) => b.barcode.trim()).map((b) => ({ barcode: b.barcode.trim(), unitName: b.unitName || null }))
    }
    const check = productInputSchema.safeParse(input)
    if (!check.success) {
      for (const issue of check.error.issues) {
        const path = issue.path.join('.')
        const key = path.replace(/\.priceCents$/, '.price').replace(/^units$/, 'units.0.factor')
        setError(key as never, { message: issue.message })
      }
      toast.error('Revise los datos marcados en rojo.')
      return
    }
    try {
      const saved = await call('products.save', { id: product?.id ?? null, product: input, priceReason: v.priceReason.trim() || null })
      toast.success(product ? 'Producto actualizado' : 'Producto creado')
      onSaved(saved)
    } catch (err) {
      if (err instanceof ApiError && err.fields) {
        for (const [k, msg] of Object.entries(err.fields)) {
          setError(k.replace(/^product\./, '').replace(/\.priceCents$/, '.price') as never, { message: msg })
        }
      }
      toast.error(errorMessage(err))
    }
  })

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogTitle>{product ? 'Editar producto' : 'Nuevo producto'}</DialogTitle>
        <DialogDescription>Los campos con * son obligatorios. El stock no se edita aquí: se registra con compras o ajustes.</DialogDescription>
        <form id="product-form" onSubmit={(ev) => void submit(ev)} noValidate className="grid gap-5">
          <section className="grid gap-4 sm:grid-cols-6">
            <Field label="Nombre comercial *" htmlFor="pf-name" error={e.name?.message} className="sm:col-span-4">
              <Input id="pf-name" autoFocus {...register('name')} />
            </Field>
            <Field label="Código interno" htmlFor="pf-code" error={e.internalCode?.message} help="Vacío = automático" className="sm:col-span-2">
              <Input id="pf-code" {...register('internalCode')} />
            </Field>
            <Field label="Principio activo (DCI)" htmlFor="pf-dci" error={e.dci?.message} className="sm:col-span-3">
              <Input id="pf-dci" {...register('dci')} />
            </Field>
            <Field label="Concentración" htmlFor="pf-conc" error={e.concentration?.message} className="sm:col-span-1">
              <Input id="pf-conc" placeholder="500 mg" {...register('concentration')} />
            </Field>
            <Field label="Forma farmacéutica" htmlFor="pf-form" className="sm:col-span-2">
              <Input id="pf-form" list="pf-forms" {...register('dosageForm')} />
              <datalist id="pf-forms">
                {DOSAGE_FORMS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </Field>
            <Field label="Presentación" htmlFor="pf-pres" className="sm:col-span-2">
              <Input id="pf-pres" placeholder="Caja x 100 tabletas" {...register('presentation')} />
            </Field>
            <Field label="Laboratorio" htmlFor="pf-lab" className="sm:col-span-2">
              <Input id="pf-lab" list="pf-labs" {...register('laboratoryName')} />
              <datalist id="pf-labs">
                {options?.laboratories.map((l) => (
                  <option key={l.id} value={l.name} />
                ))}
              </datalist>
            </Field>
            <Field label="Categoría" htmlFor="pf-cat" className="sm:col-span-2">
              <Input id="pf-cat" list="pf-cats" {...register('categoryName')} />
              <datalist id="pf-cats">
                {options?.categories.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </Field>
            <Field label="Registro sanitario" htmlFor="pf-rs" className="sm:col-span-2">
              <Input id="pf-rs" {...register('sanitaryRegistration')} />
            </Field>
            <Field label="Código DIGEMID" htmlFor="pf-dig" className="sm:col-span-2">
              <Input id="pf-dig" {...register('digemidCode')} />
            </Field>
            <Field label="Ubicación en estante" htmlFor="pf-shelf" className="sm:col-span-2">
              <Input id="pf-shelf" list="pf-shelves" {...register('shelfLocation')} />
              <datalist id="pf-shelves">
                {options?.shelfLocations.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </Field>
            <Field label="Condición de venta" htmlFor="pf-cond" className="sm:col-span-2">
              <NativeSelect id="pf-cond" {...register('saleCondition')}>
                {Object.entries(SALE_CONDITIONS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Afectación IGV" htmlFor="pf-tax" className="sm:col-span-2">
              <NativeSelect id="pf-tax" {...register('taxAffectation')}>
                {Object.entries(TAX_AFFECTATIONS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Stock mínimo (unidad mínima)" htmlFor="pf-min" error={e.minStockBase?.message} className="sm:col-span-2">
              <Input id="pf-min" type="number" min={0} step={1} {...register('minStockBase')} />
            </Field>
          </section>

          <section className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label>Unidades de venta *</Label>
              <Button type="button" size="sm" variant="outline" onClick={() => units.append({ name: '', factor: '', price: '', isDefault: false })} disabled={units.fields.length >= 10}>
                <Plus className="!size-4" /> Agregar unidad
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              La unidad con factor 1 es la mínima (tableta, ml, sobre). Ej.: blíster = 10, caja = 100. Haga clic en el nombre para ver la lista de unidades.
              {!canPrices && ' Su usuario no puede cambiar precios.'}
            </p>
            <UnitSuggestions />
            <div className="grid gap-2">
              {units.fields.map((f, i) => (
                <div key={f.id} className="grid grid-cols-[1fr_6rem_8rem_auto_auto] items-start gap-2">
                  <div>
                    <Input aria-label={`Nombre de la unidad ${i + 1}`} placeholder={i === 0 ? 'Elija o escriba (tableta)' : 'Elija o escriba (caja)'} list={i === 0 ? 'pf-units-base' : 'pf-units'} autoComplete="off" {...register(`units.${i}.name`)} aria-invalid={!!e.units?.[i]?.name} />
                    {e.units?.[i]?.name && <p className="text-xs text-destructive">{e.units[i]?.name?.message}</p>}
                  </div>
                  <div>
                    <Input
                      aria-label={`Factor de la unidad ${i + 1}`}
                      type="number"
                      min={1}
                      placeholder="Factor"
                      readOnly={i === 0 && f.factor === '1' && !!f.id}
                      {...register(`units.${i}.factor`)}
                      aria-invalid={!!e.units?.[i]?.factor}
                    />
                    {e.units?.[i]?.factor && <p className="text-xs text-destructive">{e.units[i]?.factor?.message}</p>}
                  </div>
                  <div>
                    <Input aria-label={`Precio de la unidad ${i + 1}`} inputMode="decimal" placeholder="S/ 0.00" disabled={!canPrices} {...register(`units.${i}.price`)} aria-invalid={!!e.units?.[i]?.price} />
                    {e.units?.[i]?.price && <p className="text-xs text-destructive">{e.units[i]?.price?.message}</p>}
                  </div>
                  <label className="flex h-11 items-center gap-1.5 text-sm" title="Unidad que se ofrece por defecto al vender">
                    <input
                      type="radio"
                      name="pf-default-unit"
                      checked={watch(`units.${i}.isDefault`)}
                      onChange={() => watch('units').forEach((_, j) => setValue(`units.${j}.isDefault`, j === i))}
                    />
                    Por defecto
                  </label>
                  <Button type="button" variant="ghost" size="icon" aria-label="Quitar unidad" onClick={() => units.remove(i)} disabled={units.fields.length <= 1}>
                    <Trash2 className="!size-4" />
                  </Button>
                </div>
              ))}
            </div>
            {pricesChanged && canPrices && product && (
              <Field label="Motivo del cambio de precio (opcional)" htmlFor="pf-reason">
                <Input id="pf-reason" placeholder="Ej.: nueva lista de la droguería" {...register('priceReason')} />
              </Field>
            )}
          </section>

          <section className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label>Códigos de barras</Label>
              <Button type="button" size="sm" variant="outline" onClick={() => barcodes.append({ barcode: '', unitName: '' })} disabled={barcodes.fields.length >= 20}>
                <Plus className="!size-4" /> Agregar código
              </Button>
            </div>
            {barcodes.fields.length === 0 && <p className="text-sm text-muted-foreground">Sin códigos. Puede escanearlos con el lector aquí.</p>}
            {barcodes.fields.map((f, i) => (
              <div key={f.id} className="grid grid-cols-[1fr_12rem_auto] items-start gap-2">
                <div>
                  <Input aria-label={`Código de barras ${i + 1}`} placeholder="Escanee o escriba el código" {...register(`barcodes.${i}.barcode`)} aria-invalid={!!e.barcodes?.[i]?.barcode} />
                  {e.barcodes?.[i]?.barcode && <p className="text-xs text-destructive">{e.barcodes[i]?.barcode?.message}</p>}
                </div>
                <NativeSelect aria-label={`Unidad del código ${i + 1}`} {...register(`barcodes.${i}.unitName`)}>
                  <option value="">Unidad por defecto</option>
                  {unitNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </NativeSelect>
                <Button type="button" variant="ghost" size="icon" aria-label="Quitar código" onClick={() => barcodes.remove(i)}>
                  <Trash2 className="!size-4" />
                </Button>
              </div>
            ))}
          </section>

          <section className="grid gap-4 sm:grid-cols-2">
            <Field label="Notas" htmlFor="pf-notes">
              <Input id="pf-notes" {...register('notes')} />
            </Field>
            <div className="flex items-end gap-6 pb-2">
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={watch('isGeneric')} onCheckedChange={(c) => setValue('isGeneric', c)} aria-label="Es genérico" /> Genérico
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={watch('active')} onCheckedChange={(c) => setValue('active', c)} aria-label="Activo" /> Activo
              </label>
            </div>
          </section>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="product-form" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? 'Guardando…' : 'Guardar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Sugerencias de unidades de farmacia: la primera fila (unidad mínima) muestra primero las unidades base. */
function UnitSuggestions() {
  const base = PHARMACY_UNITS.filter((u) => u.base)
  const rest = PHARMACY_UNITS.filter((u) => !u.base)
  const label = (u: (typeof PHARMACY_UNITS)[number]) => (u.hint ? `${u.group} · ${u.hint}` : u.group)
  return (
    <>
      <datalist id="pf-units-base">
        {[...base, ...rest].map((u) => <option key={u.name} value={u.name} label={label(u)} />)}
      </datalist>
      <datalist id="pf-units">
        {[...rest, ...base].map((u) => <option key={u.name} value={u.name} label={label(u)} />)}
      </datalist>
    </>
  )
}
