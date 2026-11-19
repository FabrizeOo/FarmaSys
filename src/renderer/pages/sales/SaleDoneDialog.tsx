import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { SaleDetail } from '@shared/sales'
import { call, errorMessage } from '@/lib/api'
import { formatMoney } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'

export async function printSale(id: string, format: '80mm' | 'A4'): Promise<void> {
  try {
    const r = await call('sales.print', { id, format })
    if (!r.ok) toast.error(r.error ?? 'No se pudo imprimir.')
  } catch (e) {
    toast.error(errorMessage(e))
  }
}

export async function saveSalePdf(id: string): Promise<void> {
  try {
    const r = await call('sales.pdf', { id })
    if (r.saved) toast.success('PDF guardado')
  } catch (e) {
    toast.error(errorMessage(e))
  }
}

export function SaleDoneDialog({ sale, onClose }: { sale: SaleDetail; onClose: () => void }) {
  const [printing, setPrinting] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>Venta registrada</DialogTitle>
        <DialogDescription>{sale.docLabel}</DialogDescription>
        <p className="text-lg">
          Total {formatMoney(sale.totalCents)}
          {sale.changeCents > 0 && (
            <>
              {' '}
              · <strong className="text-2xl">Vuelto {formatMoney(sale.changeCents)}</strong>
            </>
          )}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="lg"
            disabled={printing}
            onClick={() => {
              setPrinting(true)
              void printSale(sale.id, '80mm').finally(() => setPrinting(false))
            }}
          >
            Imprimir ticket
          </Button>
          <Button size="lg" variant="outline" onClick={() => void saveSalePdf(sale.id)}>
            Guardar PDF A4
          </Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Nueva venta (Enter)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
