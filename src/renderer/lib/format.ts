import { formatSoles } from '@shared/money'

/** "2026-11-13" → "13/11/2026". */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

const NO_PLURAL = new Set(['ml', 'g', 'mg', 'l', 'kg', 'cm', 'unid.', 'u'])

/** Plural sencillo en español para nombres de unidad ("tableta" → "tabletas", "blíster" → "blísteres"). */
export function pluralUnit(name: string, n: number): string {
  if (Math.abs(n) === 1 || NO_PLURAL.has(name.toLowerCase())) return name
  if (/[aeiouáéó]$/i.test(name)) return `${name}s`
  if (/s$/i.test(name)) return name
  return `${name}es`.replace(/íster(es)$/i, 'ísteres')
}

const intFmt = new Intl.NumberFormat('es-PE')

export function formatInt(n: number): string {
  return intFmt.format(n)
}

/** "1,250 tabletas". */
export function formatQty(n: number, unitName: string): string {
  return `${intFmt.format(n)} ${pluralUnit(unitName, n)}`
}

export function formatMoney(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? '—' : formatSoles(Math.round(cents))
}

/** Costo en micro-céntimos (céntimos × 10 000) con 4 decimales: "S/ 0.1234". */
export function formatMicro(micro: number | null | undefined): string {
  if (micro === null || micro === undefined) return '—'
  const soles = micro / 1_000_000
  return `S/ ${soles.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`
}

/** Texto de S/ a céntimos ("12.5" → 1250). null si es inválido. */
export function parsePriceInput(text: string): number | null {
  const t = text.trim().replace(',', '.')
  if (!/^\d{1,7}(\.\d{0,2})?$/.test(t)) return null
  const [int, dec = ''] = t.split('.')
  return Number(int) * 100 + Number(dec.padEnd(2, '0'))
}

export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2)
}
