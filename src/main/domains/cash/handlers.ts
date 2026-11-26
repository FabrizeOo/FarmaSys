import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { getSetting } from '../../services/settings'
import { limaDate } from '@shared/dates'
import { saveWithDialog, sessionOf } from '../products/handlers'
import { renderCashReportHtml } from '../printing/cash-report'
import { htmlToPdf, printHtml } from '../printing/print'
import { currentCashSession, issuerInfo } from '../sales/service'
import { runBackup } from '../backup/handlers'
import { addCashMovement, cashHistory, cashSummary, closeCashSession, reopenCashSession } from './service'

export function registerCashHandlers(): void {
  handle('cash.summary', ({ sessionId }, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    const id = sessionId ?? currentCashSession(db, s)?.id ?? null
    return id ? cashSummary(db, s, id) : null
  })
  handle('cash.movement', (input, ctx) => addCashMovement(getDb(), sessionOf(ctx), input))
  handle('cash.close', (input, ctx) => {
    const summary = closeCashSession(getDb(), sessionOf(ctx), input)
    // Respaldo local al cerrar caja (en segundo plano: el cierre no espera la copia).
    void runBackup('cierre_caja')
    return summary
  })
  handle('cash.reopen', (input, ctx) => reopenCashSession(getDb(), sessionOf(ctx), input))
  handle('cash.history', (q, ctx) => cashHistory(getDb(), sessionOf(ctx), q))
  handle('cash.filters', (_i, ctx) => {
    const db = getDb()
    const branchId = sessionOf(ctx).branchId
    return {
      users: db.$client
        .prepare('SELECT DISTINCT p.id, p.full_name AS name FROM cash_sessions c JOIN profiles p ON p.id = c.user_id WHERE c.branch_id = ? ORDER BY name')
        .all(branchId) as { id: string; name: string }[],
      terminals: db.$client.prepare('SELECT id, name FROM terminals WHERE branch_id = ? AND deleted_at IS NULL ORDER BY name').all(branchId) as {
        id: string
        name: string
      }[]
    }
  })
  handle('cash.print', async ({ sessionId, format }, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    const html = await renderCashReportHtml(cashSummary(db, s, sessionId), issuerInfo(db, s.branchId), format)
    const printer = getSetting<string | null>(db, 'impresora_tickets', null)
    return printHtml(html, { deviceName: format === '80mm' ? printer : null, format, silent: format === '80mm' && printer !== null })
  })
  handle('cash.pdf', async ({ sessionId }, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    const summary = cashSummary(db, s, sessionId)
    const pdf = await htmlToPdf(await renderCashReportHtml(summary, issuerInfo(db, s.branchId), 'A4'), 'A4')
    const name = `Caja ${summary.userName} ${limaDate(new Date(summary.openedAt))}.pdf`.replace(/[\\/:*?"<>|]+/g, ' ')
    return saveWithDialog(ctx, name, pdf, { name: 'PDF', extensions: ['pdf'] })
  })
}
