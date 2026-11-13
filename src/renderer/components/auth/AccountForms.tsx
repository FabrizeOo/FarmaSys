import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { passwordSchema, pinSchema } from '@shared/auth'
import { ApiError, call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { useSession } from '@/stores/session'

const passwordForm = z
  .object({ current: z.string().min(1, 'Ingrese su contraseña actual'), next: passwordSchema, repeat: z.string() })
  .refine((v) => v.next === v.repeat, { path: ['repeat'], message: 'Las contraseñas no coinciden' })

export function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
  const setSession = useSession((s) => s.setSession)
  const { register, handleSubmit, formState, setError, reset } = useForm<z.infer<typeof passwordForm>>({
    resolver: zodResolver(passwordForm),
    defaultValues: { current: '', next: '', repeat: '' }
  })
  const e = formState.errors
  const submit = handleSubmit(async (v) => {
    try {
      setSession(await call('auth.changePassword', { current: v.current, next: v.next }))
      toast.success('Contraseña actualizada')
      reset()
      onDone?.()
    } catch (err) {
      if (err instanceof ApiError && err.fields?.['current']) setError('current', { message: err.fields['current'] })
      else if (err instanceof ApiError && err.fields?.['next']) setError('next', { message: err.fields['next'] })
      else toast.error(errorMessage(err))
    }
  })
  return (
    <form onSubmit={(ev) => void submit(ev)} className="grid gap-4" noValidate>
      <Field label="Contraseña actual" htmlFor="pw-current" error={e.current?.message}>
        <Input id="pw-current" type="password" autoComplete="current-password" {...register('current')} />
      </Field>
      <Field label="Nueva contraseña" htmlFor="pw-next" error={e.next?.message} help="Mínimo 8 caracteres, con letras y números.">
        <Input id="pw-next" type="password" autoComplete="new-password" {...register('next')} />
      </Field>
      <Field label="Repita la nueva contraseña" htmlFor="pw-repeat" error={e.repeat?.message}>
        <Input id="pw-repeat" type="password" autoComplete="new-password" {...register('repeat')} />
      </Field>
      <Button type="submit" disabled={formState.isSubmitting}>
        {formState.isSubmitting ? 'Guardando…' : 'Cambiar contraseña'}
      </Button>
    </form>
  )
}

const pinForm = z
  .object({ password: z.string().min(1, 'Ingrese su contraseña'), pin: pinSchema, repeat: z.string() })
  .refine((v) => v.pin === v.repeat, { path: ['repeat'], message: 'Los PIN no coinciden' })

export function ChangePinForm({ onDone }: { onDone?: () => void }) {
  const { register, handleSubmit, formState, setError, reset } = useForm<z.infer<typeof pinForm>>({
    resolver: zodResolver(pinForm),
    defaultValues: { password: '', pin: '', repeat: '' }
  })
  const e = formState.errors
  const submit = handleSubmit(async (v) => {
    try {
      await call('auth.changePin', { password: v.password, pin: v.pin })
      toast.success('PIN actualizado')
      reset()
      onDone?.()
    } catch (err) {
      if (err instanceof ApiError && err.fields?.['password']) setError('password', { message: err.fields['password'] })
      else toast.error(errorMessage(err))
    }
  })
  return (
    <form onSubmit={(ev) => void submit(ev)} className="grid gap-4" noValidate>
      <Field label="Su contraseña" htmlFor="pin-password" error={e.password?.message}>
        <Input id="pin-password" type="password" autoComplete="current-password" {...register('password')} />
      </Field>
      <Field label="Nuevo PIN" htmlFor="pin-new" error={e.pin?.message} help="4 a 6 dígitos, sin secuencias ni repeticiones.">
        <Input id="pin-new" type="password" inputMode="numeric" maxLength={6} autoComplete="off" {...register('pin')} />
      </Field>
      <Field label="Repita el PIN" htmlFor="pin-repeat" error={e.repeat?.message}>
        <Input id="pin-repeat" type="password" inputMode="numeric" maxLength={6} autoComplete="off" {...register('repeat')} />
      </Field>
      <Button type="submit" disabled={formState.isSubmitting}>
        {formState.isSubmitting ? 'Guardando…' : 'Cambiar PIN'}
      </Button>
    </form>
  )
}

/** Pantalla obligatoria cuando el administrador reinició la contraseña del usuario. */
export function ForcedPasswordChange() {
  const session = useSession((s) => s.session)
  return (
    <div data-screen="cambiar-contrasena" className="flex h-screen items-start justify-center overflow-y-auto bg-background p-6">
      <div className="my-auto w-full max-w-md rounded-lg border border-border bg-card p-6 shadow-card">
        <h1 className="text-2xl font-semibold">Cree su contraseña</h1>
        <p className="mb-5 mt-1 text-sm text-muted-foreground">
          Hola {session?.displayName}. Su contraseña es temporal: elija una nueva para continuar.
        </p>
        <ChangePasswordForm />
        <Button variant="ghost" className="mt-3 w-full" onClick={() => void call('auth.logout')}>
          Salir
        </Button>
      </div>
    </div>
  )
}
