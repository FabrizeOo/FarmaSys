import { app, dialog } from 'electron'
import { join } from 'node:path'
import { setupLogger, log } from './logger'
import { loadPrefs } from './prefs'
import { backupsDir, databasePath, migrationsDir } from './paths'
import { closeDb, openDatabase, setDb } from './db/client'
import { runMigrations } from './db/migrate'
import { isCaptureEnabled, loadCaptureState, recoverOrphans } from './sync/capture'
import { registerIpc } from './ipc/registry'
import { applySecurityPolicies, isTrustedSender } from './security'
import { createMainWindow, getMainWindow } from './window'
import { registerSystemHandlers, setSchemaVersion } from './domains/system/handlers'
import { heavyWorker } from './services/worker-pool'
import { demoStatus, registerDemoHandlers, seedIfEmpty } from './domains/demo/handlers'
import { registerAuthHandlers } from './domains/auth/handlers'
import { registerSetupHandlers } from './domains/setup/handlers'
import { registerUserHandlers } from './domains/users/handlers'
import { registerAuditHandlers } from './domains/audit/handlers'
import { registerProductHandlers } from './domains/products/handlers'
import { registerInventoryHandlers } from './domains/inventory/handlers'
import { registerPurchaseHandlers } from './domains/purchases/handlers'
import { registerSalesHandlers } from './domains/sales/handlers'
import { registerEInvoiceHandlers } from './domains/einvoice/handlers'
import { registerCashHandlers } from './domains/cash/handlers'
import { registerDashboardHandlers } from './domains/dashboard/handlers'
import { registerReportHandlers } from './domains/reports/handlers'
import { registerDocLookupHandlers } from './domains/doclookup/handlers'
import { registerPharmacyHandlers } from './domains/pharmacy/handlers'
import { registerCloudHandlers, startCloudIfConfigured, stopCloud } from './domains/cloud/handlers'
import { backupInProgress, recoverInterruptedRestore, registerBackupHandlers, startBackupScheduler, waitForBackups } from './domains/backup/handlers'
import { runSmokeTest } from './smoke'
import { startAutoUpdates } from './updater'

app.setAppUserModelId('pe.farmasys.app')

// Carpeta de datos alternativa (pruebas automáticas y simulación de varias PCs en una sola máquina).
const customDataDir = process.env['FARMASYS_DATA_DIR']
if (customDataDir) app.setPath('userData', customDataDir)
const SMOKE_TEST = process.env['FARMASYS_SMOKE_TEST'] === '1'

setupLogger()

// Una sola instancia: dos ventanas escribiendo en la misma base causarían confusión.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = getMainWindow()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  // Debe decidirse antes de 'ready'.
  if (loadPrefs().disableGpu) app.disableHardwareAcceleration()

  void app.whenReady().then(bootstrap)

  app.on('window-all-closed', () => {
    app.quit()
  })

  let quitting = false
  app.on('will-quit', (event) => {
    // Un respaldo en curso (p. ej. el del cierre de caja) termina antes de cerrar: si no, quedaría a medias.
    if (!quitting && backupInProgress()) {
      event.preventDefault()
      quitting = true
      void waitForBackups().finally(() => app.quit())
      return
    }
    void stopCloud()
    void heavyWorker.terminate()
    closeDb()
  })
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

async function bootstrap(): Promise<void> {
  try {
    applySecurityPolicies()

    recoverInterruptedRestore()
    const db = openDatabase(databasePath())
    setDb(db)
    const result = runMigrations(db, migrationsDir(), (tag) => join(backupsDir(), `${stamp()}-${tag}.db`))
    setSchemaVersion(result.schemaVersion)
    // Captura de operaciones para la nube: activa solo si esta PC ya está conectada; recupera lo que quedó a medias.
    loadCaptureState(db)
    if (isCaptureEnabled(db)) recoverOrphans(db)
    log.info(`Base de datos lista (${result.schemaVersion}); migraciones aplicadas: ${result.applied}`)

    // Solo desarrollo/pruebas: cargar datos de prueba automáticamente en una base vacía.
    if (process.env['FARMASYS_SEED_DEMO'] === '1' && !demoStatus(db).hasDemoData && demoStatus(db).products === 0) {
      seedIfEmpty(db)
    }

    registerSystemHandlers()
    registerDemoHandlers()
    registerAuthHandlers()
    registerSetupHandlers()
    registerUserHandlers()
    registerAuditHandlers()
    registerProductHandlers()
    registerInventoryHandlers()
    registerPurchaseHandlers()
    registerSalesHandlers()
    registerEInvoiceHandlers()
    registerCashHandlers()
    registerDashboardHandlers()
    registerReportHandlers()
    registerBackupHandlers()
    registerCloudHandlers()
    registerDocLookupHandlers()
    registerPharmacyHandlers()
    registerIpc(isTrustedSender)
    const win = createMainWindow()
    if (SMOKE_TEST) runSmokeTest(win)
    else {
      startBackupScheduler()
      startCloudIfConfigured(db)
      startAutoUpdates()
    }
  } catch (err) {
    log.error('Error al iniciar', err)
    dialog.showErrorBox(
      'FarmaSys no pudo iniciar',
      'Ocurrió un problema al abrir la base de datos. Sus datos no se han modificado. ' +
        'Reinicie la computadora e intente de nuevo; si continúa, comuníquese con soporte.'
    )
    app.exit(1)
  }
}
