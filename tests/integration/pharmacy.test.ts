import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectImageMime, getPharmacy, pharmacyLogo, savePharmacy, setPharmacyLogo } from '../../src/main/domains/pharmacy/service'
import { issuerInfo } from '../../src/main/domains/sales/service'
import { renderReceiptHtml } from '../../src/main/domains/printing/receipt'
import { renderCashReportHtml } from '../../src/main/domains/printing/cash-report'
import { renderReportHtml } from '../../src/main/domains/reports/pdf'
import { buildReportWorkbook } from '../../src/main/domains/reports/excel'
import { getSetting, setSetting } from '../../src/main/services/settings'
import { AppError } from '../../src/shared/errors'
import { LOGO_MAX_BYTES, pharmacyInputSchema, type PharmacyInput } from '../../src/shared/pharmacy'
import type { SaleDetail } from '../../src/shared/sales'
import type { CashSessionSummary } from '../../src/shared/cash'
import type { ReportDoc } from '../../src/shared/reports'
import { AT, authDb } from './helpers/auth-db'

// PNG 1x1 completo para exportacion; JPEG minimo para deteccion por firma.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5N8AAAAASUVORK5CYII=', 'base64')
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 2, 1, 1, 0x11, 0, 0xff, 0xd9])
const dataUrl = (bytes = PNG, mime = 'image/png') => `data:${mime};base64,${bytes.toString('base64')}`
const input = (patch: Partial<PharmacyInput> = {}) => pharmacyInputSchema.parse({
  razonSocial: ' Farmacia Nueva SAC ', nombreComercial: ' Botica Nueva ',
  direccionFiscal: ' Av. Fiscal 123 ', direccionLocal: ' Jr. Local 456 ',
  distrito: ' Miraflores ', telefono: ' 015551234 ', autorizacionSanitaria: ' AS-123 ',
  directorTecnico: { nombre: ' Ana Farmaceutica ', cqfp: ' CQ-123 ' }, ...patch
})

describe('farmacia: SQLite migrada, datos y logo', () => {
  let fixture: Awaited<ReturnType<typeof authDb>>
  const db = () => fixture.db
  const sql = () => db().$client
  type AuditRow = { action: string; user_id: string; entity: string; entity_id: string; before: string | null; after: string | null; occurred_at: string }
  const audits = () => sql().prepare("SELECT * FROM audit_log WHERE action LIKE 'farmacia.%' ORDER BY rowid").all() as AuditRow[]

  beforeEach(async () => {
    fixture = await authDb()
    setSetting(db(), 'ruc', '20100070970')
    setSetting(db(), 'razon_social', 'Farmacia Original SAC')
    setSetting(db(), 'nombre_comercial', 'Botica Original')
    setSetting(db(), 'direccion_fiscal', 'Av. Fiscal Original 100')
    setSetting(db(), 'director_tecnico', { nombre: 'Director Original', cqfp: '12345' })
  })
  afterEach(() => fixture?.close())

  it.each([
    ['PNG', PNG, 'image/png'], ['JPEG', JPEG, 'image/jpeg']
  ])('detecta y guarda %s por firma aunque la extension sea incorrecta', (_name, bytes, mime) => {
    expect(detectImageMime(bytes)).toBe(mime)
    setPharmacyLogo(db(), 'owner', bytes, 'logo.txt')
    expect(pharmacyLogo(db())).toBe(dataUrl(bytes, mime))
    expect(getPharmacy(db(), 'branch').logo).toBe(dataUrl(bytes, mime))
    expect(getSetting(db(), 'logo_farmacia', null)).toEqual({ mime, base64: bytes.toString('base64') })
    const rows = audits()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ action: 'farmacia.logo', user_id: 'owner', entity: 'settings', entity_id: 'logo_farmacia', before: null })
    expect(JSON.parse(rows[0]!.after!)).toEqual({ fileName: 'logo.txt', bytes: bytes.length, mime })
    expect(JSON.stringify(rows)).not.toContain(bytes.toString('base64'))
    expect(JSON.stringify(rows)).not.toMatch(/base64|data:image/)
  })

  it.each([
    ['GIF', Buffer.from('GIF89a')], ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['texto', Buffer.from('esto no es una imagen')], ['vacio', Buffer.alloc(0)],
    ['PNG truncado', PNG.subarray(0, 7)], ['JPEG truncado', JPEG.subarray(0, 2)]
  ])('rechaza %s aun con extension .png, sin cambiar logo ni auditar', (_name, bytes) => {
    setPharmacyLogo(db(), 'owner', PNG, 'original.png')
    const before = audits()
    expect(detectImageMime(bytes)).toBeNull()
    expect(() => setPharmacyLogo(db(), 'owner', bytes, 'enganoso.png')).toThrow(AppError)
    expect(() => setPharmacyLogo(db(), 'owner', bytes, 'enganoso.png')).toThrow(expect.objectContaining({ code: 'VALIDACION' }))
    expect(pharmacyLogo(db())).toBe(dataUrl())
    expect(audits()).toEqual(before)
  })

  it('acepta exactamente 256 KB y rechaza un byte mas sin modificar el ajuste', () => {
    expect(LOGO_MAX_BYTES).toBe(256 * 1024)
    const boundary = Buffer.alloc(256 * 1024)
    PNG.copy(boundary)
    setPharmacyLogo(db(), 'owner', boundary, 'limite.png')
    expect(pharmacyLogo(db())).toBe(dataUrl(boundary))
    const before = audits()
    const oversized = Buffer.concat([boundary, Buffer.from([0])])
    expect(detectImageMime(oversized)).toBe('image/png')
    expect(() => setPharmacyLogo(db(), 'owner', oversized, 'grande.png')).toThrow(expect.objectContaining({ code: 'VALIDACION' }))
    expect(pharmacyLogo(db())).toBe(dataUrl(boundary))
    expect(audits()).toEqual(before)
  })

  it('borra con null y audita farmacia.logo_quitar sin contenido de imagen', () => {
    setPharmacyLogo(db(), 'owner', PNG, 'logo.png')
    setPharmacyLogo(db(), 'owner', null, null)
    expect(pharmacyLogo(db())).toBeNull()
    expect(getSetting(db(), 'logo_farmacia', 'ausente')).toBeNull()
    expect(audits().map(row => row.action)).toEqual(['farmacia.logo', 'farmacia.logo_quitar'])
    expect(audits()[1]).toMatchObject({ user_id: 'owner', entity_id: 'logo_farmacia', before: null, after: null })
    expect(JSON.stringify(audits())).not.toContain(PNG.toString('base64'))
    expect(JSON.stringify(audits())).not.toMatch(/base64|data:image/)
  })

  it('sin ajuste devuelve null', () => {
    expect(pharmacyLogo(db())).toBeNull()
  })

  it.each([
    null, {}, { mime: 'image/png', base64: 42 }, { mime: 'image/png', base64: '' },
    { mime: 'image/png', base64: `${PNG.toString('base64')}!` },
    { mime: 'image/png', base64: ` ${PNG.toString('base64')}` },
    { mime: 'image/png', base64: 'A' },
    { mime: 'image/png', base64: Buffer.from('GIF89a').toString('base64') },
    { mime: 'image/jpeg', base64: Buffer.from('<svg/>').toString('base64') },
    { mime: 'image/png', base64: Buffer.concat([PNG, Buffer.alloc(256 * 1024)]).toString('base64') }
  ])('ignora ajuste manipulado o no imagen (%#)', stored => {
    setSetting(db(), 'logo_farmacia', stored)
    expect(pharmacyLogo(db())).toBeNull()
  })

  it.each([
    [PNG, 'image/jpeg', 'image/png'], [JPEG, 'image/png', 'image/jpeg'], [PNG, 'image/svg+xml', 'image/png']
  ])('revalida firma y usa el MIME detectado, ignorando el declarado (%#)', (bytes, storedMime, detected) => {
    setSetting(db(), 'logo_farmacia', { mime: storedMime, base64: bytes.toString('base64') })
    expect(pharmacyLogo(db())).toBe(dataUrl(bytes, detected))
  })

  // Corregido: se exige base64 canónico.
  it('rechaza base64 manipulado con un caracter alfabetico sobrante', () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0])
    setSetting(db(), 'logo_farmacia', { mime: 'image/png', base64: `${bytes.toString('base64')}A` })
    expect(pharmacyLogo(db())).toBeNull()
  })

  it('guarda y relee todos los datos, conserva RUC y logo y audita antes/despues sin logo', () => {
    setPharmacyLogo(db(), 'owner', PNG, 'logo.png')
    const before = getPharmacy(db(), 'branch')
    const parsed = input()
    const saved = savePharmacy(db(), 'owner', 'branch', parsed, AT)
    expect(saved).toEqual({ ...parsed, ruc: '20100070970', branchName: 'Sucursal de prueba', logo: dataUrl() })
    expect(getPharmacy(db(), 'branch')).toEqual(saved)
    for (const [key, value] of Object.entries({ razon_social: 'Farmacia Nueva SAC', nombre_comercial: 'Botica Nueva', direccion_fiscal: 'Av. Fiscal 123', director_tecnico: { nombre: 'Ana Farmaceutica', cqfp: 'CQ-123' }, ruc: '20100070970' })) {
      expect(getSetting(db(), key, null)).toEqual(value)
    }
    expect(sql().prepare('SELECT address, district, phone, sanitary_authorization, updated_at, synced_at FROM branches WHERE id = ?').get('branch')).toEqual({
      address: 'Jr. Local 456', district: 'Miraflores', phone: '015551234', sanitary_authorization: 'AS-123', updated_at: AT, synced_at: null
    })
    const row = audits().find(a => a.action === 'farmacia.actualizar')!
    expect(row).toMatchObject({ user_id: 'owner', entity: 'settings', entity_id: 'farmacia', occurred_at: AT })
    const { logo: _logo, ...expectedBefore } = before
    expect(JSON.parse(row.before!)).toEqual(expectedBefore)
    expect(JSON.parse(row.after!)).toEqual(parsed)
    expect(JSON.parse(row.before!)).not.toHaveProperty('logo')
    expect(JSON.parse(row.after!)).not.toHaveProperty('logo')
    expect(JSON.stringify(row)).not.toContain(PNG.toString('base64'))
  })

  it.each(['', '   ', null])('normaliza opcionales vacios a null y los persiste (%s)', empty => {
    const parsed = input({ direccionLocal: empty, distrito: empty, telefono: empty, autorizacionSanitaria: empty })
    const expected = { direccionLocal: null, distrito: null, telefono: null, autorizacionSanitaria: null }
    expect(parsed).toMatchObject(expected)
    savePharmacy(db(), 'owner', 'branch', parsed, AT)
    expect(getPharmacy(db(), 'branch')).toMatchObject(expected)
    expect(sql().prepare('SELECT address, district, phone, sanitary_authorization FROM branches WHERE id = ?').get('branch')).toEqual({ address: null, district: null, phone: null, sanitary_authorization: null })
  })

  it.each(['inexistente', 'eliminada'])('get/save rechazan sucursal %s con NO_ENCONTRADO sin escribir', branchId => {
    if (branchId === 'eliminada') sql().prepare('UPDATE branches SET deleted_at = ? WHERE id = ?').run(AT, 'branch')
    const id = branchId === 'eliminada' ? 'branch' : branchId
    const settings = sql().prepare('SELECT * FROM settings ORDER BY key').all()
    for (const run of [() => getPharmacy(db(), id), () => savePharmacy(db(), 'owner', id, input(), AT)]) {
      expect(run).toThrow(AppError)
      expect(run).toThrow(expect.objectContaining({ code: 'NO_ENCONTRADO' }))
    }
    expect(sql().prepare('SELECT * FROM settings ORDER BY key').all()).toEqual(settings)
    expect(audits()).toEqual([])
  })

  it('issuerInfo devuelve logo, direccion del local y alternativa fiscal si es null', () => {
    setPharmacyLogo(db(), 'owner', PNG, 'logo.png')
    savePharmacy(db(), 'owner', 'branch', input(), AT)
    expect(issuerInfo(db(), 'branch')).toMatchObject({ logo: dataUrl(), address: 'Jr. Local 456, Miraflores' })
    savePharmacy(db(), 'owner', 'branch', input({ direccionLocal: null }), AT)
    expect(issuerInfo(db(), 'branch')).toMatchObject({ logo: dataUrl(), address: 'Av. Fiscal 123, Miraflores' })
    setPharmacyLogo(db(), 'owner', null, null)
    expect(issuerInfo(db(), 'branch').logo).toBeNull()
  })
})

// Fixtures de presentacion independientes: no simulan los renderizadores ni ExcelJS.
const sale: SaleDetail = {
  id: 'venta', docType: 'nota_venta', docLabel: 'NV01-00000001', series: 'NV01', number: 1,
  issuedAt: AT, issueDate: '2026-11-13', customerDocType: null, customerDocNumber: null,
  customerName: null, customerAddress: null, grossCents: 100, discountCents: 0,
  opGravadasCents: 0, opExoneradasCents: 100, opInafectasCents: 0, igvCents: 0,
  totalCents: 100, igvRateBp: 1800, paidCents: 100, changeCents: 0,
  payments: [{ method: 'efectivo', amountCents: 100, reference: null }],
  lines: [{ lineNo: 1, productName: 'Producto', unitName: 'Unidad', qtyUnits: 1, unitPriceCents: 100,
    discountCents: 0, totalCents: 100, baseCents: 100, igvCents: 0, sunatAffectationCode: '20', lots: [] }],
  userName: 'Ana', voided: false, voidReason: null, einvoiceStatus: null, qrText: null, refSaleLabel: null
}
const cash: CashSessionSummary = {
  id: 'caja', status: 'abierta', userId: 'owner', userName: 'Ana', terminalName: 'PC',
  openedAt: AT, closedAt: null, closedByName: null, closingNotes: null, reopenedAt: null,
  openingCents: 0, salesCount: 0, voidsCount: 0, salesTotalCents: 0, methods: [], movements: [], differenceCents: null
}
function report(logo: string | null): ReportDoc {
  return {
    reportId: 'ventas_detalle', title: 'Ventas', subtitle: null, from: '2026-11-13', to: '2026-11-13',
    branchId: 'branch', branchName: 'Principal', generatedAt: AT, generatedBy: 'Ana',
    issuer: { businessName: 'Farmacia', tradeName: 'Botica', ruc: '20100070970', address: 'Av. Fiscal 123',
      sanitaryAuthorization: null, technicalDirector: null, logo },
    filters: [], summary: [], notes: [], signatures: [], orientation: 'portrait', withCosts: false,
    tables: [{ title: 'Detalle', columns: [
      { header: 'Producto', type: 'text', width: 24 }, { header: 'Unidad', type: 'text', width: 16 },
      { header: 'Cantidad', type: 'int', width: 12 }, { header: 'Total', type: 'money', width: 16 }
    ], rows: [['Producto', 'Unidad', 1, 100]], empty: 'Sin datos' }]
  }
}

describe('logo en comprobantes y reportes', () => {
  it.each(['80mm', 'A4'] as const)('receipt y caja incluyen img solo si hay logo en %s', async format => {
    for (const logo of [dataUrl(), dataUrl(JPEG, 'image/jpeg'), null]) {
      const issuer = { ...report(logo).issuer, phone: null }
      const htmls = await Promise.all([renderReceiptHtml(sale, issuer, format), renderCashReportHtml(cash, issuer, format)])
      for (const html of htmls) {
        if (logo) {
          expect(html.match(/<img\b[^>]*class="logo"[^>]*>/g)).toHaveLength(1)
          expect(html).toContain(`src="${logo}"`)
        } else expect(html).not.toMatch(/<img\b[^>]*class="logo"/)
      }
    }
  })

  it.each([dataUrl(), dataUrl(JPEG, 'image/jpeg'), null])('PDF incluye logo condicional y CSP permite data URL (%#)', logo => {
    const html = renderReportHtml(report(logo))
    expect(html).toContain('Content-Security-Policy')
    expect(html).toContain('img-src data:')
    if (logo) {
      expect(html.match(/<img\b[^>]*class="logo"[^>]*>/g)).toHaveLength(1)
      expect(html).toContain(`src="${logo}"`)
    } else expect(html).not.toMatch(/<img\b[^>]*class="logo"/)
  })

  it.each([
    [dataUrl(), 'png', PNG], [dataUrl(JPEG, 'image/jpeg'), 'jpeg', JPEG]
  ])('Excel serializa una imagen y su anclaje (%#)', async (logo, extension, bytes) => {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(Uint8Array.from(await buildReportWorkbook(report(logo))).buffer)
    expect(wb.model.media).toHaveLength(1)
    expect(wb.model.media![0]).toMatchObject({ type: 'image', extension })
    expect(Buffer.from(wb.model.media![0]!.buffer!)).toEqual(bytes)
    expect(wb.worksheets).toHaveLength(1)
    expect(wb.worksheets[0]!.getImages()).toHaveLength(1)
  })

  it.each([null, 'data:image/gif;base64,R0lGODlh', 'javascript:alert(1)', 'data:image/png;base64,@@@', 'data:image/png;base64,YQ=='])('Excel omite logo ausente, URL invalido o sin dimensiones (%#)', async logo => {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(Uint8Array.from(await buildReportWorkbook(report(logo))).buffer)
    expect(wb.model.media ?? []).toHaveLength(0)
    expect(wb.worksheets[0]!.getImages()).toHaveLength(0)
  })
})
