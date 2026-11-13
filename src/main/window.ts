import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import { join } from 'node:path'
import { loadPrefs } from './prefs'

let mainWindow: BrowserWindow | null = null

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

export function createMainWindow(): BrowserWindow {
  const prefs = loadPrefs()
  nativeTheme.themeSource = prefs.theme
  const { workAreaSize } = screen.getPrimaryDisplay()

  const win = new BrowserWindow({
    width: Math.min(1366, workAreaSize.width),
    height: Math.min(800, workAreaSize.height),
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'FarmaSys',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1220' : '#f8fafc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // Con el modo liviano se reduce el trabajo en segundo plano.
      backgroundThrottling: prefs.lightMode
    }
  })
  win.setMenu(null)

  win.once('ready-to-show', () => {
    // En pantallas pequeñas (laptops antiguas, 1366×768) se abre maximizada.
    if (workAreaSize.width <= 1400) win.maximize()
    win.show()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }

  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools()
    })
  }

  win.on('closed', () => {
    mainWindow = null
  })
  mainWindow = win
  return win
}
