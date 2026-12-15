import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { canRunReport, REPORT_IDS, REPORTS, type ReportCatalogItem, type ReportDoc, type ReportFilterOptions, type ReportIssuer, type ReportQuery } from '@shared/reports'
import { getSetting } from '../../services/settings'
import { issuerInfo } from '../sales/service'
import { viewerOf } from './common'
import { buildReportCore, previewOf, type ReportCore } from './core'

export { previewOf }

export function reportCatalog(session: Session): ReportCatalogItem[] {
  return REPORT_IDS.filter((id) => canRunReport(id, (p) => session.permissions.has(p))).map((id) => {
    const r = REPORTS[id]
    return { id, title: r.title, description: r.description, group: r.group, filters: r.filters, monthly: 'monthly' in r && r.monthly === true }
  })
}

export function reportFilterOptions(db: Db, session: Session): ReportFilterOptions {
  const sql = db.$client
  const branches = sql.prepare('SELECT id, name FROM branches WHERE deleted_at IS NULL ORDER BY is_main DESC, name').all() as { id: string; name: string }[]
  const users = sql.prepare('SELECT id, full_name AS name FROM profiles WHERE deleted_at IS NULL ORDER BY full_name').all() as { id: string; name: string }[]
  const suppliers = session.permissions.has('compras.ver')
    ? (sql.prepare('SELECT id, business_name AS name FROM suppliers WHERE deleted_at IS NULL ORDER BY business_name').all() as { id: string; name: string }[])
    : []
  return {
    branches: session.role === 'admin' ? branches : branches.filter((b) => b.id === session.branchId),
    users,
    suppliers
  }
}

/** Datos de la farmacia para el membrete (sucursal del reporte). */
export function reportIssuer(db: Db, branchId: string): ReportIssuer {
  const i = issuerInfo(db, branchId)
  return {
    businessName: i.businessName || getSetting<string>(db, 'nombre_comercial', '') || 'Farmacia',
    tradeName: i.tradeName,
    ruc: i.ruc,
    address: i.address,
    sanitaryAuthorization: i.sanitaryAuthorization,
    technicalDirector: i.technicalDirector,
    logo: i.logo
  }
}

/** Agrega el membrete al documento construido (en el main o en el worker). */
export function withIssuer<T extends Pick<ReportCore, 'branchId'>>(db: Db, core: T): T & { issuer: ReportIssuer } {
  return { ...core, issuer: reportIssuer(db, core.branchId) }
}

/** Reporte completo en el hilo actual (tests y uso directo). La app lo construye en el worker. */
export function buildReport(db: Db, session: Session, q: ReportQuery, now = Date.now()): ReportDoc {
  const core = buildReportCore(db, viewerOf(session), q, now)
  return withIssuer(db, core)
}

/** Nombre de archivo seguro: "Ventas detalladas 2026-11-01 al 2026-11-19". */
export function reportFileName(doc: Pick<ReportDoc, 'title' | 'from' | 'to'>, ext: 'xlsx' | 'pdf'): string {
  const period = doc.from === doc.to ? doc.from : `${doc.from} al ${doc.to}`
  return `${doc.title} ${period}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) + `.${ext}`
}
