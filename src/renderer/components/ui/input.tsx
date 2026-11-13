import * as React from 'react'
import { cn } from '@/lib/utils'

const fieldBase =
  'flex h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive'

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return <input className={cn(fieldBase, className)} {...props} />
}

export function NativeSelect({ className, ...props }: React.ComponentProps<'select'>) {
  return <select className={cn(fieldBase, 'cursor-pointer pr-8', className)} {...props} />
}

export function Label({ className, ...props }: React.ComponentProps<'label'>) {
  return <label className={cn('text-sm font-medium', className)} {...props} />
}

/** Etiqueta + control + ayuda o error, con aria enlazado. */
export function Field({
  label,
  htmlFor,
  error,
  help,
  className,
  children
}: {
  label: string
  htmlFor: string
  error?: string | undefined
  help?: string | undefined
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('grid gap-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : help ? (
        <p className="text-sm text-muted-foreground">{help}</p>
      ) : null}
    </div>
  )
}
