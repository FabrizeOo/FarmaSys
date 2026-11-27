import { getDb } from '../../db/client'
import { assertSessionStill } from '../../session-guard'
import { handle } from '../../ipc/registry'
import { getSetting } from '../../services/settings'
import { limaDate } from '@shared/dates'
import { getProduct, viewContext } from '../products/service'
import { saveWithDialog, sessionOf } from '../products/handlers'
import { buildKardexWorkbook } from './kardex-excel'
import {
  addCountLot,
  alertCounts,
  cancelCount,
  confirmCount,
  countApprovalData,
  getCount,
  inventoryAlerts,
  kardex,
  listCounts,
  registerAdjustment,
  registerInitialStock,
  setCounted,
  startCount
} from './service'

export function registerInventoryHandlers(): void {
  handle('inventory.alerts', (_i, ctx) => inventoryAlerts(getDb(), sessionOf(ctx).branchId))
  handle('inventory.alertCounts', (_i, ctx) => alertCounts(getDb(), sessionOf(ctx).branchId))

  handle('inventory.kardex', (q, ctx) => {
    const s = sessionOf(ctx)
    return kardex(getDb(), s.branchId, q, s.permissions.has('costos.ver'))
  })

  handle('inventory.exportKardex', async (q, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    const costs = s.permissions.has('costos.ver')
    const page = kardex(db, s.branchId, q, costs)
    const pharmacyName = getSetting<string>(db, 'nombre_comercial', '') || getSetting<string>(db, 'razon_social', 'Farmacia')
    const data = await buildKardexWorkbook(page, { pharmacyName, generatedAt: new Date().toISOString() })
    const safeName = page.productName.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 60).trim()
    // El Excel lleva costos si el usuario los ve: se revalida la sesión tras armarlo y tras el diálogo.
    const still = () => assertSessionStill(s, { permissions: costs ? ['costos.ver'] : [] })
    still()
    return saveWithDialog(ctx, `Kardex ${safeName} ${limaDate()}.xlsx`, data, undefined, still)
  })

  handle('inventory.adjust', (input, ctx) => registerAdjustment(getDb(), sessionOf(ctx), input))

  handle('inventory.initialStock', (input, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    registerInitialStock(db, s, input, s.permissions.has('costos.ver'))
    return getProduct(db, viewContext(s), input.productId)
  })

  handle('counts.list', (_i, ctx) => listCounts(getDb(), sessionOf(ctx).branchId))
  handle('counts.start', (scope, ctx) => {
    const s = sessionOf(ctx)
    const id = startCount(getDb(), s, scope)
    return getCount(getDb(), s.branchId, id)
  })
  handle('counts.get', ({ id }, ctx) => getCount(getDb(), sessionOf(ctx).branchId, id))
  handle('counts.setCounted', ({ countId, itemId, countedBase }, ctx) => setCounted(getDb(), sessionOf(ctx), countId, itemId, countedBase))
  handle('counts.addLot', ({ countId, productId, lotCode, expiryDate }, ctx) => {
    const s = sessionOf(ctx)
    addCountLot(getDb(), s, countId, productId, lotCode, expiryDate)
    return getCount(getDb(), s.branchId, countId)
  })
  handle('counts.approvalPayload', ({ countId }, ctx) => {
    getCount(getDb(), sessionOf(ctx).branchId, countId)
    return countApprovalData(getDb(), countId)
  })
  handle('counts.confirm', ({ countId, approvalId }, ctx) => confirmCount(getDb(), sessionOf(ctx), countId, approvalId))
  handle('counts.cancel', ({ countId }, ctx) => cancelCount(getDb(), sessionOf(ctx), countId))
}
