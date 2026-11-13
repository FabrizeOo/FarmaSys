import { forwardRef } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Campo de PIN grande, solo dígitos. */
export const PinInput = forwardRef<HTMLInputElement, Omit<React.ComponentProps<'input'>, 'onChange'> & { onChange: (v: string) => void }>(
  function PinInput({ className, onChange, ...props }, ref) {
    return (
      <Input
        ref={ref}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        className={cn('h-14 text-center text-2xl tracking-[0.5em]', className)}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        {...props}
      />
    )
  }
)
