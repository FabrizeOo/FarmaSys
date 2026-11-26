import { DEFAULT_INACTIVITY_MINUTES, DEFAULT_LOCKOUT_MINUTES } from '@shared/auth'
import { AppError } from '@shared/errors'
import { newId } from '@shared/ids'
import type { SetupData } from '@shared/setup'
import type { Db } from '../../db/client'
import { writeAudit } from '../../services/audit'
import { getInstallation, hardwareFingerprint } from '../../services/installation'
import { getMeta, getSetting, setMeta, setSetting } from '../../services/settings'
import { hashSecret } from '../auth/passwords'
import { assertAdminRemains, ensureAdminCore, ensureDefaultRoles, LOCAL_ONLY_VALID_UNTIL } from '../users/service'

/** La instalación necesita el asistente mientras no exista ningún usuario activo. */
let setupBusy = false

/**
 * Un solo proceso de instalación a la vez (configurar, cargar datos de prueba o unirse a la nube): si dos ventanas o
 * clics llegan juntos, uno de ellos se rechaza antes de escribir nada (no se mezclan dos instalaciones).
 */
export async function withSetupLock<T>(fn: () => Promise<T> | T): Promise<T> {
  if (setupBusy) throw new AppError('CONFLICTO', 'Ya se está configurando esta PC. Espere a que termine.')
  setupBusy = true
  try {
    return await fn()
  } finally {
    setupBusy = false
  }
}

/** Un intento de unirse a la nube abandonado ANTES de descargar datos: se descarta para configurar la PC sola. */
export function discardAbandonedJoin(db: Db): void {
  if (getMeta(db, 'nube.estado') !== 'enrolando') return
  db.$client
    .prepare("DELETE FROM local_meta WHERE key IN ('nube.estado', 'nube.url', 'terminal_id', 'branch_id', 'cloud_mode')")
    .run()
}

export function needsSetup(db: Db): boolean {
  // Una PC que se está uniendo a la nube y se cortó a mitad de la descarga sigue en el asistente (para reanudar).
  if (getMeta(db, 'nube.estado') === 'descargando') return true
  const row = db.$client.prepare('SELECT COUNT(*) AS n FROM profiles WHERE deleted_at IS NULL AND active = 1').get() as { n: number }
  return row.n === 0
}

/** Series iniciales por tipo; las de notas de crédito siguen la letra de su comprobante (B/F). */
function seriesFor(data: SetupData): Record<string, string> {
  return {
    boleta: data.billing.boletaSeries,
    factura: data.billing.facturaSeries,
    nota_credito_boleta: 'BC01',
    nota_credito_factura: 'FC01',
    nota_venta: 'NV01'
  }
}

/**
 * Configura la farmacia, enrola esta PC (modo local) y crea el administrador.
 * Reutiliza sucursal/terminal existentes (p. ej. tras borrar datos de prueba).
 */
export async function completeSetup(db: Db, data: SetupData): Promise<{ adminId: string }> {
  if (!needsSetup(db)) throw new AppError('CONFLICTO', 'Esta instalación ya está configurada.')
  const passwordHash = await hashSecret(data.admin.password)
  const pinHash = await hashSecret(data.admin.pin)
  const sql = db.$client
  const at = new Date().toISOString()
  const adminId = newId()

  sql.transaction(() => {
    if (!needsSetup(db)) throw new AppError('CONFLICTO', 'Esta instalación ya está configurada.')
    const roles = ensureDefaultRoles(db, at)
    const p = data.pharmacy

    // Sucursal principal
    const install = getInstallation(db)
    let branchId = install.branchId
    if (branchId) {
      sql
        .prepare(
          `UPDATE branches SET name = ?, address = ?, district = ?, phone = ?, sanitary_authorization = ?, is_main = 1, active = 1,
             updated_at = ?, synced_at = NULL WHERE id = ?`
        )
        .run(p.nombreComercial, p.direccion, p.distrito, p.telefono, p.autorizacionSanitaria, at, branchId)
    } else {
      branchId = newId()
      sql
        .prepare(
          `INSERT INTO branches (id, branch_id, created_at, updated_at, code, name, address, district, phone, sanitary_authorization, is_main, active)
           VALUES (?, NULL, ?, ?, 'PRINCIPAL', ?, ?, ?, ?, ?, 1, 1)`
        )
        .run(branchId, at, at, p.nombreComercial, p.direccion, p.distrito, p.telefono, p.autorizacionSanitaria)
    }

    // Enrolamiento local de esta PC (con nube, la fase 10 lo confirma con el servidor).
    let terminalId = install.terminalId
    const fingerprint = hardwareFingerprint()
    if (terminalId) {
      sql
        .prepare("UPDATE terminals SET name = ?, hardware_fingerprint = ?, status = 'activa', last_seen_at = ?, updated_at = ?, synced_at = NULL WHERE id = ?")
        .run(data.terminal.name, fingerprint, at, at, terminalId)
    } else {
      terminalId = newId()
      sql
        .prepare(
          `INSERT INTO terminals (id, branch_id, created_at, updated_at, name, hardware_fingerprint, status, enrolled_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, 'activa', ?, ?)`
        )
        .run(terminalId, branchId, at, at, data.terminal.name, fingerprint, at, at)
    }

    for (const [docType, series] of Object.entries(seriesFor(data))) {
      const taken = sql
        .prepare('SELECT terminal_id FROM document_series WHERE doc_type = ? AND series = ?')
        .get(docType, series) as { terminal_id: string } | undefined
      if (taken && taken.terminal_id !== terminalId) {
        throw new AppError('CONFLICTO', `La serie ${series} ya pertenece a otra computadora.`, { series })
      }
      const own = sql
        .prepare('SELECT id, series FROM document_series WHERE terminal_id = ? AND doc_type = ? ORDER BY created_at LIMIT 1')
        .get(terminalId, docType) as { id: string; series: string } | undefined
      if (own) {
        const used = sql.prepare('SELECT 1 FROM sales WHERE doc_type = ? AND series = ? LIMIT 1').get(docType, own.series)
        if (own.series !== series && used) {
          throw new AppError('CONFLICTO', `La serie ${own.series} ya tiene comprobantes emitidos y no se puede cambiar.`)
        }
        sql
          .prepare('UPDATE document_series SET series = ?, active = 1, updated_at = ?, synced_at = NULL WHERE id = ?')
          .run(series, at, own.id)
      } else {
        sql
          .prepare(
            `INSERT INTO document_series (id, branch_id, created_at, updated_at, terminal_id, doc_type, series, next_number, active)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`
          )
          .run(newId(), branchId, at, at, terminalId, docType, series)
      }
    }

    // Datos del emisor y parámetros por defecto
    setSetting(db, 'ruc', p.ruc, null, at)
    setSetting(db, 'razon_social', p.razonSocial, null, at)
    setSetting(db, 'nombre_comercial', p.nombreComercial, null, at)
    setSetting(db, 'direccion_fiscal', p.direccion, null, at)
    setSetting(db, 'director_tecnico', p.directorTecnico, null, at)
    setSetting(db, 'igv_rate_bp', data.billing.igvRateBp, null, at)
    const defaults: Record<string, unknown> = {
      expiry_alert_days: [30, 60, 90],
      min_expiry_months_purchase: 6,
      costo_incluye_igv: false,
      'auth.inactivity_minutes': DEFAULT_INACTIVITY_MINUTES,
      'auth.lockout_minutes': DEFAULT_LOCKOUT_MINUTES
    }
    for (const [key, value] of Object.entries(defaults)) {
      if (getSetting<unknown>(db, key, undefined) === undefined) setSetting(db, key, value, null, at)
    }

    // Administrador
    const adminRole = roles.get('admin')!
    ensureAdminCore(db, adminRole, at)
    if (sql.prepare('SELECT 1 FROM profiles WHERE username = ?').get(data.admin.username)) {
      throw new AppError('CONFLICTO', 'Ese nombre de usuario ya existe.', { 'admin.username': 'Ya existe, elija otro' })
    }
    sql
      .prepare(
        `INSERT INTO profiles (id, branch_id, created_at, updated_at, username, full_name, role_id, pin_hash, active, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
      )
      .run(adminId, branchId, at, at, data.admin.username, data.admin.fullName, adminRole, pinHash)
    sql
      .prepare(
        `INSERT INTO local_credentials (profile_id, password_hash, permissions_snapshot, role_key, valid_until, failed_attempts, updated_at)
         VALUES (?, ?, '[]', 'admin', ?, 0, ?)`
      )
      .run(adminId, passwordHash, LOCAL_ONLY_VALID_UNTIL, at)

    // El administrador creado debe poder administrar de verdad (si no, no habría forma de recuperar el acceso).
    assertAdminRemains(db)
    setMeta(db, 'branch_id', branchId, at)
    setMeta(db, 'terminal_id', terminalId, at)
    setMeta(db, 'setup_completed_at', at, at)
    writeAudit(db, {
      userId: adminId,
      action: 'instalacion.configurar',
      entity: 'branches',
      entityId: branchId,
      after: {
        ruc: p.ruc,
        razonSocial: p.razonSocial,
        terminal: data.terminal.name,
        series: seriesFor(data),
        igvRateBp: data.billing.igvRateBp,
        admin: data.admin.username
      },
      at
    })
  })()
  return { adminId }
}
