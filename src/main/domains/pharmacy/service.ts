import { AppError } from '@shared/errors'
import { LOGO_MAX_BYTES, type PharmacyInfo, type PharmacyParsed } from '@shared/pharmacy'
import type { Db } from '../../db/client'
import { writeAudit } from '../../services/audit'
import { getSetting, setSetting } from '../../services/settings'

/** Ajuste con el logo de la farmacia: { mime, base64 } validado al cargarlo. */
const LOGO_KEY = 'logo_farmacia'

interface StoredLogo {
  mime: 'image/png' | 'image/jpeg'
  base64: string
}

/** Tipo de imagen por su firma (no por la extensión). Solo PNG y JPEG. */
export function detectImageMime(data: Buffer): StoredLogo['mime'] | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  return null
}

/**
 * Logo como data URL, listo para <img src>. Se revalida al leer (el ajuste llega también por sincronización):
 * un valor que no sea PNG/JPEG válido o que exceda el límite se ignora.
 */
export function pharmacyLogo(db: Db): string | null {
  const stored = getSetting<StoredLogo | null>(db, LOGO_KEY, null)
  if (!stored || typeof stored.base64 !== 'string' || stored.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(stored.base64)) return null
  const data = Buffer.from(stored.base64, 'base64')
  // Base64 canónico: Buffer.from ignora bits sobrantes; si no vuelve a codificarse igual, fue manipulado.
  if (data.toString('base64') !== stored.base64) return null
  if (data.length === 0 || data.length > LOGO_MAX_BYTES) return null
  const mime = detectImageMime(data)
  return mime ? `data:${mime};base64,${data.toString('base64')}` : null
}

export function setPharmacyLogo(db: Db, userId: string, data: Buffer | null, fileName: string | null): void {
  if (data) {
    if (data.length > LOGO_MAX_BYTES) throw new AppError('VALIDACION', `El logo pesa ${Math.round(data.length / 1024)} KB; el máximo es ${LOGO_MAX_BYTES / 1024} KB. Redúzcalo e intente de nuevo.`)
    const mime = detectImageMime(data)
    if (!mime) throw new AppError('VALIDACION', 'El archivo no es una imagen PNG o JPG válida.')
    db.$client.transaction(() => {
      setSetting(db, LOGO_KEY, { mime, base64: data.toString('base64') } satisfies StoredLogo)
      writeAudit(db, { userId, action: 'farmacia.logo', entity: 'settings', entityId: LOGO_KEY, after: { fileName, bytes: data.length, mime } })
    })()
  } else {
    db.$client.transaction(() => {
      setSetting(db, LOGO_KEY, null)
      writeAudit(db, { userId, action: 'farmacia.logo_quitar', entity: 'settings', entityId: LOGO_KEY })
    })()
  }
}

interface BranchRow {
  name: string
  address: string | null
  district: string | null
  phone: string | null
  sanitary_authorization: string | null
}

function branchRow(db: Db, branchId: string): BranchRow {
  const b = db.$client.prepare('SELECT name, address, district, phone, sanitary_authorization FROM branches WHERE id = ? AND deleted_at IS NULL').get(branchId) as BranchRow | undefined
  if (!b) throw new AppError('NO_ENCONTRADO', 'No se encontró la sucursal de esta computadora.')
  return b
}

export function getPharmacy(db: Db, branchId: string): PharmacyInfo {
  const b = branchRow(db, branchId)
  const dt = getSetting<{ nombre?: string; cqfp?: string } | string | null>(db, 'director_tecnico', null)
  return {
    ruc: getSetting<string>(db, 'ruc', ''),
    razonSocial: getSetting<string>(db, 'razon_social', ''),
    nombreComercial: getSetting<string>(db, 'nombre_comercial', ''),
    direccionFiscal: getSetting<string>(db, 'direccion_fiscal', ''),
    branchName: b.name,
    direccionLocal: b.address,
    distrito: b.district,
    telefono: b.phone,
    autorizacionSanitaria: b.sanitary_authorization,
    directorTecnico: typeof dt === 'string' ? { nombre: dt, cqfp: '' } : { nombre: dt?.nombre ?? '', cqfp: dt?.cqfp ?? '' },
    logo: pharmacyLogo(db)
  }
}

export function savePharmacy(db: Db, userId: string, branchId: string, p: PharmacyParsed, at = new Date().toISOString()): PharmacyInfo {
  const before = getPharmacy(db, branchId)
  db.$client.transaction(() => {
    setSetting(db, 'razon_social', p.razonSocial, null, at)
    setSetting(db, 'nombre_comercial', p.nombreComercial, null, at)
    setSetting(db, 'direccion_fiscal', p.direccionFiscal, null, at)
    setSetting(db, 'director_tecnico', p.directorTecnico, null, at)
    db.$client
      .prepare('UPDATE branches SET address = ?, district = ?, phone = ?, sanitary_authorization = ?, updated_at = ?, synced_at = NULL WHERE id = ?')
      .run(p.direccionLocal, p.distrito, p.telefono, p.autorizacionSanitaria, at, branchId)
    const { logo: _l, ...prev } = before
    writeAudit(db, { userId, action: 'farmacia.actualizar', entity: 'settings', entityId: 'farmacia', before: prev, after: p, at })
  })()
  return getPharmacy(db, branchId)
}
