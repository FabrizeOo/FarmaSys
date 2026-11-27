import { withoutCapture } from '../../sync/capture'
import { seriesReview, confirmSeries } from '../sales/service'
import { readFile } from 'node:fs/promises'
import { assertSessionStill } from '../../session-guard'
import { basename } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import { AppError } from '@shared/errors'
import type { SunatConfig, SunatMode } from '@shared/einvoice'
import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { writeAudit } from '../../services/audit'
import { setSecret, hasSecret, getSecret } from '../../services/secrets'
import { getSetting, setSetting } from '../../services/settings'
import { sessionOf } from '../products/handlers'
import { configuredProviders, einvoiceSummary, processQueue, startEInvoiceWorker } from './queue'

function config(): SunatConfig {
  const db = getDb()
  return {
    mode: getSetting<SunatMode>(db, 'sunat_modo', 'simulado'),
    solUser: getSetting<string | null>(db, 'sunat_usuario_sol', null),
    hasSolPassword: hasSecret(db, 'sunat_clave_sol'),
    certificateName: getSetting<string | null>(db, 'sunat_certificado_nombre', null),
    hasCertificatePassword: hasSecret(db, 'sunat_certificado_clave'),
    deadlineDays: getSetting<number>(db, 'sunat_plazo_dias', 3),
    ruc: getSetting<string>(db, 'ruc', ''),
    sunatAvailable: true
  }
}

export function registerEInvoiceHandlers(): void {
  const providers = configuredProviders({ db: getDb(), dataDir: app.getPath('userData'), readSecret: key => getSecret(getDb(), key) })
  handle('einvoice.seriesReview', () => seriesReview(getDb()))
  // Corrección local tras restaurar: no se publica como operación (el servidor no la conoce); el correlativo
  // corregido sube con la próxima venta y el servidor nunca lo deja bajar.
  handle('einvoice.confirmSeries', (input, ctx) => withoutCapture(() => confirmSeries(getDb(), sessionOf(ctx), input.series)))
  handle('einvoice.config', () => config())

  handle('einvoice.saveConfig', (input, ctx) => {
    const s = sessionOf(ctx)
    const db = getDb()
    if (input.mode !== 'simulado') {
      if (!input.solUser) throw new AppError('VALIDACION', 'Ingrese el usuario secundario SOL.')
      if (!input.solPassword && !hasSecret(db, 'sunat_clave_sol')) throw new AppError('VALIDACION', 'Ingrese la clave SOL.')
      if (input.mode === 'sunat_produccion' && !getSetting<string | null>(db, 'sunat_certificado_nombre', null)) {
        throw new AppError('VALIDACION', 'Para producción cargue el certificado digital (.pfx).')
      }
    }
    db.$client.transaction(() => {
      setSetting(db, 'sunat_modo', input.mode)
      setSetting(db, 'sunat_usuario_sol', input.solUser)
      setSetting(db, 'sunat_plazo_dias', input.deadlineDays)
      if (input.solPassword) setSecret(db, 'sunat_clave_sol', input.solPassword)
      if (input.certificatePassword) setSecret(db, 'sunat_certificado_clave', input.certificatePassword)
      // Nunca se auditan las claves: solo si se cambiaron.
      writeAudit(db, {
        userId: s.userId,
        action: 'sunat.configurar',
        entity: 'settings',
        entityId: 'sunat',
        after: { mode: input.mode, solUser: input.solUser, deadlineDays: input.deadlineDays, solPasswordChanged: !!input.solPassword, certificatePasswordChanged: !!input.certificatePassword }
      })
    })()
    return config()
  })

  handle('einvoice.loadCertificate', async (_i, ctx) => {
    const s = sessionOf(ctx)
    const win = BrowserWindow.fromWebContents(ctx.sender) ?? undefined
    const opts = { title: 'Certificado digital', filters: [{ name: 'Certificado digital', extensions: ['pfx', 'p12'] }], properties: ['openFile' as const] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return config()
    const data = await readFile(res.filePaths[0])
    if (data.length > 50_000) throw new AppError('VALIDACION', 'El archivo no parece un certificado digital (es muy grande).')
    // El diálogo pudo quedar abierto mucho tiempo: misma sesión, con permiso y modo configuración vigentes.
    assertSessionStill(s, { permissions: ['config.editar'], configMode: true })
    const db = getDb()
    db.$client.transaction(() => {
      setSecret(db, 'sunat_certificado', data)
      setSetting(db, 'sunat_certificado_nombre', basename(res.filePaths[0]!))
      writeAudit(db, { userId: s.userId, action: 'sunat.certificado', entity: 'settings', entityId: 'sunat', after: { name: basename(res.filePaths[0]!) } })
    })()
    return config()
  })

  handle('einvoice.summary', (_i, ctx) => einvoiceSummary(getDb(), sessionOf(ctx).branchId))
  handle('einvoice.retryNow', async (_i, ctx) => {
    const db = getDb()
    db.$client.prepare("UPDATE einvoice_documents SET next_attempt_at = NULL WHERE status IN ('pendiente', 'incierto')").run()
    await processQueue(db, providers)
    return einvoiceSummary(db, sessionOf(ctx).branchId)
  })

  startEInvoiceWorker(getDb, providers)
}
