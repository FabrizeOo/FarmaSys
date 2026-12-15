import { describe, expect, it } from 'vitest'
import { renderCashReportHtml } from '../../src/main/domains/printing/cash-report'
import type { CashMethodLine, CashSessionSummary } from '../../src/shared/cash'
import { SALE_PAYMENT_METHODS, type IssuerInfo } from '../../src/shared/sales'

const issuer: IssuerInfo = {
  ruc: '20123456789', businessName: 'Farmacia Salud S.A.C.', tradeName: 'Botica Salud',
  address: 'Av. Salud 123', phone: null, sanitaryAuthorization: null, technicalDirector: null, logo: null
}
const method = (patch: Partial<CashMethodLine> = {}): CashMethodLine => ({
  method: 'efectivo', openingCents: 0, salesCents: 0, refundsCents: 0, ingresosCents: 0,
  egresosCents: 0, expectedCents: 0, countedCents: null, differenceCents: null, ...patch
})
const summary = (patch: Partial<CashSessionSummary> = {}): CashSessionSummary => ({
  id: 'caja-1', status: 'abierta', userId: 'cajero-1', userName: 'Ana López', terminalName: 'PC principal',
  openedAt: '2026-11-18T02:30:00.000Z', closedAt: null, closedByName: null, closingNotes: null,
  reopenedAt: null, openingCents: 0, salesCount: 3, voidsCount: 1, salesTotalCents: 2360,
  methods: Object.keys(SALE_PAYMENT_METHODS).map((m) => method({ method: m as CashMethodLine['method'] })),
  movements: [], differenceCents: null, ...patch
})

describe('renderCashReportHtml', () => {
  it.each(['80mm', 'A4'] as const)('incluye identidad, fechas de Lima, estadísticas y firmas en %s', async (format) => {
    const html = await renderCashReportHtml(summary(), issuer, format)
    for (const text of ['REPORTE DE CAJA', 'Botica Salud', 'Farmacia Salud S.A.C.', '20123456789',
      'PC principal', 'Ana López', 'Cajero', 'Supervisor', 'N.° de ventas:</strong> 3',
      'N.° de anulaciones:</strong> 1', 'Total de ventas:</strong> S/ 23.60']) expect(html).toContain(text)
    expect(html).toMatch(/17\/11\/2026,?\s+21:30/)
    expect(html).not.toContain('18/11/2026')
  })

  it.each(['80mm', 'A4'] as const)('escapa motivo y todos los textos libres en %s', async (format) => {
    const attack = `<script>alert(1)</script> & "doble" 'simple'`
    const escaped = '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;doble&quot; &#39;simple&#39;'
    const html = await renderCashReportHtml(summary({
      status: 'cerrada', closedAt: '2026-11-18T03:00:00Z', closedByName: attack,
      terminalName: attack, userName: attack, closingNotes: attack, differenceCents: 0,
      movements: [{ id: 'm1', type: 'ingreso', amountCents: 123, reason: attack, userName: attack, occurredAt: '2026-11-18T02:40:00Z' }]
    }), { ...issuer, businessName: attack, tradeName: attack, ruc: attack }, format)
    expect(html).not.toContain('<script>')
    expect(html).not.toContain(attack)
    expect(html.split(escaped)).toHaveLength(10)
  })

  it('marca ABIERTA y reporte parcial, sin inventar contado ni diferencia', async () => {
    const html = await renderCashReportHtml(summary(), issuer, '80mm')
    expect(html).toContain('Estado:</strong> ABIERTA')
    expect(html).toContain('Reporte parcial')
    expect(html).toContain('Cierre:</strong> Pendiente')
    expect(html).toContain('Contado</th><td class="numeric">—')
    expect(html).toContain('Total de diferencias: — · Pendiente de cierre')
    expect(html).not.toContain('Cerrado por:')
  })

  it('muestra cierre, responsable, observaciones y reapertura', async () => {
    const html = await renderCashReportHtml(summary({ status: 'cerrada',
      closedAt: '2026-11-18T04:30:00Z', closedByName: 'María Supervisora', closingNotes: 'Revisado\nConforme',
      reopenedAt: '2026-11-18T03:00:00Z', differenceCents: 0
    }), issuer, 'A4')
    expect(html).toContain('Estado:</strong> CERRADA')
    expect(html).not.toContain('Reporte parcial')
    expect(html).toContain('Cerrado por:</strong> María Supervisora')
    expect(html).toMatch(/Cierre:<\/strong> 17\/11\/2026,?\s+23:30/)
    expect(html).toMatch(/Reabierta:<\/strong> 17\/11\/2026,?\s+22:00/)
    expect(html).toContain('Revisado\nConforme')
  })

  it.each([[123, 'S/ 1.23', 'SOBRANTE'], [-456, '-S/ 4.56', 'FALTANTE'], [0, 'S/ 0.00', 'SIN DIFERENCIA']] as const)(
    'resalta la diferencia %s con su signo y clasificación', async (differenceCents, amount, label) => {
      const html = await renderCashReportHtml(summary({ status: 'cerrada', differenceCents }), issuer, '80mm')
      expect(html).toContain(`<div class="difference">Total de diferencias: ${amount} · ${label}</div>`)
      expect(html).toMatch(/\.difference\s*\{[^}]*font-weight: bold/)
    })

  it.each(['80mm', 'A4'] as const)('siempre incluye efectivo y omite los demás medios en cero en %s', async (format) => {
    const html = await renderCashReportHtml(summary(), issuer, format)
    expect(html).toContain('Efectivo')
    for (const label of ['Yape', 'Plin', 'Tarjeta', 'Transferencia']) expect(html).not.toContain(label)
  })

  it('incluye efectivo incluso si el resumen no trae métodos', async () => {
    expect(await renderCashReportHtml(summary({ methods: [] }), issuer, '80mm')).toContain('Efectivo')
  })

  it.each(['openingCents', 'salesCents', 'refundsCents', 'ingresosCents', 'egresosCents', 'expectedCents', 'countedCents', 'differenceCents'] as const)(
    'conserva un medio con %s distinto de cero aunque su esperado sea cero', async (key) => {
      const html = await renderCashReportHtml(summary({ methods: [method(), method({ method: 'yape', [key]: 100 })] }), issuer, 'A4')
      expect(html).toContain('Yape')
    })

  it.each(['80mm', 'A4'] as const)('imprime las ocho columnas sin recalcular los importes en %s', async (format) => {
    const html = await renderCashReportHtml(summary({ status: 'cerrada', methods: [method({
      openingCents: 1001, salesCents: 2002, refundsCents: 303, ingresosCents: 404,
      egresosCents: 505, expectedCents: 2599, countedCents: 2600, differenceCents: 1
    })], differenceCents: 1 }), issuer, format)
    for (const label of ['Apertura', 'Ventas', 'Devoluciones', 'Ingresos', 'Egresos', 'Esperado', 'Contado', 'Diferencia']) expect(html).toContain(label)
    for (const amount of ['10.01', '20.02', '3.03', '4.04', '5.05', '25.99', '26.00', '0.01']) expect(html).toContain(`S/ ${amount}`)
  })

  it('lista movimientos con hora, usuario, tipo, motivo e importe', async () => {
    const html = await renderCashReportHtml(summary({ movements: [
      { id: '1', type: 'ingreso', amountCents: 1200, userName: 'Ana', reason: 'Reposición de fondo', occurredAt: '2026-11-18T02:40:00Z' },
      { id: '2', type: 'egreso', amountCents: 500, userName: 'Luis', reason: 'Pago de movilidad', occurredAt: '2026-11-18T03:15:00Z' }
    ] }), issuer, '80mm')
    for (const text of ['Ingreso', 'Egreso', 'Ana', 'Luis', 'Reposición de fondo', 'Pago de movilidad', 'S/ 12.00', 'S/ 5.00', '21:40', '22:15']) expect(html).toContain(text)
  })

  it('omite opcionales ausentes sin imprimir null ni undefined', async () => {
    const html = await renderCashReportHtml(summary(), { ...issuer, tradeName: null }, 'A4')
    expect(html).toContain('Sin movimientos')
    expect(html).toContain('Sin observaciones')
    expect(html).not.toContain('Reabierta:')
    expect(html).not.toMatch(/null|undefined/)
  })

  it.each(['80mm', 'A4'] as const)('usa página, estilos locales y política de seguridad como receipt.ts en %s', async (format) => {
    const html = await renderCashReportHtml(summary(), issuer, format)
    expect(html).toContain(format === '80mm' ? '@page { size: 80mm auto; margin: 0; }' : '@page { size: A4; margin: 12mm; }')
    if (format === '80mm') {
      expect(html).toContain('width: 72mm')
      expect(html).toContain('font-family: monospace; font-size: 11px')
    }
    expect(html).toContain('Content-Security-Policy')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('thead { display: table-header-group; }')
    expect(html).not.toMatch(/<(?:script|link|img|iframe)\b|(?:src|href)\s*=/)
  })
})
