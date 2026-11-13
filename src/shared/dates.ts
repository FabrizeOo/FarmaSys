/** Perú usa UTC-5 todo el año (sin horario de verano). Toda fecha de negocio se expresa en Lima. */
export const TIME_ZONE = 'America/Lima'

const dateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})

const dateTimeFmt = new Intl.DateTimeFormat('es-PE', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})

/** Instante actual en ISO-8601 UTC, formato usado para created_at/updated_at. */
export function nowIso(): string {
  return new Date().toISOString()
}

/** Fecha calendario en Lima, "YYYY-MM-DD". */
export function limaDate(at: Date = new Date()): string {
  return dateFmt.format(at)
}

/** "13/11/2026 12:05" en hora de Lima, para mostrar al usuario. */
export function formatLimaDateTime(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  return dateTimeFmt.format(d)
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Date.UTC interpreta los años 0–99 como 1900–1999; setUTCFullYear no. */
function utcDate(year: number, monthIndex: number, day: number): Date {
  const dt = new Date(0)
  dt.setUTCFullYear(year, monthIndex, day)
  return dt
}

/** Valida una fecha "YYYY-MM-DD" real (rechaza 2026-02-30). */
export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = utcDate(y, mo - 1, d)
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

/** Suma días a una fecha "YYYY-MM-DD" (aritmética de calendario, sin zonas horarias). */
export function addDays(isoDate: string, days: number): string {
  if (!isValidIsoDate(isoDate)) throw new Error(`fecha inválida: ${isoDate}`)
  if (!Number.isSafeInteger(days)) throw new Error(`cantidad de días inválida: ${days}`)
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  const dt = utcDate(y, m - 1, d + days)
  const year = dt.getUTCFullYear()
  if (year < 0 || year > 9999) throw new Error('fecha fuera de rango')
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(year, 4)}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

/** Un lote está vencido si su fecha de vencimiento es anterior a hoy en Lima. */
export function isExpired(expiryDate: string, today: string = limaDate()): boolean {
  return expiryDate < today
}
