import { allocate, assertCents, divRound, mulInt, MoneyError, sumCents, type Cents } from './money'

/** Afectación del IGV por producto. Código según catálogo N.° 07 de SUNAT. */
export const TAX_AFFECTATIONS = {
  gravado: { label: 'Gravado', sunatCode: '10' },
  exonerado: { label: 'Exonerado', sunatCode: '20' },
  inafecto: { label: 'Inafecto', sunatCode: '30' }
} as const

export type TaxAffectation = keyof typeof TAX_AFFECTATIONS

/** Tasa de IGV por defecto en puntos básicos (18 % = 1800). Configurable. */
export const DEFAULT_IGV_BP = 1800

export interface LineInput {
  /** Precio de la unidad de venta CON IGV incluido, en céntimos. */
  unitPriceCents: Cents
  /** Cantidad de unidades de venta (entero > 0). */
  quantity: number
  /** Descuento propio de la línea, en céntimos (≥ 0). */
  lineDiscountCents: Cents
  affectation: TaxAffectation
}

export interface LineResult {
  grossCents: Cents
  lineDiscountCents: Cents
  globalDiscountCents: Cents
  /** Importe final de la línea (con IGV). */
  totalCents: Cents
  /** Valor de venta (sin IGV). */
  baseCents: Cents
  igvCents: Cents
  affectation: TaxAffectation
  sunatAffectationCode: string
  igvRateBp: number
}

export interface SaleTotals {
  lines: LineResult[]
  grossCents: Cents
  discountCents: Cents
  opGravadasCents: Cents
  opExoneradasCents: Cents
  opInafectasCents: Cents
  igvCents: Cents
  totalCents: Cents
  igvRateBp: number
}

/** Separa un importe con IGV incluido en base + IGV. */
export function splitIgv(totalCents: Cents, igvRateBp: number): { baseCents: Cents; igvCents: Cents } {
  assertCents(totalCents)
  if (!Number.isSafeInteger(igvRateBp) || igvRateBp < 0 || igvRateBp > 10_000) {
    throw new MoneyError(`tasa de IGV inválida: ${igvRateBp}`)
  }
  const baseCents = divRound(mulInt(totalCents, 10_000), 10_000 + igvRateBp)
  return { baseCents, igvCents: totalCents - baseCents }
}

/**
 * Calcula una venta completa. El descuento global se prorratea entre las líneas según su
 * importe neto, y el IGV se calcula sobre el importe final de cada línea. Los resultados por
 * línea son el "snapshot" tributario que se guarda en la venta.
 */
export function computeSale(
  inputs: readonly LineInput[],
  globalDiscountCents: Cents,
  igvRateBp: number = DEFAULT_IGV_BP
): SaleTotals {
  assertCents(globalDiscountCents, 'descuento global')
  if (globalDiscountCents < 0) throw new MoneyError('el descuento global no puede ser negativo')

  const nets = inputs.map((line, i) => {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new MoneyError(`línea ${i + 1}: la cantidad debe ser un entero mayor que cero`)
    }
    assertCents(line.unitPriceCents, `línea ${i + 1}: precio`)
    assertCents(line.lineDiscountCents, `línea ${i + 1}: descuento`)
    if (line.unitPriceCents < 0) throw new MoneyError(`línea ${i + 1}: el precio no puede ser negativo`)
    if (line.lineDiscountCents < 0) throw new MoneyError(`línea ${i + 1}: el descuento no puede ser negativo`)
    const gross = mulInt(line.unitPriceCents, line.quantity)
    if (line.lineDiscountCents > gross) {
      throw new MoneyError(`línea ${i + 1}: el descuento supera el importe`)
    }
    return { gross, net: gross - line.lineDiscountCents }
  })

  const netSum = sumCents(nets.map((n) => n.net))
  if (globalDiscountCents > netSum) throw new MoneyError('el descuento global supera el total de la venta')
  const globalAlloc = inputs.length === 0 ? [] : allocate(globalDiscountCents, nets.map((n) => n.net))

  const lines: LineResult[] = inputs.map((line, i) => {
    const { gross, net } = nets[i]!
    const globalDiscount = globalAlloc[i] ?? 0
    const total = net - globalDiscount
    const { baseCents, igvCents } =
      line.affectation === 'gravado' ? splitIgv(total, igvRateBp) : { baseCents: total, igvCents: 0 }
    return {
      grossCents: gross,
      lineDiscountCents: line.lineDiscountCents,
      globalDiscountCents: globalDiscount,
      totalCents: total,
      baseCents,
      igvCents,
      affectation: line.affectation,
      sunatAffectationCode: TAX_AFFECTATIONS[line.affectation].sunatCode,
      igvRateBp: line.affectation === 'gravado' ? igvRateBp : 0
    }
  })

  const sumBy = (pred: (l: LineResult) => boolean, pick: (l: LineResult) => number) =>
    sumCents(lines.filter(pred).map(pick))

  return {
    lines,
    grossCents: sumBy(() => true, (l) => l.grossCents),
    discountCents: sumBy(() => true, (l) => sumCents([l.lineDiscountCents, l.globalDiscountCents])),
    opGravadasCents: sumBy((l) => l.affectation === 'gravado', (l) => l.baseCents),
    opExoneradasCents: sumBy((l) => l.affectation === 'exonerado', (l) => l.baseCents),
    opInafectasCents: sumBy((l) => l.affectation === 'inafecto', (l) => l.baseCents),
    igvCents: sumBy(() => true, (l) => l.igvCents),
    totalCents: sumBy(() => true, (l) => l.totalCents),
    igvRateBp
  }
}

/** Vuelto a entregar. Lanza si lo pagado en efectivo no alcanza. */
export function computeChange(totalCents: Cents, paidCents: Cents): Cents {
  assertCents(totalCents)
  assertCents(paidCents)
  if (totalCents < 0) throw new MoneyError('el total de la venta no puede ser negativo')
  if (paidCents < totalCents) throw new MoneyError('el monto pagado no cubre el total')
  return assertCents(paidCents - totalCents, 'vuelto')
}
