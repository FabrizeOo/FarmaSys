import QRCode from 'qrcode'
import { formatLimaDateTime } from '../../../shared/dates'
import { formatSoles } from '../../../shared/money'
import {
  amountInWords, CUSTOMER_DOC_TYPES, SALE_PAYMENT_METHODS,
  type IssuerInfo, type SaleDetail
} from '../../../shared/sales'

const DOCUMENT_NAMES: Record<SaleDetail['docType'], string> = {
  boleta: 'BOLETA DE VENTA ELECTRÓNICA',
  factura: 'FACTURA ELECTRÓNICA',
  nota_credito: 'NOTA DE CRÉDITO ELECTRÓNICA',
  nota_venta: 'NOTA DE VENTA'
}

function escapeHtml(value: string | number): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const money = (cents: number): string => escapeHtml(formatSoles(cents))
const field = (label: string, value: string | null): string =>
  value === null ? '' : `<p><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</p>`

/** Representación autocontenida; los importes son los sellados en la venta, sin recalcular. */
export async function renderReceiptHtml(
  sale: SaleDetail,
  issuer: IssuerInfo,
  format: '80mm' | 'A4',
  opts?: { footer?: string; consultUrl?: string }
): Promise<string> {
  const electronic = sale.docType !== 'nota_venta'
  const name = DOCUMENT_NAMES[sale.docType]
  const label = `${sale.series}-${String(sale.number).padStart(8, '0')}`
  const qr = electronic && sale.qrText !== null
    ? await QRCode.toDataURL(sale.qrText, { type: 'image/png', errorCorrectionLevel: 'M', margin: 4, width: 256 })
    : null
  const lines = sale.lines.map((line) => format === 'A4'
    ? `<tr>
        <td class="numeric">${escapeHtml(line.qtyUnits)}</td>
        <td>${escapeHtml(line.unitName)}</td>
        <td>${escapeHtml(line.productName)}</td>
        <td class="numeric">${money(line.unitPriceCents)}</td>
        <td class="numeric">${money(line.discountCents)}</td>
        <td class="numeric">${money(line.totalCents)}</td>
      </tr>`
    : `<article class="item">
        <p><strong>${escapeHtml(line.productName)}</strong></p>
        <p>Cantidad: ${escapeHtml(line.qtyUnits)} · Unidad: ${escapeHtml(line.unitName)}</p>
        <table aria-label="Importes del producto">
          <thead><tr><th>P. unitario</th><th>Descuento</th><th>Importe</th></tr></thead>
          <tbody><tr><td class="numeric">${money(line.unitPriceCents)}</td><td class="numeric">${money(line.discountCents)}</td><td class="numeric">${money(line.totalCents)}</td></tr></tbody>
        </table>
      </article>`).join('')

  const totals: [string, number][] = [
    ['Importe bruto', sale.grossCents],
    ['Descuentos totales', sale.discountCents],
    ['Op. gravadas', sale.opGravadasCents],
    ['Op. exoneradas', sale.opExoneradasCents],
    ['Op. inafectas', sale.opInafectasCents],
    ['IGV', sale.igvCents],
    ['TOTAL A PAGAR', sale.totalCents]
  ]

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${escapeHtml(name)} ${escapeHtml(label)}</title>
  <style>
    ${format === '80mm' ? '@page { size: 80mm auto; margin: 0; }' : '@page { size: A4; margin: 12mm; }'}
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { font-family: ${format === '80mm' ? 'monospace' : 'Arial, sans-serif'}; font-size: ${format === '80mm' ? '11px' : '12px'}; line-height: 1.35; }
    .receipt { ${format === '80mm' ? 'width: 72mm; margin: 0 auto; padding: 3mm 0;' : 'width: 100%;'} overflow-wrap: anywhere; }
    p { margin: 3px 0; }
    h1, h2 { margin: 4px 0; font-size: ${format === '80mm' ? '14px' : '18px'}; }
    .header { ${format === '80mm' ? 'text-align: center;' : 'display: flex; justify-content: space-between; gap: 8mm;'} }
    .logo { display: block; max-height: ${format === '80mm' ? '18mm' : '22mm'}; max-width: ${format === '80mm' ? '50mm' : '60mm'}; object-fit: contain; margin: ${format === '80mm' ? '0 auto 2mm' : '0 0 2mm'}; }
    .issuer { ${format === 'A4' ? 'flex: 1; min-width: 0;' : ''} }
    .document { ${format === 'A4' ? 'width: 75mm; border: 1px solid; padding: 4mm; text-align: center;' : 'border-top: 1px dashed; margin-top: 3mm; padding-top: 2mm;'} }
    .customer, .items, .totals, .payments, .footer { border-top: 1px ${format === '80mm' ? 'dashed' : 'solid'}; margin-top: 3mm; padding-top: 2mm; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { padding: ${format === '80mm' ? '2px 1px' : '6px 4px'}; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    th { border-bottom: 1px solid; }
    thead { display: table-header-group; }
    tr, .item { break-inside: avoid; }
    .item { padding-bottom: 2mm; }
    .numeric { text-align: right; }
    .totals { ${format === 'A4' ? 'width: 90mm; margin-left: auto;' : ''} }
    .total-row { display: flex; justify-content: space-between; gap: 3mm; padding: 2px 0; break-inside: avoid; }
    .total-row span:last-child { flex-shrink: 0; }
    .total-row:last-child { border-top: 1px solid; font-weight: bold; font-size: 14px; }
    .words { margin-top: 3mm; font-weight: bold; }
    .footer { text-align: center; }
    .qr { display: block; width: 35mm; height: 35mm; margin: 2mm auto; }
    .voided { font-size: ${format === '80mm' ? '32px' : '54px'}; font-weight: bold; text-align: center; border: 3px solid; margin: 3mm 0; break-inside: avoid; }
    .internal { font-weight: bold; }
    .footer-text { white-space: pre-wrap; }
  </style>
</head>
<body>
<main class="receipt">
  ${sale.voided ? `<div class="voided">ANULADO</div>${field('Motivo de anulación', sale.voidReason)}` : ''}
  <header class="header">
    <div class="issuer">
      ${issuer.logo ? `<img class="logo" alt="" src="${escapeHtml(issuer.logo)}">` : ''}
      ${issuer.tradeName ? `<h1>${escapeHtml(issuer.tradeName)}</h1>` : ''}
      <h2>${escapeHtml(issuer.businessName)}</h2>
      ${field('RUC', issuer.ruc)}
      ${field('Dirección', issuer.address)}
      ${field('Teléfono', issuer.phone)}
      ${field('N° autorización sanitaria', issuer.sanitaryAuthorization)}
      ${field('Director Técnico', issuer.technicalDirector)}
    </div>
    <div class="document">
      <h2>${escapeHtml(name)}</h2>
      <p><strong>${escapeHtml(label)}</strong></p>
      ${!electronic ? '<p class="internal">Documento interno, no válido como comprobante de pago</p>' : ''}
    </div>
  </header>
  <section class="customer" aria-label="Emisión y cliente">
    ${field('Fecha y hora de emisión', formatLimaDateTime(sale.issuedAt))}
    ${field('Cliente', sale.customerName ?? 'Público en general')}
    ${field(sale.customerDocType ? CUSTOMER_DOC_TYPES[sale.customerDocType] : 'Sin documento', sale.customerDocNumber ?? '-')}
    ${sale.docType === 'factura' ? field('Dirección del cliente', sale.customerAddress ?? '-') : ''}
    ${field('Comprobante de referencia', sale.refSaleLabel)}
    ${field('Atendido por', sale.userName)}
    <p>Moneda: SOLES (PEN)</p>
  </section>
  <section class="items" aria-label="Detalle de productos">
    ${format === 'A4' ? `<table>
      <colgroup><col style="width: 8%"><col style="width: 12%"><col style="width: 32%"><col style="width: 16%"><col style="width: 16%"><col style="width: 16%"></colgroup>
      <thead><tr><th>Cantidad</th><th>Unidad</th><th>Descripción</th><th>P. unitario</th><th>Descuento</th><th>Importe</th></tr></thead>
      <tbody>${lines}</tbody>
    </table>` : lines}
  </section>
  <section class="totals" aria-label="Totales">
    ${totals.map(([text, cents]) => `<div class="total-row"><span>${escapeHtml(text)}</span><span>${money(cents)}</span></div>`).join('')}
  </section>
  <p class="words">${escapeHtml(amountInWords(sale.totalCents))}</p>
  <section class="payments" aria-label="Pagos">
    <strong>Pagos</strong>
    ${sale.payments.map((payment) => `<p>${escapeHtml(SALE_PAYMENT_METHODS[payment.method])}: ${money(payment.amountCents)}${payment.reference !== null ? ` · Ref.: ${escapeHtml(payment.reference)}` : ''}</p>`).join('')}
    ${field('Total pagado', formatSoles(sale.paidCents))}
    ${field('Vuelto', formatSoles(sale.changeCents))}
  </section>
  <footer class="footer">
    ${qr !== null ? `<img class="qr" src="${escapeHtml(qr)}" alt="Código QR del comprobante">` : ''}
    ${electronic ? `<p>Representación impresa de la ${escapeHtml(name)}</p>` : ''}
    ${electronic && opts?.consultUrl ? `<p>Consulte su comprobante en ${escapeHtml(opts.consultUrl)}</p>` : ''}
    ${opts?.footer ? `<p class="footer-text">${escapeHtml(opts.footer)}</p>` : ''}
  </footer>
</main>
</body>
</html>`
}
