import { v5 as uuidv5, v7 as uuidv7 } from 'uuid'

/** Espacio de nombres fijo para ids determinísticos de FarmaSys. No cambiar nunca. */
const FARMASYS_NAMESPACE = '6f1c2a4e-8b0d-4c3f-9a51-2e7d8c9b0a13'

/** Id nuevo (UUID v7: ordenable por tiempo, generado sin conexión). */
export function newId(): string {
  return uuidv7()
}

/** Normaliza un código de lote: mayúsculas, sin espacios, guiones, puntos ni barras. */
export function normalizeLotCode(code: string): string {
  const norm = code
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s\-_./\\]+/g, '')
  if (!norm) throw new Error('El código de lote no puede quedar vacío')
  return norm
}

/**
 * Id determinístico del lote: dos PCs que registran el mismo lote (producto + código + vencimiento)
 * sin internet obtienen el mismo id y no se duplica al sincronizar.
 */
export function lotIdFor(productId: string, lotCode: string, expiryDate: string): string {
  return uuidv5(`lot|${productId}|${normalizeLotCode(lotCode)}|${expiryDate}`, FARMASYS_NAMESPACE)
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Clave de equivalencia de genéricos: mismo DCI + concentración + forma farmacéutica.
 * Devuelve null si falta el DCI (no se puede comparar).
 */
export function equivalenceKeyFor(
  dci: string | null | undefined,
  concentration: string | null | undefined,
  dosageForm: string | null | undefined
): string | null {
  const d = normalizeText(dci)
  if (!d) return null
  const c = normalizeText(concentration).replace(/\s+/g, '')
  return `${d}|${c}|${normalizeText(dosageForm)}`
}

/**
 * Id determinístico por clave natural (documento, RUC, nombre de catálogo). Dos PCs que registran el mismo cliente,
 * proveedor, categoría o laboratorio sin internet obtienen el MISMO id: al sincronizar se unen, no chocan.
 */
export function naturalId(kind: 'customer' | 'supplier' | 'categories' | 'laboratories', key: string): string {
  return uuidv5(`${kind}|${key.normalize('NFKC').trim().toUpperCase()}`, FARMASYS_NAMESPACE)
}
