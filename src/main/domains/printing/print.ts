import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app, BrowserWindow } from 'electron'
import { AppError } from '@shared/errors'

type PrintFormat = '80mm' | 'A4'

// printToPDF usa pulgadas; webContents.print usa micrómetros (Electron 45).
const TICKET_WIDTH_MM = 80
// Papel largo; Chromium pagina automáticamente si el contenido supera esta altura.
const TICKET_HEIGHT_MM = 1000
const execFileAsync = promisify(execFile)

async function defaultPrinterName(): Promise<string | null> {
  // Electron quitó PrinterInfo.isDefault en v36. Consultar el SO, sin shell ni
  // interpolar nombres de impresora en comandos. Si falla, la lista sigue disponible.
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance -ClassName Win32_Printer -Filter 'Default = TRUE' -ErrorAction Stop | Select-Object -ExpandProperty Name | ConvertTo-Json -Compress"
      ], { windowsHide: true, timeout: 5000, encoding: 'utf8' })
      const name: unknown = stdout.trim() ? JSON.parse(stdout.trim()) : null
      return typeof name === 'string' ? name : null
    }
    const { stdout } = await execFileAsync('lpstat', ['-d'], {
      timeout: 5000, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }
    })
    return /^system default destination:\s*(.+)$/m.exec(stdout)?.[1]?.trim() ?? null
  } catch {
    return null
  }
}

async function withPrintWindow<T>(
  html: string | null,
  format: PrintFormat,
  action: (window: BrowserWindow) => Promise<T>
): Promise<T> {
  await app.whenReady()
  const window = new BrowserWindow({
    show: false,
    width: format === '80mm' ? 303 : 794,
    height: 600,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      sandbox: true
    }
  })
  try {
    if (html !== null) {
      await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    }
    return await action(window)
  } finally {
    // destroy también garantiza el cierre si falla la carga o el trabajo de impresión.
    if (!window.isDestroyed()) window.destroy()
  }
}

function printError(reason: string): string {
  if (/cancel/i.test(reason)) return 'La impresión fue cancelada.'
  if (/invalid printer|printer settings/i.test(reason)) {
    return 'La configuración de la impresora no es válida. Revise la impresora seleccionada y el tamaño de papel.'
  }
  return 'No se pudo imprimir el comprobante. Verifique que la impresora esté conectada, tenga papel y esté disponible.'
}

export async function printHtml(
  html: string,
  opts: { deviceName: string | null; format: PrintFormat; silent: boolean }
): Promise<{ ok: boolean; error: string | null }> {
  try {
    return await withPrintWindow(html, opts.format, (window) => new Promise((resolve) => {
      window.webContents.print({
        silent: opts.silent,
        deviceName: opts.deviceName ?? '',
        printBackground: true,
        margins: { marginType: 'none' },
        pageSize: opts.format === 'A4'
          ? 'A4'
          : { width: TICKET_WIDTH_MM * 1000, height: TICKET_HEIGHT_MM * 1000 }
      }, (success, reason) => resolve({ ok: success, error: success ? null : printError(reason) }))
    }))
  } catch {
    return { ok: false, error: printError('') }
  }
}

export async function htmlToPdf(html: string, format: PrintFormat): Promise<Buffer> {
  try {
    return await withPrintWindow(html, format, (window) => window.webContents.printToPDF({
      pageSize: format === 'A4'
        ? 'A4'
        : { width: TICKET_WIDTH_MM / 25.4, height: TICKET_HEIGHT_MM / 25.4 },
      printBackground: true,
      displayHeaderFooter: false,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      preferCSSPageSize: format === 'A4'
    }))
  } catch {
    throw new Error('No se pudo generar el PDF del comprobante. Intente nuevamente.')
  }
}

/**
 * PDF A4 de un reporte: orientación, márgenes y pie de página con numeración ("Página 1 de 3").
 * El pie es una plantilla HTML de Chromium (clases pageNumber/totalPages); su texto debe venir escapado.
 */
export async function reportHtmlToPdf(html: string, opts: { landscape: boolean; footerHtml: string }): Promise<Buffer> {
  // Un reporte grande supera el límite de 2 MB de las URL data: de Chromium: se carga desde un archivo temporal.
  const file = join(tmpdir(), `farmasys-reporte-${randomUUID()}.html`)
  try {
    await writeFile(file, html, 'utf8')
    return await withPrintWindow(null, 'A4', async (window) => {
      await window.loadFile(file)
      return window.webContents.printToPDF({
        pageSize: 'A4',
        landscape: opts.landscape,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: opts.footerHtml,
        // Pulgadas: ~10 mm a los lados, ~16 mm abajo para el pie.
        margins: { top: 0.4, bottom: 0.62, left: 0.4, right: 0.4 }
      })
    })
  } catch {
    throw new AppError('REGLA_NEGOCIO', 'No se pudo generar el PDF del reporte. Intente nuevamente o expórtelo a Excel.')
  } finally {
    await rm(file, { force: true }).catch(() => undefined)
  }
}

export async function listPrinters(): Promise<{ name: string; isDefault: boolean }[]> {
  try {
    return await withPrintWindow(null, 'A4', async (window) => {
      const printers = await window.webContents.getPrintersAsync()
      const defaultName = printers.length ? await defaultPrinterName() : null
      return printers.map(({ name }) => ({ name, isDefault: name === defaultName }))
    })
  } catch {
    throw new Error('No se pudo obtener la lista de impresoras. Revise las impresoras instaladas en el equipo.')
  }
}
