import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { sessionOf } from '../products/handlers'
import {
  annulPurchase,
  getPurchase,
  listPayables,
  listPurchases,
  listSuppliers,
  previewPurchase,
  purchaseProductInfo,
  registerPayment,
  registerPurchase,
  reorderSuggestions,
  saveSupplier
} from './service'

export function registerPurchaseHandlers(): void {
  handle('suppliers.list', (_i, ctx) => {
    const s = sessionOf(ctx)
    return listSuppliers(getDb(), { branchId: s.branchId, withBalances: s.permissions.has('cuentas_pagar.gestionar') })
  })
  handle('suppliers.save', ({ id, data }, ctx) => saveSupplier(getDb(), sessionOf(ctx), id, data))

  handle('purchases.list', (q, ctx) => {
    const s = sessionOf(ctx)
    return listPurchases(getDb(), s.branchId, q, s.permissions.has('costos.ver'))
  })
  handle('purchases.get', ({ id }, ctx) => {
    const s = sessionOf(ctx)
    return getPurchase(getDb(), s.branchId, id, s.permissions.has('costos.ver'))
  })
  // El último costo y el promedio solo se envían con costos.ver (lo que el usuario digita en la compra sí lo ve).
  handle('purchases.productInfo', ({ productId }, ctx) => {
    const s = sessionOf(ctx)
    return purchaseProductInfo(getDb(), s.branchId, productId, s.permissions.has('costos.ver'))
  })
  handle('purchases.preview', (input) => previewPurchase(getDb(), input))
  handle('purchases.register', (input, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    const id = registerPurchase(db, s, input, { canEditPrices: s.permissions.has('precios.editar') })
    return getPurchase(db, s.branchId, id, s.permissions.has('costos.ver'))
  })
  handle('purchases.annul', (input, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    annulPurchase(db, s, input)
    return getPurchase(db, s.branchId, input.purchaseId, s.permissions.has('costos.ver'))
  })
  handle('purchases.reorder', (_i, ctx) => reorderSuggestions(getDb(), sessionOf(ctx).branchId))

  handle('payables.list', ({ includePaid }, ctx) => listPayables(getDb(), sessionOf(ctx).branchId, includePaid))
  handle('payables.pay', (input, ctx) => {
    const s = sessionOf(ctx)
    registerPayment(getDb(), s, input)
    return listPayables(getDb(), s.branchId, false)
  })
}
