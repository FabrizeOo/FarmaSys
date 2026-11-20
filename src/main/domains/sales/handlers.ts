import { getDb } from '../../db/client'
import { ensureReversalAuthority } from '../../sync/runtime'
import { handle } from '../../ipc/registry'
import { getSetting, setSetting } from '../../services/settings'
import { sessionOf, saveWithDialog } from '../products/handlers'
import { htmlToPdf, listPrinters, printHtml } from '../printing/print'
import { renderReceiptHtml } from '../printing/receipt'
import {
  currentCashSession,
  deleteHeld,
  getSale,
  assertCanView,
  holdSale,
  issuerInfo,
  listHeld,
  listSales,
  openCashSession,
  previewCart,
  registerSale,
  saveCustomer,
  searchCustomers,
  voidSale
} from './service'

const CONSULT_URL = 'https://e-consulta.sunat.gob.pe'

export function registerSalesHandlers(): void {
  handle('cash.current', (_i, ctx) => currentCashSession(getDb(), sessionOf(ctx)))
  handle('cash.open', ({ openingCents }, ctx) => openCashSession(getDb(), sessionOf(ctx), openingCents))

  handle('sales.preview', (input, ctx) => previewCart(getDb(), sessionOf(ctx), input))
  handle('sales.register', (input, ctx) => {
    const s = sessionOf(ctx)
    const id = registerSale(getDb(), s, input)
    return getSale(getDb(), s.branchId, id)
  })
  const viewer = (ctx: Parameters<typeof sessionOf>[0]) => {
    const s = sessionOf(ctx)
    return { s, v: { userId: s.userId, all: s.permissions.has('caja.ver_todas') } }
  }
  handle('sales.get', ({ id }, ctx) => {
    const { s, v } = viewer(ctx)
    assertCanView(getDb(), s.branchId, id, v)
    return getSale(getDb(), s.branchId, id)
  })
  handle('sales.list', ({ date, mine }, ctx) => {
    const s = sessionOf(ctx)
    // Sin caja.ver_todas solo se listan las ventas propias.
    const onlyMine = mine || !s.permissions.has('caja.ver_todas')
    return listSales(getDb(), s.branchId, date, onlyMine ? s.userId : null)
  })
  handle('sales.void', async (input, ctx) => {
    const s = sessionOf(ctx)
    // Con nube: una venta de otra PC solo se anula en línea, tras reclamarla (antes de tocar SQLite).
    await ensureReversalAuthority(getDb(), input.saleId, s.terminalId)
    voidSale(getDb(), s, input)
    return getSale(getDb(), s.branchId, input.saleId)
  })

  handle('sales.print', async ({ id, format }, ctx) => {
    const { s, v } = viewer(ctx)
    const db = getDb()
    assertCanView(db, s.branchId, id, v)
    const html = await renderReceiptHtml(getSale(db, s.branchId, id), issuerInfo(db, s.branchId), format, { consultUrl: CONSULT_URL })
    const printer = getSetting<string | null>(db, 'impresora_tickets', null)
    return printHtml(html, { deviceName: printer, format, silent: printer !== null })
  })
  handle('sales.pdf', async ({ id }, ctx) => {
    const { s, v } = viewer(ctx)
    const db = getDb()
    assertCanView(db, s.branchId, id, v)
    const sale = getSale(db, s.branchId, id)
    const pdf = await htmlToPdf(await renderReceiptHtml(sale, issuerInfo(db, s.branchId), 'A4', { consultUrl: CONSULT_URL }), 'A4')
    return saveWithDialog(ctx, `${sale.docLabel}.pdf`, pdf, { name: 'PDF', extensions: ['pdf'] })
  })

  handle('printing.config', async () => ({ printers: await listPrinters(), selected: getSetting<string | null>(getDb(), 'impresora_tickets', null) }))
  handle('printing.save', ({ printer }) => setSetting(getDb(), 'impresora_tickets', printer))

  handle('sales.held', (_i, ctx) => listHeld(getDb(), sessionOf(ctx)))
  handle('sales.hold', (input, ctx) => holdSale(getDb(), sessionOf(ctx), input))
  handle('sales.deleteHeld', ({ id }, ctx) => deleteHeld(getDb(), sessionOf(ctx), id))

  handle('customers.search', ({ q }) => searchCustomers(getDb(), q))
  handle('customers.save', (input, ctx) => saveCustomer(getDb(), sessionOf(ctx), input, new Date().toISOString()))
}
