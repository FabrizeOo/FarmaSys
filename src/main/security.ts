import { app, session, shell, type IpcMainInvokeEvent } from 'electron'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const DEV_URL = process.env['ELECTRON_RENDERER_URL']

/** URL base desde la que se carga la interfaz. Todo lo que no venga de aquí es ajeno. */
export function rendererBaseUrl(): string {
  if (!app.isPackaged && DEV_URL) return new URL(DEV_URL).origin
  return pathToFileURL(join(import.meta.dirname, '../renderer')).href
}

function isAppUrl(url: string | undefined): boolean {
  if (!url) return false
  const base = rendererBaseUrl()
  if (base.startsWith('file:')) {
    // En Windows la letra de unidad puede venir en mayúscula o minúscula (C: / c:).
    const norm = (u: string) => {
      const decoded = decodeURI(u)
      return process.platform === 'win32' ? decoded.toLowerCase() : decoded
    }
    try {
      return norm(url).startsWith(`${norm(base)}/`)
    } catch {
      return false
    }
  }
  return url === base || url.startsWith(`${base}/`)
}

export function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  // Solo el frame principal de nuestra propia interfaz puede llamar al proceso main.
  return !!frame && frame.parent === null && isAppUrl(frame.url)
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

/** Endurecimiento global: sin ventanas nuevas, sin navegación externa, sin permisos del navegador. */
export function applySecurityPolicies(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)

  if (app.isPackaged) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CSP] }
      })
    })
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      // Los enlaces externos (ayuda, SUNAT) se abren en el navegador del sistema.
      if (url.startsWith('https://')) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })
}
