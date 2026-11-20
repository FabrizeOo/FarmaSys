import { getDb } from '../../db/client'
import { handle, type HandlerContext } from '../../ipc/registry'
import { writeAudit } from '../../services/audit'
import { heavyWorker } from '../../services/worker-pool'
import { databasePath } from '../../paths'
import { getSession, type Session } from '../../session'
import { AppError } from '@shared/errors'
import { canRunReport, REPORT_PREVIEW_ROWS, type ReportDoc, type ReportQuery } from '@shared/reports'
import { saveWithDialog, sessionOf } from '../products/handlers'
import { reportHtmlToPdf } from '../printing/print'
import { isSessionExpired } from '../auth/service'
import { viewerOf } from './common'
import { reportCatalog, reportFileName, reportFilterOptions, reportIssuer, withIssuer } from './service'

/** Plazo para reportes muy grandes en PCs antiguas (el punto de venta sigue respondiendo mientras tanto). */
const REPORT_TIMEOUT_MS = 180_000

/**
 * Tras un trabajo largo, la sesión que pidió el reporte debe seguir siendo la vigente y con los MISMOS permisos
 * (el reporte se armó con ellos: p. ej. costos solo con `costos.ver`). Si el usuario salió, entró otro o le
 * cambiaron permisos mientras se generaba, el resultado no se entrega ni se guarda.
 */
function assertSameSession(requester: Session, query: ReportQuery): void {
  const live = getSession()
  // Vencida por inactividad aunque el temporizador periódico aún no la haya cerrado.
  if (!live || live.userId !== requester.userId || live.startedAt !== requester.startedAt || isSessionExpired(getDb(), live)) {
    throw new AppError('NO_AUTENTICADO', 'La sesión cambió mientras se generaba el reporte. Ingrese de nuevo y vuelva a generarlo.')
  }
  const same = live.permissions.size === requester.permissions.size && [...requester.permissions].every((p) => live.permissions.has(p))
  if (!same || !canRunReport(query.reportId, (p) => live.permissions.has(p))) {
    throw new AppError('SIN_PERMISO', 'Sus permisos cambiaron mientras se generaba el reporte. Vuelva a generarlo.')
  }
}

/**
 * La vista previa se construye en el worker, con conexión de solo lectura: un kardex de años no congela la venta.
 * El membrete (datos de la farmacia) se agrega aquí.
 */
async function previewReport(ctx: HandlerContext, query: ReportQuery): Promise<ReportDoc> {
  const s = sessionOf(ctx)
  const core = await heavyWorker.run(
    'report.build',
    { dbFile: databasePath(), viewer: viewerOf(s), query, now: Date.now(), previewRows: REPORT_PREVIEW_ROWS },
    REPORT_TIMEOUT_MS
  )
  assertSameSession(s, query)
  return withIssuer(getDb(), core)
}

export function registerReportHandlers(): void {
  handle('reports.catalog', (_i, ctx) => reportCatalog(sessionOf(ctx)))

  handle('reports.filters', (_i, ctx) => {
    const s = sessionOf(ctx)
    if (reportCatalog(s).length === 0) throw new AppError('SIN_PERMISO', 'Su usuario no tiene permiso para ver reportes.')
    return reportFilterOptions(getDb(), s)
  })

  handle('reports.preview', (q, ctx) => previewReport(ctx, q))

  handle('reports.export', async ({ query, format }, ctx) => {
    const s = sessionOf(ctx)
    // El Excel (bytes) y el HTML del PDF se arman en el worker; aquí solo se imprime el PDF y se guarda.
    const file = await heavyWorker.run(
      'report.file',
      { dbFile: databasePath(), viewer: viewerOf(s), query, now: Date.now(), issuer: reportIssuer(getDb(), query.branchId ?? s.branchId), format },
      REPORT_TIMEOUT_MS
    )
    const data =
      format === 'xlsx'
        ? Buffer.from(file.xlsx!)
        : await reportHtmlToPdf(file.html!, { landscape: file.doc.orientation === 'landscape', footerHtml: file.footerHtml! })
    assertSameSession(s, query)
    const saved = await saveWithDialog(
      ctx,
      reportFileName(file.doc, format),
      data,
      format === 'xlsx' ? { name: 'Excel', extensions: ['xlsx'] } : { name: 'PDF', extensions: ['pdf'] },
      // El diálogo puede quedar abierto mucho tiempo (cierre por inactividad): se revalida antes de escribir.
      () => assertSameSession(s, query)
    )
    if (saved.saved) {
      const d = file.doc
      writeAudit(getDb(), {
        userId: s.userId,
        action: 'reporte.exportar',
        entity: 'reports',
        entityId: d.reportId,
        after: { reportId: d.reportId, format, from: d.from, to: d.to, branch: d.branchName, filters: d.filters }
      })
    }
    return saved
  })
}
