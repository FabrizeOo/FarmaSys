import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { CloudUpload, KeyRound, LockOpen, Pencil, ShieldCheck, UserPlus } from 'lucide-react'
import { passwordSchema, pinSchema } from '@shared/auth'
import { createUserSchema, updateUserSchema, type RoleInfo, type UserInfo } from '@shared/ipc/contract'
import { ApiError, call, errorMessage, subscribe } from '@/lib/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, NativeSelect } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useSession } from '@/stores/session'
import { formatLimaDateTime } from '@shared/dates'

type Mode = { kind: 'create' } | { kind: 'edit'; user: UserInfo } | { kind: 'password'; user: UserInfo } | { kind: 'activate'; user: UserInfo } | { kind: 'pin'; user: UserInfo }

const createForm = createUserSchema.extend({ pin: z.union([z.literal(''), pinSchema]) })
type CreateIn = z.input<typeof createForm>

function CreateUserDialog({ roles, onSaved, onClose }: { roles: RoleInfo[]; onSaved: (u: UserInfo[]) => void; onClose: () => void }) {
  const { register, handleSubmit, formState, setError } = useForm<CreateIn, unknown, z.output<typeof createForm>>({
    resolver: zodResolver(createForm),
    defaultValues: { fullName: '', username: '', roleId: roles.find((r) => r.key === 'cajero')?.id ?? roles[0]?.id ?? '', password: '', pin: '', cqfp: '' }
  })
  const e = formState.errors
  const submit = handleSubmit(async (v) => {
    try {
      onSaved(await call('users.create', { ...v, pin: v.pin === '' ? null : v.pin }))
      toast.success('Usuario creado. Deberá cambiar su contraseña al ingresar.')
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields?.['username']) setError('username', { message: err.fields['username'] })
      else toast.error(errorMessage(err))
    }
  })
  return (
    <form onSubmit={(ev) => void submit(ev)} className="grid gap-4 sm:grid-cols-2" noValidate>
      <Field label="Nombre y apellido" htmlFor="u-name" error={e.fullName?.message}>
        <Input id="u-name" {...register('fullName')} />
      </Field>
      <Field label="Usuario" htmlFor="u-username" error={e.username?.message}>
        <Input id="u-username" autoCapitalize="none" spellCheck={false} {...register('username')} />
      </Field>
      <Field label="Rol" htmlFor="u-role" error={e.roleId?.message}>
        <NativeSelect id="u-role" {...register('roleId')}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="CQFP (solo Q.F.)" htmlFor="u-cqfp" error={e.cqfp?.message}>
        <Input id="u-cqfp" {...register('cqfp')} />
      </Field>
      <Field label="Contraseña temporal" htmlFor="u-pass" error={e.password?.message} help="La cambiará al primer ingreso.">
        <Input id="u-pass" type="text" autoComplete="off" {...register('password')} />
      </Field>
      <Field label="PIN de supervisor (opcional)" htmlFor="u-pin" error={e.pin?.message} help="Solo para quien autoriza.">
        <Input id="u-pin" type="password" inputMode="numeric" maxLength={6} autoComplete="off" {...register('pin')} />
      </Field>
      <DialogFooter className="sm:col-span-2">
        <Button variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" disabled={formState.isSubmitting}>
          Crear usuario
        </Button>
      </DialogFooter>
    </form>
  )
}

function EditUserDialog({ user, roles, onSaved, onClose }: { user: UserInfo; roles: RoleInfo[]; onSaved: (u: UserInfo[]) => void; onClose: () => void }) {
  const self = useSession((s) => s.session?.userId === user.id)
  const { register, handleSubmit, formState, watch, setValue } = useForm<z.input<typeof updateUserSchema>, unknown, z.output<typeof updateUserSchema>>({
    resolver: zodResolver(updateUserSchema),
    defaultValues: { id: user.id, fullName: user.fullName, roleId: user.roleId, active: user.active, cqfp: user.cqfp ?? '' }
  })
  const e = formState.errors
  const submit = handleSubmit(async (v) => {
    try {
      onSaved(await call('users.update', v))
      toast.success('Usuario actualizado')
      onClose()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  })
  return (
    <form onSubmit={(ev) => void submit(ev)} className="grid gap-4" noValidate>
      <Field label="Nombre y apellido" htmlFor="e-name" error={e.fullName?.message}>
        <Input id="e-name" {...register('fullName')} />
      </Field>
      <Field label="Rol" htmlFor="e-role">
        <NativeSelect id="e-role" {...register('roleId')}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="CQFP (solo Q.F.)" htmlFor="e-cqfp" error={e.cqfp?.message}>
        <Input id="e-cqfp" {...register('cqfp')} />
      </Field>
      <div className="flex items-center justify-between rounded-md border border-border p-3">
        <div>
          <p className="font-medium">Usuario activo</p>
          <p className="text-sm text-muted-foreground">{self ? 'No puede desactivarse a sí mismo.' : 'Un usuario inactivo no puede ingresar.'}</p>
        </div>
        <Switch checked={watch('active')} disabled={self} onCheckedChange={(v) => setValue('active', v)} aria-label="Usuario activo" />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" disabled={formState.isSubmitting}>
          Guardar
        </Button>
      </DialogFooter>
    </form>
  )
}

function SecretDialog({ user, kind, activating = false, onSaved, onClose }: { user: UserInfo; kind: 'password' | 'pin'; activating?: boolean; onSaved: (u: UserInfo[]) => void; onClose: () => void }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (remove = false) => {
    const parsed = remove ? { success: true as const } : (kind === 'password' ? passwordSchema : pinSchema).safeParse(value)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Valor inválido')
      return
    }
    setBusy(true)
    try {
      onSaved(
        kind === 'password'
          ? await call('users.resetPassword', { id: user.id, password: value })
          : await call('users.setPin', { id: user.id, pin: remove ? null : value })
      )
      toast.success(activating ? 'Se creará su cuenta en la nube al sincronizar. Entréguele la contraseña temporal.' : kind === 'password' ? 'Contraseña reiniciada' : remove ? 'PIN eliminado' : 'PIN asignado')
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-4">
      {activating && (
        <p className="rounded-md bg-muted p-3 text-sm">
          {user.fullName} fue creado antes de conectar la nube y no tiene cuenta allí: no podrá ingresar en otras computadoras y su
          ingreso sin internet en esta PC vence{user.offlineUntil ? ` el ${formatLimaDateTime(user.offlineUntil)}` : ''}. Asígnele una
          contraseña temporal para crear su cuenta; la cambiará al ingresar. Requiere internet.
        </p>
      )}
      <Field
        label={kind === 'password' ? 'Nueva contraseña temporal' : 'Nuevo PIN'}
        htmlFor="secret-value"
        error={error ?? undefined}
        help={kind === 'password' ? 'El usuario deberá cambiarla al ingresar.' : '4 a 6 dígitos.'}
      >
        <Input
          id="secret-value"
          autoFocus
          type={kind === 'pin' ? 'password' : 'text'}
          inputMode={kind === 'pin' ? 'numeric' : undefined}
          maxLength={kind === 'pin' ? 6 : 128}
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      <DialogFooter>
        {kind === 'pin' && user.hasPin && (
          <Button variant="outline" className="sm:mr-auto" disabled={busy} onClick={() => void save(true)}>
            Quitar PIN
          </Button>
        )}
        <Button variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button disabled={busy} onClick={() => void save()}>
          Guardar
        </Button>
      </DialogFooter>
    </div>
  )
}

export function UsersSection() {
  const [users, setUsers] = useState<UserInfo[] | null>(null)
  const [roles, setRoles] = useState<RoleInfo[]>([])
  const [mode, setMode] = useState<Mode | null>(null)

  useEffect(() => {
    Promise.all([call('users.list'), call('roles.list')])
      .then(([u, r]) => {
        setUsers(u)
        setRoles(r)
      })
      .catch((e) => toast.error(errorMessage(e)))
  }, [])

  // La cuenta en la nube se crea en segundo plano: tras cada sincronización, si alguien seguía pendiente, se recarga
  // la lista para que el aviso y el botón «Activar en la nube» desaparezcan cuando ya tiene cuenta.
  const hasPending = users?.some((u) => u.active && u.cloudAccount === 'pendiente') ?? false
  useEffect(() => {
    if (!hasPending) return
    let last: string | null = null
    return subscribe('sync.status', (st) => {
      if (!st.lastSyncAt || st.lastSyncAt === last) return
      last = st.lastSyncAt
      call('users.list').then(setUsers).catch(() => undefined)
    })
  }, [hasPending])

  const unlock = async (u: UserInfo) => {
    try {
      setUsers(await call('users.unlock', { id: u.id }))
      toast.success(`${u.fullName} fue desbloqueado`)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const close = () => setMode(null)
  const titles = { create: 'Nuevo usuario', edit: 'Editar usuario', password: 'Reiniciar contraseña', activate: 'Activar ingreso en otras PCs', pin: 'PIN de supervisor' }
  const pending = users?.filter((u) => u.active && u.cloudAccount === 'pendiente') ?? []

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Usuarios</CardTitle>
          <CardDescription>Quién puede ingresar a esta farmacia y con qué rol.</CardDescription>
        </div>
        <Button onClick={() => setMode({ kind: 'create' })} disabled={!roles.length}>
          <UserPlus /> Nuevo usuario
        </Button>
      </CardHeader>
      <CardContent>
        {pending.length > 0 && (
          <p role="alert" className="mb-3 rounded-md bg-warning/15 p-3 text-sm">
            {pending.length === 1 ? '1 usuario no tiene' : `${pending.length} usuarios no tienen`} cuenta en la nube: solo pueden ingresar en esta
            computadora y su ingreso sin internet vence. Use «Activar en la nube» para cada uno.
          </p>
        )}
        {!users ? (
          <p className="text-muted-foreground">Cargando…</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Nombre</th>
                  <th className="py-2 pr-3 font-medium">Usuario</th>
                  <th className="py-2 pr-3 font-medium">Rol</th>
                  <th className="py-2 pr-3 font-medium">Estado</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {users.map((u) => (
                  <tr key={u.id} className={u.active ? '' : 'opacity-60'}>
                    <td className="py-2.5 pr-3 font-medium">{u.fullName}</td>
                    <td className="py-2.5 pr-3 font-mono text-xs">{u.username}</td>
                    <td className="py-2.5 pr-3">{u.roleLabel}</td>
                    <td className="py-2.5 pr-3">
                      <div className="flex flex-wrap gap-1">
                        {!u.active && <Badge variant="muted">Inactivo</Badge>}
                        {u.locked && <Badge variant="destructive">Bloqueado</Badge>}
                        {u.hasPin && <Badge variant="default">PIN</Badge>}
                        {u.mustChangePassword && <Badge variant="warning">Contraseña temporal</Badge>}
                        {u.active && u.cloudAccount === 'pendiente' && (
                          <Badge variant="warning" title={u.offlineUntil ? `Ingreso sin internet en esta PC vence el ${formatLimaDateTime(u.offlineUntil)}` : undefined}>
                            Sin cuenta en la nube{u.offlineUntil ? ` · vence ${formatLimaDateTime(u.offlineUntil).slice(0, 10)}` : ''}
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5">
                      <div className="flex justify-end gap-1">
                        {u.locked && (
                          <Button size="sm" variant="ghost" title="Desbloquear" onClick={() => void unlock(u)}>
                            <LockOpen className="!size-4" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" title="Editar" onClick={() => setMode({ kind: 'edit', user: u })}>
                          <Pencil className="!size-4" />
                        </Button>
                        {u.active && u.cloudAccount === 'pendiente' && (
                          <Button size="sm" variant="outline" title="Activar ingreso en otras PCs (crea su cuenta en la nube)" onClick={() => setMode({ kind: 'activate', user: u })}>
                            <CloudUpload className="!size-4" /> Activar en la nube
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" title="Reiniciar contraseña" onClick={() => setMode({ kind: 'password', user: u })}>
                          <KeyRound className="!size-4" />
                        </Button>
                        <Button size="sm" variant="ghost" title="PIN de supervisor" onClick={() => setMode({ kind: 'pin', user: u })}>
                          <ShieldCheck className="!size-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      <Dialog open={!!mode} onOpenChange={(o) => !o && close()}>
        <DialogContent className={mode?.kind === 'create' ? 'max-w-2xl' : undefined}>
          <DialogTitle>{mode ? titles[mode.kind] : ''}</DialogTitle>
          {mode && mode.kind !== 'create' && <DialogDescription>{mode.user.fullName}</DialogDescription>}
          {mode?.kind === 'create' && <CreateUserDialog roles={roles} onSaved={setUsers} onClose={close} />}
          {mode?.kind === 'edit' && <EditUserDialog user={mode.user} roles={roles} onSaved={setUsers} onClose={close} />}
          {(mode?.kind === 'password' || mode?.kind === 'pin') && (
            <SecretDialog key={mode.user.id + mode.kind} user={mode.user} kind={mode.kind} onSaved={setUsers} onClose={close} />
          )}
          {mode?.kind === 'activate' && <SecretDialog key={mode.user.id + mode.kind} user={mode.user} kind="password" activating onSaved={setUsers} onClose={close} />}
        </DialogContent>
      </Dialog>
    </Card>
  )
}
