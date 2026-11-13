/** Validaciones de documentos peruanos. */

const RUC_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const
/** Prefijos válidos de RUC: 10 (persona natural), 15/16/17 (casos especiales), 20 (persona jurídica). */
const RUC_PREFIXES = ['10', '15', '16', '17', '20']

/** Dígito verificador del RUC según el algoritmo módulo 11 de SUNAT. */
export function rucCheckDigit(first10: string): number {
  if (!/^\d{10}$/.test(first10)) throw new Error('se esperan 10 dígitos')
  let sum = 0
  for (let i = 0; i < 10; i++) sum += Number(first10[i]) * RUC_WEIGHTS[i]!
  const dv = 11 - (sum % 11)
  return dv === 10 ? 0 : dv === 11 ? 1 : dv
}

export function isValidRuc(ruc: string): boolean {
  if (!/^\d{11}$/.test(ruc)) return false
  if (!RUC_PREFIXES.includes(ruc.slice(0, 2))) return false
  return rucCheckDigit(ruc.slice(0, 10)) === Number(ruc[10])
}

export function isValidDni(dni: string): boolean {
  return /^\d{8}$/.test(dni)
}

/** Carné de extranjería: alfanumérico de 9 a 12 caracteres. */
export function isValidCe(ce: string): boolean {
  return /^[A-Za-z0-9]{9,12}$/.test(ce)
}

/** Umbral de boleta que exige identificar al cliente: el total SUPERA S/700,00 (R.S. 007-99, art. 8.3.10). */
export const BOLETA_ID_THRESHOLD_CENTS = 70_000

export function boletaRequiresCustomerId(totalCents: number): boolean {
  return totalCents > BOLETA_ID_THRESHOLD_CENTS
}
