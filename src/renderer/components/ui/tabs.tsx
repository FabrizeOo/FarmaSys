import { cn } from '@/lib/utils'

export interface TabItem<T extends string> {
  id: T
  label: string
  badge?: number | undefined
}

/** Pestañas simples (botones grandes, accesibles con teclado). */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  className
}: {
  tabs: TabItem<T>[]
  value: T
  onChange: (id: T) => void
  label: string
  className?: string
}) {
  return (
    <div className={cn('flex flex-wrap gap-1 rounded-lg bg-muted p-1', className)} role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          onClick={() => onChange(t.id)}
          className={cn(
            'flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-colors',
            t.id === value ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {t.label}
          {t.badge ? (
            <span className="rounded-full bg-destructive/15 px-1.5 text-xs font-semibold text-destructive">{t.badge}</span>
          ) : null}
        </button>
      ))}
    </div>
  )
}
