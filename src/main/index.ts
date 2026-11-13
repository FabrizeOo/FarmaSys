import { app, dialog } from 'electron'
import { join } from 'node:path'
import { setupLogger, log } from './logger'
import { loadPrefs } from './prefs'
import { backupsDir, databasePath, migrationsDir } from './paths'
import { closeDb, openDatabase, setDb } from './db/client'
import { runMigrations } from './db/migrate'
import { registerIpc } from './ipc/registry'
import { applySecurityPolicies, isTrustedSender } from './security'
import { createMainWindow, getMainWindow } from './window'
import { registerSystemHandlers, setSchemaVersion } from './domains/system/handlers'
import { heavyWorker } from './services/worker-pool'
import { demoStatus, registerDemoHandlers, seedIfEmpty } from './domains/demo/handlers'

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

  app.on('will-quit', () => {
    void heavyWorker.terminate()
    closeDb()
  })
}

/** Prueba de humo: la interfaz carga, el menú aparece y el IPC responde a través del preload. */
function runSmokeTest(win: Electron.BrowserWindow): void {
  const fail = (reason: string) => {
    log.error(`SMOKE FAIL: ${reason}`)
    app.exit(1)
  }
  const timer = setTimeout(() => fail('tiempo agotado'), 30_000)
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning') log.warn(`[renderer ${event.level}] ${event.message}`)
  })
  win.webContents.on('preload-error', (_e, path, error) => log.error(`[preload] ${path}`, error))
  win.webContents.once('did-fail-load', (_e, code, desc) => fail(`no cargó (${code} ${desc})`))
  win.webContents.once('did-finish-load', () => {
    void (async () => {
      try {
        const result = (await win.webContents.executeJavaScript(`
          new Promise((resolve) => {
            const started = Date.now();
            const tick = async () => {
              const nav = document.querySelector('nav[aria-label="Menú principal"]');
              if (nav) {
                const health = await window.api.invoke('system.health', undefined);
                const bad = await window.api.invoke('canal.inexistente', undefined);
                resolve({ nav: nav.children.length, health, bad });
              } else if (Date.now() - started > 15000) resolve({ nav: 0 });
              else setTimeout(tick, 100);
            };
            tick();
          })`)) as { nav: number; health?: { ok: boolean }; bad?: { ok: boolean } }
        clearTimeout(timer)
        if (result.nav < 5) return fail('el menú no se mostró')
        if (!result.health?.ok) return fail(`system.health falló: ${JSON.stringify(result.health)}`)
        if (result.bad?.ok !== false) return fail('un canal inexistente no fue rechazado')
        const shot = process.env['FARMASYS_SMOKE_SCREENSHOT']
        if (shot) {
          await new Promise((r) => setTimeout(r, 800))
          const image = await win.webContents.capturePage()
          const { writeFileSync } = await import('node:fs')
          writeFileSync(shot, image.toPNG())
        }
        log.info(`SMOKE OK: ${JSON.stringify(result)}`)
        console.log('SMOKE OK')
        app.exit(0)
      } catch (err) {
        fail(String(err))
      }
    })()
  })
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

async function bootstrap(): Promise<void> {
  try {
    applySecurityPolicies()

    const db = openDatabase(databasePath())
    setDb(db)
    const result = runMigrations(db, migrationsDir(), (tag) => join(backupsDir(), `${stamp()}-${tag}.db`))
    setSchemaVersion(result.schemaVersion)
    log.info(`Base de datos lista (${result.schemaVersion}); migraciones aplicadas: ${result.applied}`)

    // Solo desarrollo/pruebas: cargar datos de prueba automáticamente en una base vacía.
    if (process.env['FARMASYS_SEED_DEMO'] === '1' && !demoStatus(db).hasDemoData && demoStatus(db).products === 0) {
      seedIfEmpty(db)
    }

    registerSystemHandlers()
    registerDemoHandlers()
    registerIpc(isTrustedSender)
    const win = createMainWindow()
    if (SMOKE_TEST) runSmokeTest(win)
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
