import { describe, expect, it } from 'vitest'
import { renderReceiptHtml } from '../../src/main/domains/printing/receipt'
import type { IssuerInfo, SaleDetail } from '@shared/sales'

const issuer: IssuerInfo = {
  ruc: '20123456789',
  businessName: 'Farmacia Salud S.A.C.',
  tradeName: 'Botica Salud',
  address: 'Av. Salud 123, Lima',
  phone: '01 5551234',
  sanitaryAuthorization: 'AS-12345',
  technicalDirector: 'Q.F. María Pérez · CQFP 12345',
  logo: null
}

function sale(overrides: Partial<SaleDetail> = {}): SaleDetail {
  return {
    id: 'venta-1', docType: 'boleta', docLabel: 'B001-00000042', series: 'B001', number: 42,
    issuedAt: '2026-11-18T02:30:00.000Z', issueDate: '2026-11-17',
    customerDocType: 'DNI', customerDocNumber: '12345678', customerName: 'Ana López',
    customerAddress: 'Jr. Cliente 456, Lima',
    grossCents: 2500, discountCents: 140, opGravadasCents: 2000,
    opExoneradasCents: 0, opInafectasCents: 0, igvCents: 360, totalCents: 2360,
    igvRateBp: 1800, paidCents: 2500, changeCents: 140,
    payments: [
      { method: 'efectivo', amountCents: 1360, reference: null },
      { method: 'yape', amountCents: 1000, reference: 'YAPE-123' }
    ],
    lines: [{
      lineNo: 1, productName: 'Paracetamol 500 mg', unitName: 'Blíster', qtyUnits: 2,
      unitPriceCents: 1250, discountCents: 140, totalCents: 2360,
      baseCents: 2000, igvCents: 360, sunatAffectationCode: '10', lots: []
    }],
    userName: 'Cajero Uno', voided: false, voidReason: null,
    einvoiceStatus: 'pendiente', qrText: null, refSaleLabel: null,
    ...overrides
  }
}

describe('renderReceiptHtml', () => {
  it.each([
    ['boleta', 'BOLETA DE VENTA ELECTRÓNICA'],
    ['factura', 'FACTURA ELECTRÓNICA'],
    ['nota_credito', 'NOTA DE CRÉDITO ELECTRÓNICA'],
    ['nota_venta', 'NOTA DE VENTA']
  ] as const)('imprime la denominación de %s', async (docType, expected) => {
    const html = await renderReceiptHtml(sale({ docType, docLabel: 'Etiqueta que no decide la denominación' }), issuer, '80mm')
    expect(html).toContain(`<h2>${expected}</h2>`)
    if (docType !== 'nota_venta') expect(html).toContain(`Representación impresa de la ${expected}`)
  })

  it.each(['80mm', 'A4'] as const)('imprime serie, número, total y letras en %s', async (format) => {
    const html = await renderReceiptHtml(sale(), issuer, format)
    expect(html).toContain('B001-00000042')
    expect(html).toContain('<span>TOTAL A PAGAR</span><span>S/ 23.60</span>')
    expect(html).toContain('SON: VEINTITRÉS CON 60/100 SOLES')
    expect(html).toContain('Paracetamol 500 mg')
    expect(html).toContain('Blíster')
    expect(html).toContain('S/ 12.50')
    expect(html).toContain('S/ 1.40')
  })

  it('incluye los datos del emisor y datos sanitarios opcionales', async () => {
    const html = await renderReceiptHtml(sale(), issuer, 'A4')
    for (const text of [
      '20123456789', 'Farmacia Salud S.A.C.', 'Botica Salud', 'Av. Salud 123, Lima',
      'N° autorización sanitaria', 'AS-12345', 'Director Técnico', 'Q.F. María Pérez · CQFP 12345'
    ]) expect(html).toContain(text)
  })

  it('omite datos opcionales ausentes y muestra público en general sin documento', async () => {
    const html = await renderReceiptHtml(sale({ customerName: null, customerDocType: null, customerDocNumber: null }), {
      ...issuer, tradeName: null, phone: null, sanitaryAuthorization: null, technicalDirector: null
    }, '80mm')
    expect(html).toContain('Público en general')
    expect(html).toContain('<strong>Sin documento:</strong> -')
    expect(html).not.toContain('N° autorización sanitaria:')
    expect(html).not.toContain('Director Técnico:')
    expect(html).not.toContain('null')
    expect(html).not.toContain('undefined')
  })

  it('usa la fecha y hora de Lima incluso cuando el día UTC es distinto', async () => {
    const html = await renderReceiptHtml(sale(), issuer, '80mm')
    expect(html).toMatch(/17\/11\/2026,?\s+21:30/)
    expect(html).not.toContain('18/11/2026')
  })

  it.each(['boleta', 'factura', 'nota_credito'] as const)('genera un PNG autocontenido para el QR de %s', async (docType) => {
    const html = await renderReceiptHtml(sale({
      docType, qrText: '20123456789|03|B001|42|3.60|23.60|2026-11-17|1|12345678||'
    }), issuer, '80mm')
    expect(html).toMatch(/<img[^>]+src="data:image\/png;base64,iVBORw0KGgo[^\"]+"/)
    expect(html).not.toMatch(/(?:src|href)="https?:/)
  })

  it('no inventa un QR cuando qrText es null', async () => {
    const html = await renderReceiptHtml(sale({ qrText: null }), issuer, 'A4')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('data:image/png')
  })

  it('la nota de venta lleva leyenda interna y omite QR aunque llegue qrText', async () => {
    const html = await renderReceiptHtml(sale({ docType: 'nota_venta', qrText: 'QR que no debe imprimirse' }), issuer, '80mm')
    expect(html).toContain('Documento interno, no válido como comprobante de pago')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('Representación impresa de la')
  })

  it.each(['80mm', 'A4'] as const)('escapa texto de productos, clientes, emisor y opciones en %s', async (format) => {
    const dangerous = `<script>alert(1)</script> & "doble" 'simple'`
    const escaped = '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;doble&quot; &#39;simple&#39;'
    const fixture = sale()
    const html = await renderReceiptHtml({
      ...fixture, docType: 'factura', series: dangerous, customerName: dangerous,
      customerDocNumber: dangerous, customerAddress: dangerous, userName: dangerous,
      refSaleLabel: dangerous, voided: true, voidReason: dangerous,
      lines: fixture.lines.map((line) => ({ ...line, productName: dangerous, unitName: dangerous })),
      payments: [{ method: 'tarjeta', amountCents: 2360, reference: dangerous }]
    }, {
      ruc: dangerous, businessName: dangerous, tradeName: dangerous, address: dangerous,
      phone: dangerous, sanitaryAuthorization: dangerous, technicalDirector: dangerous, logo: null
    }, format, { footer: dangerous, consultUrl: dangerous })
    expect(html).not.toContain(dangerous)
    expect(html).not.toContain('<script>')
    expect(html.match(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/g)?.length).toBeGreaterThanOrEqual(20)
    expect(html).toContain(format === '80mm' ? `<strong>${escaped}</strong>` : `<td>${escaped}</td>`)
    expect(html).toContain(`Consulte su comprobante en ${escaped}`)
    expect(html).toContain(`<p class="footer-text">${escaped}</p>`)
  })

  it('marca ANULADO de forma visible y muestra el motivo', async () => {
    const html = await renderReceiptHtml(sale({ voided: true, voidReason: 'Error de digitación' }), issuer, '80mm')
    expect(html).toContain('<div class="voided">ANULADO</div>')
    expect(html).toContain('Error de digitación')
    expect(html).toMatch(/\.voided\s*\{[^}]*font-size: 32px/)
  })

  it('una venta vigente no lleva marca de anulación', async () => {
    expect(await renderReceiptHtml(sale(), issuer, 'A4')).not.toContain('>ANULADO<')
  })

  it('la factura muestra tipo RUC, número y dirección del cliente', async () => {
    const html = await renderReceiptHtml(sale({
      docType: 'factura', series: 'F001', customerDocType: 'RUC',
      customerDocNumber: '20987654321', customerName: 'Cliente Empresa S.A.C.'
    }), issuer, 'A4')
    expect(html).toContain('<strong>RUC:</strong> 20987654321')
    expect(html).toContain('Cliente Empresa S.A.C.')
    expect(html).toContain('<strong>Dirección del cliente:</strong> Jr. Cliente 456, Lima')
    expect(html).toContain('F001-00000042')
  })

  it('la nota de crédito muestra el comprobante de referencia', async () => {
    const html = await renderReceiptHtml(sale({ docType: 'nota_credito', refSaleLabel: 'F001-00000123' }), issuer, 'A4')
    expect(html).toContain('<strong>Comprobante de referencia:</strong> F001-00000123')
  })

  it('muestra bases tributarias, IGV, descuentos y pagos mixtos sin recalcular', async () => {
    const html = await renderReceiptHtml(sale({ opExoneradasCents: 123, opInafectasCents: 456 }), issuer, '80mm')
    for (const text of [
      '<span>Op. gravadas</span><span>S/ 20.00</span>',
      '<span>Op. exoneradas</span><span>S/ 1.23</span>',
      '<span>Op. inafectas</span><span>S/ 4.56</span>',
      '<span>IGV</span><span>S/ 3.60</span>',
      '<span>Descuentos totales</span><span>S/ 1.40</span>',
      'Efectivo: S/ 13.60', 'Yape: S/ 10.00 · Ref.: YAPE-123',
      '<strong>Total pagado:</strong> S/ 25.00', '<strong>Vuelto:</strong> S/ 1.40'
    ]) expect(html).toContain(text)
  })

  it('agrega el pie configurable y la consulta solo si se proporcionan', async () => {
    const html = await renderReceiptHtml(sale(), issuer, 'A4', {
      footer: 'Gracias por su compra', consultUrl: 'https://consulta.example.pe/comprobantes'
    })
    expect(html).toContain('Consulte su comprobante en https://consulta.example.pe/comprobantes')
    expect(html).toContain('Gracias por su compra')
    expect(await renderReceiptHtml(sale(), issuer, 'A4')).not.toContain('Consulte su comprobante en')
  })

  it('80 mm usa 72 mm imprimibles, tipografía monoespaciada y márgenes cero', async () => {
    const html = await renderReceiptHtml(sale(), issuer, '80mm')
    expect(html).toContain('@page { size: 80mm auto; margin: 0; }')
    expect(html).toContain('width: 72mm')
    expect(html).toContain('font-family: monospace; font-size: 11px')
    expect(html).not.toContain('size: A4')
  })

  it('A4 usa una tabla de detalle y cabecera con su tamaño de página', async () => {
    const html = await renderReceiptHtml(sale(), issuer, 'A4')
    expect(html).toContain('@page { size: A4; margin: 12mm; }')
    expect(html).toContain('<th>Descripción</th>')
    expect(html).toContain('<thead>')
    expect(html).toContain('<header class="header">')
    expect(html).not.toContain('size: 80mm')
  })
})
