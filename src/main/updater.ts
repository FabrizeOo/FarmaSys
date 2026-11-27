import { app, Notification } from 'electron'
import electronUpdater from 'electron-updater'
import { log } from './logger'

/**
 * Actualizaciones automáticas desde GitHub Releases (electron-updater). Solo en la app instalada.
 * La nueva versión se descarga en segundo plano y se instala AL CERRAR el programa: nunca interrumpe una venta.
 * Sin internet no pasa nada: se vuelve a intentar más tarde.
 */
const CHECK_EVERY_MS = 6 * 3_600_000

export function startAutoUpdates(): void {
  if (!app.isPackaged || process.env['FARMASYS_NO_UPDATES'] === '1') return
  const { autoUpdater } = electronUpdater
  autoUpdater.logger = log
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = false

  autoUpdater.on('update-downloaded', (info) => {
    log.info(`Actualización ${info.version} descargada; se instalará al cerrar FarmaSys`)
    if (Notification.isSupported()) {
      new Notification({
        title: 'FarmaSys: actualización lista',
        body: `La versión ${info.version} se instalará automáticamente cuando cierre el programa.`
      }).show()
    }
  })
  autoUpdater.on('error', (err) => log.warn('No se pudo buscar actualizaciones', err instanceof Error ? err.message : err))

  const check = () => void autoUpdater.checkForUpdates().catch(() => undefined)
  // Primera búsqueda a los 2 minutos: no compite con el arranque ni con el primer respaldo.
  setTimeout(check, 120_000).unref()
  setInterval(check, CHECK_EVERY_MS).unref()
}
