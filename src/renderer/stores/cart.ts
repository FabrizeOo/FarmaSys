import { create } from 'zustand'
import type { ProductRow, ProductUnitInfo } from '@shared/catalog'
import type { Customer, PrescriptionInput, SaleDocType } from '@shared/sales'

export interface CartLine {
  key: string
  productId: string
  name: string
  units: ProductUnitInfo[]
  unitId: string
  qty: number
  discountCents: number
  /** Genéricos equivalentes más baratos (por unidad base). */
  cheaper: ProductRow[]
}

interface CartState {
  docType: SaleDocType
  customer: Customer | null
  lines: CartLine[]
  globalDiscountCents: number
  prescription: PrescriptionInput | null
  /** Id de operación: el mismo mientras no se registre la venta (reintentos no duplican). */
  opId: string
  setDocType: (t: SaleDocType) => void
  setCustomer: (c: Customer | null) => void
  add: (line: Omit<CartLine, 'key'>) => void
  update: (key: string, patch: Partial<CartLine>) => void
  remove: (key: string) => void
  setGlobalDiscount: (c: number) => void
  setPrescription: (p: PrescriptionInput | null) => void
  load: (s: Pick<CartState, 'docType' | 'customer' | 'lines' | 'globalDiscountCents'>) => void
  clear: () => void
}

const fresh = () => ({
  docType: 'boleta' as SaleDocType,
  customer: null,
  lines: [] as CartLine[],
  globalDiscountCents: 0,
  prescription: null,
  opId: crypto.randomUUID()
})

export const useCart = create<CartState>((set) => ({
  ...fresh(),
  setDocType: (docType) => set({ docType }),
  setCustomer: (customer) => set({ customer }),
  add: (line) =>
    set((s) => {
      // Escanear dos veces el mismo producto en la misma unidad suma la cantidad.
      const same = s.lines.find((l) => l.productId === line.productId && l.unitId === line.unitId)
      if (same) return { lines: s.lines.map((l) => (l === same ? { ...l, qty: l.qty + line.qty } : l)) }
      return { lines: [...s.lines, { ...line, key: crypto.randomUUID() }] }
    }),
  update: (key, patch) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) })),
  remove: (key) => set((s) => ({ lines: s.lines.filter((l) => l.key !== key) })),
  setGlobalDiscount: (globalDiscountCents) => set({ globalDiscountCents }),
  setPrescription: (prescription) => set({ prescription }),
  load: (st) => set({ ...st, prescription: null, opId: crypto.randomUUID() }),
  clear: () => set(fresh())
}))
