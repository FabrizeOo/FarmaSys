import logoMark from '@/assets/logo-mark.png'
import { cn } from '@/lib/utils'

/** Símbolo de FarmaSys (cruz con la "F") sobre su cuadro blanco: se ve igual en tema claro y oscuro. */
export function LogoMark({ className }: { className?: string }) {
  return <img src={logoMark} alt="" aria-hidden="true" draggable={false} className={cn('size-9 shrink-0 select-none', className)} />
}

/** Nombre con los colores del logo ("Farma" verde oscuro, "Sys" verde); en tema oscuro "Farma" usa el color del texto. */
export function LogoWordmark({ className, onDark = false }: { className?: string; onDark?: boolean }) {
  return (
    <span className={cn('font-bold tracking-tight', className)}>
      <span className={onDark ? 'text-white' : 'text-[#0b5e45] dark:text-foreground'}>Farma</span>
      <span className="text-[#22a447]">Sys</span>
    </span>
  )
}
