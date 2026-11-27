import { BrowserWindow, dialog } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { getDb } from '../../db/client'
import { handle, type HandlerContext } from '../../ipc/registry'
import { AppError } from '@shared/errors'
import { databasePath } from '../../paths'
import { isLiveDatabasePath } from '../../services/backup'
import type { Session } from '../../session'
import { buildProductTemplate, parseProductWorkbook } from './excel'
import { applyImport, discardImport, storePreview } from './import'
import { catalogOptions, createNamed, ensureSearchIndex, getProduct, saveProduct, searchProducts, setProductActive, viewContext } from './service'

const MAX_IMPORT_BYTES = 10 * 1024 * 1024

export function sessionOf(ctx: HandlerContext): Session {
  if (!ctx.session) throw new AppError('NO_AUTENTICADO', 'Su sesión terminó. Vuelva a ingresar.')
  return ctx.session
}

export function windowOf(ctx: HandlerContext): BrowserWindow | null {
  return BrowserWindow.fromWebContents(ctx.sender)
}

/** Guarda un archivo con el diálogo del sistema. */
export async function saveWithDialog(
  ctx: HandlerContext,
  defaultName: string,
  data: Buffer,
  filter: { name: string; extensions: string[] } = { name: 'Excel', extensions: ['xlsx'] },
  /** Se llama tras cerrar el diálogo y antes de escribir (p. ej. revalidar la sesión); si lanza, no se escribe. */
  beforeWrite?: () => void
): Promise<{ saved: boolean; path: string | null }> {
  const win = windowOf(ctx)
  const opts = { defaultPath: defaultName, filters: [filter] }
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (res.canceled || !res.filePath) return { saved: false, path: null }
  // Nunca se escribe sobre la base de datos ni sus archivos (un PDF encima de la base la destruiría).
  if (isLiveDatabasePath(res.filePath, databasePath())) {
    throw new AppError('REGLA_NEGOCIO', 'Esa es la carpeta de datos del sistema. Guarde el archivo en otra carpeta (por ejemplo, Documentos).')
  }
  beforeWrite?.()
  try {
    await writeFile(res.filePath, data)
  } catch {
    throw new AppError('REGLA_NEGOCIO', 'No se pudo guardar el archivo. Si está abierto en Excel, ciérrelo e intente de nuevo.')
  }
  return { saved: true, path: res.filePath }
}

export function registerProductHandlers(): void {
  ensureSearchIndex(getDb())

  handle('products.search', (q, ctx) => searchProducts(getDb(), viewContext(sessionOf(ctx)), q))
  handle('products.get', ({ id }, ctx) => getProduct(getDb(), viewContext(sessionOf(ctx)), id))

  handle('products.save', ({ id, product, priceReason }, ctx) => {
    const session = sessionOf(ctx)
    const db = getDb()
    const savedId = saveProduct(db, session, id, product, { canEditPrices: session.permissions.has('precios.editar'), priceReason })
    return getProduct(db, viewContext(session), savedId)
  })

  handle('products.setActive', ({ id, active }, ctx) => {
    const session = sessionOf(ctx)
    setProductActive(getDb(), session, id, active)
    return getProduct(getDb(), viewContext(session), id)
  })

  handle('catalog.options', () => catalogOptions(getDb()))
  handle('catalog.createCategory', ({ name }, ctx) => createNamed(getDb(), sessionOf(ctx), 'categories', name))
  handle('catalog.createLaboratory', ({ name }, ctx) => createNamed(getDb(), sessionOf(ctx), 'laboratories', name))

  handle('products.importTemplate', async (_input, ctx) => saveWithDialog(ctx, 'Plantilla productos FarmaSys.xlsx', await buildProductTemplate()))

  handle('products.importPreview', async (_input, ctx) => {
    const session = sessionOf(ctx)
    const win = windowOf(ctx)
    const opts = { properties: ['openFile' as const], filters: [{ name: 'Excel', extensions: ['xlsx'] }] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const file = res.filePaths[0]
    if (res.canceled || !file) return null
    const info = await stat(file)
    if (info.size > MAX_IMPORT_BYTES) throw new AppError('VALIDACION', 'El archivo es demasiado grande (máximo 10 MB).')
    let data: Buffer
    try {
      data = await readFile(file)
    } catch {
      throw new AppError('REGLA_NEGOCIO', 'No se pudo leer el archivo. Si está abierto en Excel, ciérrelo e intente de nuevo.')
    }
    const parsed = await parseProductWorkbook(data)
    return storePreview(session, basename(file), parsed.rows, parsed.errors)
  })

  handle('products.importApply', ({ token }, ctx) => applyImport(getDb(), sessionOf(ctx), token))
  handle('products.importDiscard', ({ token }, ctx) => discardImport(sessionOf(ctx), token))
}
