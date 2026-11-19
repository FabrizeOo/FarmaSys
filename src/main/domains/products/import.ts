import { randomUUID } from 'node:crypto'
import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import type { ImportIssue, ProductImportRow } from '@shared/catalog'
import type { ImportPreview, ImportResult } from '@shared/ipc/contract'
import { writeAudit } from '../../services/audit'
import { registerInitialStock } from '../inventory/service'
import { saveProduct } from './service'

/** Importaciones validadas esperando confirmación (en memoria, 15 minutos, solo para quien las subió). */
interface Pending {
  userId: string
  fileName: string
  rows: ProductImportRow[]
  createdAt: number
}
const pending = new Map<string, Pending>()
const TTL_MS = 15 * 60_000

function purge(now: number): void {
  for (const [k, v] of pending) if (now - v.createdAt > TTL_MS) pending.delete(k)
}

export function storePreview(session: Session, fileName: string, rows: ProductImportRow[], errors: ImportIssue[], now = Date.now()): ImportPreview {
  purge(now)
  // Una sola importación pendiente por usuario.
  for (const [k, v] of pending) if (v.userId === session.userId) pending.delete(k)
  const token = randomUUID()
  pending.set(token, { userId: session.userId, fileName, rows, createdAt: now })
  return {
    token,
    fileName,
    validRows: rows.length,
    withInitialStock: rows.filter((r) => r.initialStock).length,
    errors: errors.slice(0, 500),
    sample: rows.slice(0, 50).map((r) => ({
      rowNumber: r.rowNumber,
      internalCode: r.product.internalCode,
      name: r.product.name,
      laboratory: r.product.laboratoryName,
      units: r.product.units.length,
      initialQty: r.initialStock?.qtyBase ?? null
    }))
  }
}

export function discardImport(session: Session, token: string): void {
  const p = pending.get(token)
  if (p && p.userId === session.userId) pending.delete(token)
}

/**
 * Crea los productos de la importación. Cada fila va en su propio punto de guardado: si una falla
 * (código repetido, código de barras de otro producto…) se informa y las demás se crean igual.
 * Solo crea productos nuevos; no modifica los existentes.
 */
export function applyImport(db: Db, session: Session, token: string, now = Date.now()): ImportResult {
  purge(now)
  const p = pending.get(token)
  if (!p || p.userId !== session.userId) throw new AppError('NO_ENCONTRADO', 'La importación venció. Vuelva a elegir el archivo.')
  pending.delete(token)
  const canEditPrices = session.permissions.has('precios.editar')
  const canStock = session.permissions.has('inventario.ajustar')
  const canCost = session.permissions.has('costos.ver')
  const errors: ImportIssue[] = []
  let created = 0
  let stockLoaded = 0
  const at = new Date(now).toISOString()
  db.$client.transaction(() => {
    for (const row of p.rows) {
      try {
        db.$client.transaction(() => {
          const code = row.product.internalCode
          if (code && db.$client.prepare('SELECT 1 FROM products WHERE internal_code = ? COLLATE NOCASE').get(code)) {
            throw new AppError('CONFLICTO', `Ya existe un producto con el código ${code} (no se modifican productos existentes).`)
          }
          const id = saveProduct(db, session, null, row.product, { canEditPrices, at, priceReason: 'Importación desde Excel' })
          if (row.initialStock) {
            if (!canStock) throw new AppError('SIN_PERMISO', 'Su usuario no puede cargar stock inicial.')
            const cost = row.initialStock.unitCostMicro
            if (cost !== null && !canCost) throw new AppError('SIN_PERMISO', 'Su usuario no puede registrar costos.')
            registerInitialStock(
              db,
              session,
              {
                productId: id,
                lines: [
                  {
                    lotCode: row.initialStock.lotCode,
                    expiryDate: row.initialStock.expiryDate,
                    qtyBase: row.initialStock.qtyBase,
                    unitCostCents: cost === null ? null : cost / 10_000
                  }
                ]
              },
              canCost,
              now
            )
            stockLoaded++
          }
          created++
        })()
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        errors.push({ rowNumber: row.rowNumber, column: null, message: err.message })
      }
    }
    writeAudit(db, {
      userId: session.userId,
      action: 'producto.importar',
      entity: 'products',
      after: { fileName: p.fileName, created, stockLoaded, errors: errors.length },
      at
    })
  })()
  return { created, stockLoaded, errors }
}
