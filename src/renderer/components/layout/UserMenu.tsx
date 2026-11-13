import { useState } from 'react'
import { DropdownMenu } from 'radix-ui'
import { ChevronDown, KeyRound, LogOut, ShieldCheck, UserRound } from 'lucide-react'
import { call } from '@/lib/api'
import { ChangePasswordForm, ChangePinForm } from '@/components/auth/AccountForms'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useSession } from '@/stores/session'

const itemClass =
  'flex cursor-pointer select-none items-center gap-2.5 rounded-md px-3 py-2.5 text-sm outline-none data-[highlighted]:bg-muted [&_svg]:size-4'

export function UserMenu() {
  const session = useSession((s) => s.session)
  const [dialog, setDialog] = useState<'password' | 'pin' | null>(null)
  if (!session) return null

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          className="flex h-11 items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-muted"
          aria-label="Menú de usuario"
        >
          <span className="flex size-8 items-center justify-center rounded-full bg-primary/15 text-primary">
            <UserRound className="size-4" />
          </span>
          <span className="hidden leading-tight md:block">
            <span className="block max-w-40 truncate text-sm font-medium">{session.displayName}</span>
            <span className="block max-w-40 truncate text-xs text-muted-foreground">{session.roleLabel}</span>
          </span>
          <ChevronDown className="size-4 text-muted-foreground" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            className="z-50 min-w-56 rounded-lg border border-border bg-card p-1 text-card-foreground shadow-lg"
          >
            <DropdownMenu.Label className="px-3 py-2 text-xs text-muted-foreground">
              Conectado como <strong className="text-foreground">{session.username}</strong>
            </DropdownMenu.Label>
            <DropdownMenu.Item className={itemClass} onSelect={() => setDialog('password')}>
              <KeyRound /> Cambiar contraseña
            </DropdownMenu.Item>
            <DropdownMenu.Item className={itemClass} onSelect={() => setDialog('pin')}>
              <ShieldCheck /> Cambiar PIN de supervisor
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-border" />
            <DropdownMenu.Item className={`${itemClass} text-destructive`} onSelect={() => void call('auth.logout')}>
              <LogOut /> Cerrar sesión
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogTitle>{dialog === 'pin' ? 'Cambiar PIN de supervisor' : 'Cambiar contraseña'}</DialogTitle>
          <DialogDescription>
            {dialog === 'pin'
              ? 'El PIN autoriza anulaciones, ajustes y la entrada a Configuración. No lo comparta.'
              : 'Use una contraseña que solo usted conozca.'}
          </DialogDescription>
          {dialog === 'password' && <ChangePasswordForm onDone={() => setDialog(null)} />}
          {dialog === 'pin' && <ChangePinForm onDone={() => setDialog(null)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}
