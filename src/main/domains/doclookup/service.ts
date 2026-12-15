import { AppError } from '@shared/errors'
import type { DocLookupInput, DocLookupResult } from '@shared/doclookup'

/**
 * Consulta de DNI (RENIEC) y RUC (SUNAT) vía apiperu.dev. Se llama solo desde el proceso main:
 * el token vive cifrado en esta PC y nunca llega a la interfaz.
 */
export const APIPERU_BASE_URL = 'https://apiperu.dev/api'
const TIMEOUT_MS = 8000

type FetchFn = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, max) : null
}

/** "PEREZ GOMEZ, JUAN CARLOS" → "JUAN CARLOS PEREZ GOMEZ" (el orden habitual en boletas). */
function personName(data: Record<string, unknown>): string | null {
  const nombres = text(data['nombres'], 120)
  const apellidos = [text(data['apellido_paterno'], 60), text(data['apellido_materno'], 60)].filter(Boolean).join(' ')
  // Tope de 200: el mismo del nombre en el formulario de cliente.
  if (nombres && apellidos) return `${nombres} ${apellidos}`.slice(0, 200).trim()
  return text(data['nombre_completo'], 200)
}

export async function lookupDocument(input: DocLookupInput, token: string | null, fetchFn: FetchFn = fetch as unknown as FetchFn): Promise<DocLookupResult> {
  if (!token) throw new AppError('SIN_CONFIGURAR', 'La consulta de DNI/RUC no está configurada. Pida al administrador que ingrese el token en Configuración › SUNAT e impresora.')
  const path = input.docType === 'DNI' ? 'dni' : 'ruc'
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let res: Awaited<ReturnType<FetchFn>>
  let body: unknown
  try {
    res = await fetchFn(`${APIPERU_BASE_URL}/${path}/${encodeURIComponent(input.docNumber)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctrl.signal
    })
    body = await res.json().catch(() => null)
  } catch {
    throw new AppError('SIN_CONEXION', 'No se pudo consultar el documento (sin internet o el servicio no responde). Escriba los datos a mano.')
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 401 || res.status === 403) throw new AppError('SIN_CONFIGURAR', 'El token de consulta DNI/RUC no es válido o venció. Revíselo en Configuración.')
  if (res.status === 429) throw new AppError('REGLA_NEGOCIO', 'Se agotaron las consultas de DNI/RUC del plan. Escriba los datos a mano.')
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const data = b['data'] && typeof b['data'] === 'object' ? (b['data'] as Record<string, unknown>) : null
  if (res.status === 404 || !res.ok || b['success'] !== true || !data) {
    throw new AppError('NO_ENCONTRADO', `No se encontró el ${input.docType} ${input.docNumber}. Verifique el número o escriba los datos a mano.`)
  }

  // El servicio debe responder por el mismo número consultado; si no, no se confía en la respuesta.
  const returned = text(input.docType === 'DNI' ? data['numero'] : data['ruc'], 20)
  if (returned && returned !== input.docNumber) throw new AppError('NO_ENCONTRADO', `No se encontró el ${input.docType} ${input.docNumber}.`)

  const name = input.docType === 'DNI' ? personName(data) : text(data['nombre_o_razon_social'], 200)
  if (!name || name.length < 2) throw new AppError('NO_ENCONTRADO', `No se encontró el ${input.docType} ${input.docNumber}.`)
  return {
    docType: input.docType,
    docNumber: input.docNumber,
    name,
    address: text(data['direccion_completa'], 250) ?? text(data['direccion'], 250),
    status: input.docType === 'RUC' ? text(data['estado'], 40) : null,
    condition: input.docType === 'RUC' ? text(data['condicion'], 40) : null
  }
}
