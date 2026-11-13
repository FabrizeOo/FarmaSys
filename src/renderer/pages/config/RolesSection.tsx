import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { PERMISSIONS, type Permission } from '@shared/permissions'
import type { RoleInfo } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Agrupa los permisos por módulo (prefijo antes del punto). */
const GROUPS: { title: string; prefixes: string[] }[] = [
  { title: 'Ventas y clientes', prefixes: ['ventas', 'clientes'] },
  { title: 'Caja', prefixes: ['caja'] },
  { title: 'Productos e inventario', prefixes: ['productos', 'precios', 'inventario'] },
  { title: 'Compras', prefixes: ['compras', 'proveedores', 'cuentas_pagar'] },
  { title: 'Información', prefixes: ['costos', 'dashboard', 'reportes', 'facturacion'] },
  { title: 'Administración', prefixes: ['config', 'usuarios', 'auditoria', 'respaldos', 'revision'] }
]
const ALL = Object.keys(PERMISSIONS) as Permission[]

export function RolesSection() {
  const [roles, setRoles] = useState<RoleInfo[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [perms, setPerms] = useState<Set<Permission>>(new Set())
  const [discount, setDiscount] = useState('0')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    call('roles.list')
      .then((r) => {
        setRoles(r)
        if (r[0]) pick(r[0])
      })
      .catch((e) => toast.error(errorMessage(e)))
  }, [])

  const pick = (role: RoleInfo) => {
    setSelected(role.id)
    setPerms(new Set(role.permissions))
    setDiscount(String(role.maxDiscountBp / 100))
  }

  const role = roles?.find((r) => r.id === selected)
  const toggle = (p: Permission) =>
    setPerms((prev) => {
      const next = new Set(prev)
      if (next.has(p)) next.delete(p)
      else next.add(p)
      return next
    })

  const save = async () => {
    if (!role) return
    const pct = Number(discount.replace(',', '.'))
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error('El descuento máximo debe estar entre 0 y 100 %.')
      return
    }
    setSaving(true)
    try {
      const updated = await call('roles.update', { id: role.id, permissions: [...perms], maxDiscountBp: Math.round(pct * 100) })
      setRoles(updated)
      toast.success(`Rol "${role.name}" actualizado`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  if (!roles) return <p className="text-muted-foreground">Cargando…</p>

  return (
    <Card>
      <CardHeader>
        <CardTitle>Roles y permisos</CardTitle>
        <CardDescription>Qué puede hacer cada rol. Los cambios se aplican al próximo uso de cada usuario.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-[14rem_1fr]">
        <div className="flex flex-col gap-1" role="tablist" aria-label="Roles">
          {roles.map((r) => (
            <button
              key={r.id}
              role="tab"
              aria-selected={r.id === selected}
              onClick={() => pick(r)}
              className={cn(
                'rounded-md px-3 py-2.5 text-left text-sm transition-colors',
                r.id === selected ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
              )}
            >
              <span className="block font-medium">{r.name}</span>
              <span className={cn('text-xs', r.id === selected ? 'opacity-80' : 'text-muted-foreground')}>
                {r.activeUsers} usuario(s) activo(s)
              </span>
            </button>
          ))}
        </div>
        {role && (
          <div className="grid gap-5">
            <Field
              label="Descuento máximo sin autorización (%)"
              htmlFor="role-discount"
              help="Por encima de este porcentaje la venta pide el PIN de un supervisor."
              className="max-w-xs"
            >
              <Input id="role-discount" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </Field>
            {GROUPS.map((g) => {
              const items = ALL.filter((p) => g.prefixes.includes(p.split('.')[0]!))
              return (
                <fieldset key={g.title} className="grid gap-2">
                  <legend className="mb-1 text-sm font-semibold text-muted-foreground">{g.title}</legend>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {items.map((p) => (
                      <label key={p} className="flex cursor-pointer items-start gap-2.5 rounded-md p-2 hover:bg-muted">
                        <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={perms.has(p)} onChange={() => toggle(p)} />
                        <span className="text-sm">{PERMISSIONS[p]}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )
            })}
            <div>
              <Button onClick={() => void save()} disabled={saving}>
                {saving ? 'Guardando…' : 'Guardar cambios'}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
