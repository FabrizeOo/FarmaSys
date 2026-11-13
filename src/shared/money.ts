/**
 * Dinero en céntimos enteros. Nunca usar números con decimales para montos.
 * Redondeo: "half away from zero" (0.5 → 1, -0.5 → -1), el usual en comprobantes.
 */
export type Cents = number

export class MoneyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MoneyError'
  }
}

export function assertCents(value: number, label = 'monto'): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} debe ser un entero de céntimos seguro, se recibió ${value}`)
  }
  return value
}

/** División entera con redondeo half away from zero. b debe ser > 0. */
export function divRound(a: number, b: number): number {
  assertCents(a, 'dividendo')
  if (!Number.isSafeInteger(b) || b <= 0) throw new MoneyError(`divisor inválido: ${b}`)
  const sign = a < 0 ? -1 : 1
  const abs = Math.abs(a)
  const q = Math.floor(abs / b)
  const r = abs - q * b
  const rounded = r * 2 >= b ? q + 1 : q
  return sign * rounded
}

/** Multiplica de forma segura (lanza si se sale del rango de enteros seguros). */
export function mulInt(a: number, b: number): number {
  const result = a * b
  if (!Number.isSafeInteger(result)) throw new MoneyError(`desbordamiento al multiplicar ${a} × ${b}`)
  return result
}

/** Suma dos montos verificando que el resultado siga siendo un entero exacto. */
export function addCents(a: Cents, b: Cents): Cents {
  return assertCents(assertCents(a) + assertCents(b), 'suma')
}

/** Suma verificando cada resultado parcial: un desbordamiento intermedio nunca pasa en silencio. */
export function sumCents(values: readonly Cents[]): Cents {
  let total = 0
  for (const v of values) total = addCents(total, v)
  return total
}

/** Porcentaje en puntos básicos (1800 = 18 %). */
export function percentOf(cents: Cents, basisPoints: number): Cents {
  return divRound(mulInt(cents, basisPoints), 10_000)
}

const SOLES_RE = /^(-)?(\d{1,13})(?:[.,](\d{1,2}))?$/

/** Convierte texto como "12.5", "12,50" o "1200" a céntimos sin pasar por float. */
export function parseSoles(input: string): Cents {
  const clean = input.trim().replace(/^S\/\s*/i, '').replace(/\s/g, '')
  const match = SOLES_RE.exec(clean)
  if (!match) throw new MoneyError(`"${input}" no es un monto válido`)
  const [, minus, intPart, decPart = ''] = match
  const cents = Number(intPart) * 100 + Number(decPart.padEnd(2, '0'))
  return assertCents(minus ? -cents : cents)
}

/** "1234.50" (sin símbolo, sin separador de miles). Útil para exportes y XML. */
export function toDecimalString(cents: Cents): string {
  assertCents(cents)
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** "S/ 1,234.50" para mostrar en pantalla y tickets. */
export function formatSoles(cents: Cents): string {
  assertCents(cents)
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const int = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}S/ ${int}.${String(abs % 100).padStart(2, '0')}`
}

/**
 * Reparte `total` proporcionalmente a `weights` (enteros ≥ 0) por el método del mayor residuo.
 * La suma del resultado es exactamente `total`. Si todos los pesos son 0, reparte en partes iguales.
 */
export function allocate(total: Cents, weights: readonly number[]): Cents[] {
  assertCents(total, 'total a repartir')
  if (weights.length === 0) {
    if (total !== 0) throw new MoneyError('no hay a quién repartir el monto')
    return []
  }
  for (const w of weights) {
    if (!Number.isSafeInteger(w) || w < 0) throw new MoneyError(`peso inválido: ${w}`)
  }
  const sumW = weights.reduce((a, b) => a + b, 0)
  const effective = sumW === 0 ? weights.map(() => 1) : weights
  const denom = sumW === 0 ? weights.length : sumW
  const sign = total < 0 ? -1 : 1
  const absTotal = Math.abs(total)

  const parts = effective.map((w, index) => {
    const numerator = mulInt(absTotal, w)
    const floor = Math.floor(numerator / denom)
    return { index, floor, remainder: numerator - floor * denom }
  })
  let leftover = absTotal - parts.reduce((a, p) => a + p.floor, 0)
  const byRemainder = [...parts].sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (const p of byRemainder) {
    if (leftover <= 0) break
    p.floor += 1
    leftover -= 1
  }
  return parts.map((p) => sign * p.floor)
}
