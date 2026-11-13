import { app, BrowserWindow, nativeTheme } from 'electron'
import { statSync } from 'node:fs'
import os from 'node:os'
import { handle, emit } from '../../ipc/registry'
import { getDb } from '../../db/client'
import { databasePath, dataDir } from '../../paths'
import { loadPrefs, savePrefs } from '../../prefs'
import { heavyWorker } from '../../services/worker-pool'
import { getSyncStatus } from '../../services/sync/status'

let schemaVersion = 'desconocida'

export function setSchemaVersion(version: string): void {
  schemaVersion = version
}

export function registerSystemHandlers(): void {
  handle('system.info', () => {
    const totalMemoryMb = Math.round(os.totalmem() / 1024 / 1024)
    const cpuCount = os.cpus().length
    return {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron ?? '',
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      totalMemoryMb,
      cpuCount,
      dataDir: dataDir(),
      isPackaged: app.isPackaged,
      lowSpecHint: totalMemoryMb < 6 * 1024 || cpuCount <= 2
    }
  })

  handle('system.health', async () => {
    const db = getDb()
    const journalMode = String(db.$client.pragma('journal_mode', { simple: true }))
    let sizeKb = 0
    try {
      sizeKb = Math.round(statSync(databasePath()).size / 1024)
    } catch {
      sizeKb = 0
    }
    const started = performance.now()
    let workerOk = true
    try {
      await heavyWorker.run('ping', { sentAt: Date.now() }, 10_000)
    } catch {
      workerOk = false
    }
    const roundTripMs = Math.round(performance.now() - started)
    return {
      database: { ok: true, journalMode, schemaVersion, sizeKb },
      worker: { ok: workerOk, roundTripMs }
    }
  })

  handle('prefs.get', () => loadPrefs())

  handle('prefs.update', (patch) => {
    const next = savePrefs(patch)
    nativeTheme.themeSource = next.theme
    for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, 'prefs.changed', next)
    return next
  })

  handle('sync.status', () => getSyncStatus())

  handle('app.relaunch', () => {
    app.relaunch()
    app.exit(0)
  })
}
