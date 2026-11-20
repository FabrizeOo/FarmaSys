import type { Db } from '../../db/client'
import { AppError } from '@shared/errors'
import { limaDate } from '@shared/dates'
import { canRunReport, REPORT_PREVIEW_ROWS, REPORTS, type ReportDoc, type ReportId, type ReportQuery } from '@shared/reports'
import { technicalDirectorLabel } from '../../services/settings'
import { resolveBranch, viewerHas, type ReportContext, type ReportViewer } from './common'
import { salesByDocument, salesByProduct, salesByUser, salesDetail, salesRegistry, type BuiltReport } from './sales'
import { expiredAndWriteOffs, purchasesBySupplier, valuedKardex } from './inventory'
import { controlledRegistry, digemidPrices, prescriptionsRegistry } from './regulatory'

/**
 * Construcción del reporte SIN dependencias de Electron: corre en el worker (conexión SQLite propia,
 * de solo lectura) para no congelar el punto de venta con reportes grandes. Los tests la usan directamente.
 */

type Builder = (ctx: ReportContext, director: string | null) => BuiltReport

const BUILDERS: Record<ReportId, Builder> = {
  ventas_detalle: salesDetail,
  ventas_producto: salesByProduct,
  ventas_usuario: salesByUser,
  ventas_comprobante: salesByDocument,
  registro_ventas: salesRegistry,
  compras_proveedor: purchasesBySupplier,
  kardex_valorizado: valuedKardex,
  vencidos_bajas: expiredAndWriteOffs,
  recetas: prescriptionsRegistry,
  controlados: controlledRegistry,
  digemid_precios: digemidPrices
}

/** Documento sin membrete (los datos del emisor se agregan en el proceso main). */
export type ReportCore = Omit<ReportDoc, 'issuer'>

/** Verifica permisos aquí (no solo en la interfaz): costos y utilidades solo viajan con `costos.ver`. */
export function buildReportCore(db: Db, viewer: ReportViewer, q: ReportQuery, now = Date.now()): ReportCore {
  if (!canRunReport(q.reportId, (p) => viewerHas(viewer, p))) {
    throw new AppError('SIN_PERMISO', 'Su usuario no tiene permiso para este reporte.')
  }
  const info = REPORTS[q.reportId]
  // Los filtros que el reporte no admite se ignoran (no deben cambiar el resultado en silencio).
  const query: ReportQuery = {
    ...q,
    userId: (info.filters as readonly string[]).includes('userId') ? q.userId : null,
    supplierId: (info.filters as readonly string[]).includes('supplierId') ? q.supplierId : null
  }
  const branch = resolveBranch(db, viewer, query.branchId)
  const ctx: ReportContext = {
    db,
    viewer,
    q: query,
    branch,
    withCosts: viewerHas(viewer, 'costos.ver'),
    today: limaDate(new Date(now))
  }
  // Lectura consistente: todas las consultas del reporte ven la misma foto de la base.
  const built = db.$client.transaction(() => BUILDERS[query.reportId](ctx, technicalDirectorLabel(db))).deferred()
  return {
    reportId: query.reportId,
    title: info.title,
    from: query.from,
    to: query.to,
    branchId: branch.id,
    branchName: branch.name,
    generatedAt: new Date(now).toISOString(),
    generatedBy: viewer.displayName,
    withCosts: ctx.withCosts,
    ...built
  }
}

/** Recorta cada tabla para la vista previa (los totales se calcularon con todas las filas). */
export function previewOf<T extends Pick<ReportDoc, 'tables'>>(doc: T, maxRows = REPORT_PREVIEW_ROWS): T {
  return {
    ...doc,
    tables: doc.tables.map((t) =>
      t.rows.length <= maxRows ? t : { ...t, rows: t.rows.slice(0, maxRows), flags: t.flags?.slice(0, maxRows), totalRows: t.rows.length }
    )
  }
}
