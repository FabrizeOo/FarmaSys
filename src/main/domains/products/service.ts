import type { Db } from '../../db/client'
import type { Session } from '../../session'
import { AppError } from '@shared/errors'
import { unitKey } from '@shared/units'
import { equivalenceKeyFor, newId, naturalId } from '@shared/ids'
import { addDays, limaDate } from '@shared/dates'
import type {
  CatalogOptions,
  PriceHistoryRow,
  ProductData,
  ProductDetail,
  ProductRow,
  ProductSearch,
  ProductUnitInfo,
  SaleCondition
} from '@shared/catalog'
import type { TaxAffectation } from '@shared/tax'
import { writeAudit } from '../../services/audit'
import { getSetting } from '../../services/settings'
import { averageCostMicro, averageCostsMicro, productLots } from '../inventory/ledger'

export interface ViewContext {
  branchId: string
  today: string
  withCosts: boolean
}

export function viewContext(session: Session, today = limaDate()): ViewContext {
  return { branchId: session.branchId, today, withCosts: session.permissions.has('costos.ver') }
}

// ---------- Índice de búsqueda (FTS5) ----------

/** Vuelve a indexar un producto. Llamar dentro de la transacción que lo modificó. */
// Los códigos de barras se preagregan con GROUP BY (una subconsulta correlacionada sin índice sería cuadrática).
const FTS_SELECT = `INSERT INTO products_fts (product_id, name, dci, laboratory, codes)
  WITH bc AS (SELECT product_id, group_concat(barcode, ' ') AS codes FROM product_barcodes
              WHERE deleted_at IS NULL GROUP BY product_id)
  SELECT p.id, p.name, COALESCE(p.dci, '') || ' ' || COALESCE(p.concentration, ''), COALESCE(l.name, ''),
         p.internal_code || ' ' || COALESCE(bc.codes, '')
  FROM products p LEFT JOIN laboratories l ON l.id = p.laboratory_id LEFT JOIN bc ON bc.product_id = p.id
  WHERE p.deleted_at IS NULL`

export function reindexProduct(db: Db, productId: string): void {
  const sql = db.$client
  sql.prepare('DELETE FROM products_fts WHERE product_id = ?').run(productId)
  sql.prepare(`${FTS_SELECT} AND p.id = ?`).run(productId)
}

/** Vacía el índice y lo rellena con un solo INSERT ... SELECT (sin borrados por producto). */
export function rebuildSearchIndex(db: Db): void {
  const sql = db.$client
  sql.transaction(() => {
    sql.prepare('DELETE FROM products_fts').run()
    sql.prepare(FTS_SELECT).run()
  })()
}

/**
 * Reconstruye el índice completo al arrancar (unos ms por cada mil productos): así se corrige
 * cualquier desfase, incluso de contenido, venga de la semilla, de una restauración o de la sincronización.
 */
export function ensureSearchIndex(db: Db): void {
  rebuildSearchIndex(db)
}

/** Convierte lo que escribe el usuario en una consulta FTS5 segura (cada palabra como prefijo). */
export function ftsQuery(q: string): string | null {
  const tokens = q
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0)
    .slice(0, 8)
  if (tokens.length === 0) return null
  return tokens.map((t) => `"${t}"*`).join(' ')
}

// ---------- Lectura ----------

interface RowSql {
  matched_unit_id?: string | null
  exact?: number
  id: string
  internal_code: string
  name: string
  dci: string | null
  concentration: string | null
  dosage_form: string | null
  laboratory: string | null
  category: string | null
  sale_condition: string
  tax_affectation: string
  base_unit_name: string
  active: number
  min_stock_base: number
  shelf_location: string | null
  stock: number
  sellable: number
  nearest_expiry: string | null
  default_unit: string | null
  default_price: number | null
  base_price: number | null
}

const ROW_SELECT = `
  SELECT p.id, p.internal_code, p.name, p.dci, p.concentration, p.dosage_form, l.name AS laboratory, c.name AS category,
         p.sale_condition, p.tax_affectation, p.base_unit_name, p.active, p.min_stock_base, p.shelf_location,
         COALESCE(s.stock, 0) AS stock, COALESCE(s.sellable, 0) AS sellable, s.nearest_expiry,
         du.name AS default_unit, du.price_cents AS default_price, bu.price_cents AS base_price
  FROM products p
  LEFT JOIN laboratories l ON l.id = p.laboratory_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN (
    SELECT b.product_id, SUM(b.qty_base) AS stock,
           SUM(CASE WHEN lo.expiry_date >= @today THEN b.qty_base ELSE 0 END) AS sellable,
           MIN(CASE WHEN b.qty_base > 0 AND lo.expiry_date >= @today THEN lo.expiry_date END) AS nearest_expiry
    FROM stock_balances b JOIN lots lo ON lo.id = b.lot_id
    WHERE b.branch_id = @branch GROUP BY b.product_id
  ) s ON s.product_id = p.id
  LEFT JOIN product_units du ON du.id = (
    SELECT u.id FROM product_units u WHERE u.product_id = p.id AND u.active = 1 AND u.deleted_at IS NULL
    ORDER BY u.is_default DESC, u.factor ASC LIMIT 1)
  LEFT JOIN product_units bu ON bu.product_id = p.id AND bu.factor = 1 AND bu.deleted_at IS NULL
  WHERE p.deleted_at IS NULL`

function mapRow(r: RowSql): ProductRow {
  return {
    id: r.id,
    matchedUnitId: r.matched_unit_id ?? null,
    exactCodeMatch: r.exact === 1,
    internalCode: r.internal_code,
    name: r.name,
    dci: r.dci,
    concentration: r.concentration,
    dosageForm: r.dosage_form,
    laboratory: r.laboratory,
    category: r.category,
    saleCondition: r.sale_condition as SaleCondition,
    taxAffectation: r.tax_affectation as TaxAffectation,
    baseUnitName: r.base_unit_name,
    active: r.active === 1,
    stockBase: r.stock,
    sellableBase: r.sellable,
    expiredBase: r.stock - r.sellable,
    minStockBase: r.min_stock_base,
    nearestExpiry: r.nearest_expiry,
    defaultUnitName: r.default_unit ?? r.base_unit_name,
    defaultPriceCents: r.default_price ?? 0,
    basePriceCents: r.base_price ?? 0,
    shelfLocation: r.shelf_location
  }
}

function withCost(db: Db, ctx: ViewContext, row: ProductRow): ProductRow {
  return ctx.withCosts ? { ...row, avgCostMicro: averageCostMicro(db, ctx.branchId, row.id) } : row
}

/** Agrega el costo promedio a un listado (una sola consulta) si la sesión puede ver costos. */
function withCosts(db: Db, ctx: ViewContext, rows: ProductRow[]): ProductRow[] {
  if (!ctx.withCosts) return rows
  const costs = averageCostsMicro(db, ctx.branchId, rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, avgCostMicro: costs.get(r.id) ?? null }))
}

export function searchProducts(db: Db, ctx: ViewContext, s: ProductSearch): ProductRow[] {
  const sql = db.$client
  const params: Record<string, unknown> = { branch: ctx.branchId, today: ctx.today, limit: s.limit }
  const where: string[] = []
  if (s.filter === 'inactivos') where.push('p.active = 0')
  else if (s.filter !== 'todos' || !s.q) where.push('p.active = 1')
  if (s.categoryId) {
    where.push('p.category_id = @category')
    params['category'] = s.categoryId
  }
  if (s.filter === 'stock_bajo') where.push('COALESCE(s.sellable, 0) < p.min_stock_base')
  if (s.filter === 'sin_stock') where.push('COALESCE(s.sellable, 0) <= 0')
  if (s.filter === 'vencidos') where.push('COALESCE(s.stock, 0) - COALESCE(s.sellable, 0) > 0')
  if (s.filter === 'por_vencer') {
    const days = Math.max(...expiryAlertDays(db))
    params['horizon'] = addDays(ctx.today, days)
    where.push('s.nearest_expiry IS NOT NULL AND s.nearest_expiry <= @horizon')
  }

  let rows: RowSql[]
  const extra = where.length ? ` AND ${where.join(' AND ')}` : ''
  const fts = s.q ? ftsQuery(s.q) : null
  if (s.q && !fts) return []
  if (fts) {
    params['q'] = s.q
    params['fts'] = fts
    // Coincidencia exacta de código de barras o código interno primero; luego relevancia FTS.
    rows = sql
      .prepare(
        `WITH hits AS (
           SELECT product_id AS id, 1 AS exact, 0 AS rank FROM product_barcodes WHERE barcode = @q AND deleted_at IS NULL
           UNION ALL SELECT id, 1, 0 FROM products WHERE internal_code = @q COLLATE NOCASE
           UNION ALL SELECT product_id, 0, bm25(products_fts, 0, 10.0, 5.0, 2.0, 1.0) FROM products_fts WHERE products_fts MATCH @fts
         ), best AS (SELECT id, MAX(exact) AS exact, MIN(CASE WHEN exact = 0 THEN rank END) AS rank FROM hits GROUP BY id)
         SELECT r.*, best.exact, (SELECT b.unit_id FROM product_barcodes b
           WHERE b.product_id = r.id AND b.barcode = @q AND b.deleted_at IS NULL LIMIT 1) AS matched_unit_id
         FROM (${ROW_SELECT}${extra}) r JOIN best ON best.id = r.id
         ORDER BY best.exact DESC, best.rank, r.name LIMIT @limit`
      )
      .all(params) as RowSql[]
  } else {
    rows = sql.prepare(`${ROW_SELECT}${extra} ORDER BY p.name COLLATE NOCASE LIMIT @limit`).all(params) as RowSql[]
  }
  return withCosts(db, ctx, rows.map(mapRow))
}

function getRow(db: Db, ctx: ViewContext, id: string): ProductRow | null {
  const r = db.$client.prepare(`${ROW_SELECT} AND p.id = @id`).get({ branch: ctx.branchId, today: ctx.today, id }) as
    | RowSql
    | undefined
  return r ? mapRow(r) : null
}

/** Genéricos equivalentes: mismo DCI + concentración + forma, ordenados del más barato al más caro. */
export function equivalents(db: Db, ctx: ViewContext, productId: string): ProductRow[] {
  const key = db.$client.prepare('SELECT equivalence_key FROM products WHERE id = ?').get(productId) as
    | { equivalence_key: string | null }
    | undefined
  if (!key?.equivalence_key) return []
  const rows = db.$client
    .prepare(`${ROW_SELECT} AND p.equivalence_key = @key AND p.id <> @id AND p.active = 1 ORDER BY base_price, p.name LIMIT 30`)
    .all({ branch: ctx.branchId, today: ctx.today, key: key.equivalence_key, id: productId }) as RowSql[]
  return withCosts(db, ctx, rows.map(mapRow))
}

export function getProduct(db: Db, ctx: ViewContext, id: string): ProductDetail {
  const sql = db.$client
  const row = getRow(db, ctx, id)
  const p = sql
    .prepare(
      `SELECT presentation, sanitary_registration, digemid_code, is_generic, notes, category_id, laboratory_id
       FROM products WHERE id = ? AND deleted_at IS NULL`
    )
    .get(id) as
    | {
        presentation: string | null
        sanitary_registration: string | null
        digemid_code: string | null
        is_generic: number
        notes: string | null
        category_id: string | null
        laboratory_id: string | null
      }
    | undefined
  if (!row || !p) throw new AppError('NO_ENCONTRADO', 'El producto no existe.')
  const units = (
    sql
      .prepare(
        `SELECT id, name, factor, price_cents, is_base, is_default, active FROM product_units
         WHERE product_id = ? AND deleted_at IS NULL ORDER BY factor`
      )
      .all(id) as { id: string; name: string; factor: number; price_cents: number; is_base: number; is_default: number; active: number }[]
  ).map(
    (u): ProductUnitInfo => ({
      id: u.id,
      name: u.name,
      factor: u.factor,
      priceCents: u.price_cents,
      isBase: u.is_base === 1,
      isDefault: u.is_default === 1,
      active: u.active === 1
    })
  )
  const barcodes = sql
    .prepare(
      `SELECT b.barcode, u.name AS unitName FROM product_barcodes b LEFT JOIN product_units u ON u.id = b.unit_id
       WHERE b.product_id = ? AND b.deleted_at IS NULL ORDER BY b.created_at, b.barcode`
    )
    .all(id) as { barcode: string; unitName: string | null }[]
  const priceHistory = sql
    .prepare(
      `SELECT h.changed_at AS changedAt, u.name AS unitName, h.old_price_cents AS oldPriceCents, h.new_price_cents AS newPriceCents,
              pr.full_name AS changedBy, h.reason
       FROM price_history h JOIN product_units u ON u.id = h.unit_id LEFT JOIN profiles pr ON pr.id = h.changed_by
       WHERE h.product_id = ? AND h.deleted_at IS NULL ORDER BY h.changed_at DESC, h.created_at DESC LIMIT 50`
    )
    .all(id) as PriceHistoryRow[]
  const hasMovements = !!sql.prepare('SELECT 1 FROM inventory_movements WHERE product_id = ? AND branch_id = ? LIMIT 1').get(id, ctx.branchId)
  return {
    ...withCost(db, ctx, row),
    presentation: p.presentation,
    sanitaryRegistration: p.sanitary_registration,
    digemidCode: p.digemid_code,
    isGeneric: p.is_generic === 1,
    notes: p.notes,
    categoryId: p.category_id,
    laboratoryId: p.laboratory_id,
    units,
    barcodes,
    lots: productLots(db, ctx.branchId, id, ctx.today),
    equivalents: equivalents(db, ctx, id),
    priceHistory,
    hasMovements
  }
}

export function expiryAlertDays(db: Db): number[] {
  const raw = getSetting<unknown>(db, 'expiry_alert_days', [30, 60, 90])
  const days = Array.isArray(raw) ? raw.filter((d): d is number => Number.isInteger(d) && d > 0 && d <= 730) : []
  return days.length ? [...new Set(days)].sort((a, b) => a - b) : [30, 60, 90]
}

export function catalogOptions(db: Db): CatalogOptions {
  const sql = db.$client
  return {
    categories: sql
      .prepare('SELECT id, name, margin_bp AS marginBp FROM categories WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE')
      .all() as CatalogOptions['categories'],
    laboratories: sql
      .prepare('SELECT id, name FROM laboratories WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE')
      .all() as CatalogOptions['laboratories'],
    shelfLocations: (
      sql
        .prepare(
          `SELECT DISTINCT shelf_location AS s FROM products WHERE deleted_at IS NULL AND shelf_location IS NOT NULL
           ORDER BY shelf_location COLLATE NOCASE`
        )
        .all() as { s: string }[]
    ).map((r) => r.s)
  }
}

// ---------- Escritura ----------

/** Busca por nombre (sin distinguir mayúsculas) o crea la categoría / laboratorio. */
export function findOrCreateNamed(db: Db, table: 'categories' | 'laboratories', name: string | null, at: string): string | null {
  if (!name) return null
  const clean = name.trim().replace(/\s+/g, ' ')
  const sql = db.$client
  const found = sql.prepare(`SELECT id, deleted_at FROM ${table} WHERE name = ? COLLATE NOCASE`).get(clean) as
    | { id: string; deleted_at: string | null }
    | undefined
  if (found) {
    if (found.deleted_at) sql.prepare(`UPDATE ${table} SET deleted_at = NULL, updated_at = ?, synced_at = NULL WHERE id = ?`).run(at, found.id)
    return found.id
  }
  const id = naturalId(table as 'categories' | 'laboratories', clean)
  sql.prepare(`INSERT INTO ${table} (id, branch_id, created_at, updated_at, name) VALUES (?, NULL, ?, ?, ?)`).run(id, at, at, clean)
  return id
}

function nextInternalCode(db: Db): string {
  const sql = db.$client
  // Solo códigos "P" + dígitos: los manuales como P123-TEST no cuentan para el correlativo.
  const row = sql
    .prepare(
      `SELECT MAX(CAST(substr(internal_code, 2) AS INTEGER)) AS n FROM products
       WHERE internal_code GLOB 'P[0-9]*' AND substr(internal_code, 2) NOT GLOB '*[^0-9]*' AND length(internal_code) <= 16`
    )
    .get() as { n: number | null }
  let n = (row.n ?? 0) + 1
  const taken = sql.prepare('SELECT 1 FROM products WHERE internal_code = ? COLLATE NOCASE')
  let code = `P${String(n).padStart(6, '0')}`
  while (taken.get(code)) code = `P${String(++n).padStart(6, '0')}`
  return code
}

export interface SaveOptions {
  /** Puede cambiar precios (permiso precios.editar). */
  canEditPrices: boolean
  at?: string
  /** Motivo del cambio de precio (historial). */
  priceReason?: string | null
}

/** Crea (sin id) o actualiza un producto con sus unidades y códigos de barras. */
export function saveProduct(db: Db, session: Session, id: string | null, data: ProductData, opts: SaveOptions): string {
  const at = opts.at ?? new Date().toISOString()
  const sql = db.$client
  return sql.transaction(() => {
    const code = data.internalCode ?? (id ? null : nextInternalCode(db))
    let before: unknown = undefined
    let productId = id
    if (id) {
      const current = sql.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(id) as Record<string, unknown> | undefined
      if (!current) throw new AppError('NO_ENCONTRADO', 'El producto no existe.')
      before = current
    }
    if (code) {
      const dup = sql.prepare('SELECT id FROM products WHERE internal_code = ? COLLATE NOCASE AND id IS NOT ?').get(code, id) as
        | { id: string }
        | undefined
      if (dup) throw new AppError('CONFLICTO', `Ya existe un producto con el código ${code}.`, { internalCode: 'Código repetido' })
    }
    const fields = {
      name: data.name,
      dci: data.dci,
      concentration: data.concentration,
      dosage_form: data.dosageForm,
      presentation: data.presentation,
      laboratory_id: findOrCreateNamed(db, 'laboratories', data.laboratoryName, at),
      category_id: findOrCreateNamed(db, 'categories', data.categoryName, at),
      sanitary_registration: data.sanitaryRegistration,
      digemid_code: data.digemidCode,
      sale_condition: data.saleCondition,
      tax_affectation: data.taxAffectation,
      base_unit_name: data.units.find((u) => u.factor === 1)?.name ?? data.baseUnitName,
      min_stock_base: data.minStockBase,
      shelf_location: data.shelfLocation,
      equivalence_key: equivalenceKeyFor(data.dci, data.concentration, data.dosageForm),
      is_generic: data.isGeneric ? 1 : 0,
      active: data.active ? 1 : 0,
      notes: data.notes
    }
    if (productId) {
      const sets = Object.keys(fields).map((k) => `${k} = @${k}`)
      if (code) sets.push('internal_code = @internal_code')
      sql
        .prepare(`UPDATE products SET ${sets.join(', ')}, updated_at = @at, synced_at = NULL WHERE id = @id`)
        .run({ ...fields, internal_code: code, at, id: productId })
    } else {
      productId = newId()
      sql
        .prepare(
          `INSERT INTO products (id, branch_id, created_at, updated_at, internal_code, ${Object.keys(fields).join(', ')})
           VALUES (@id, NULL, @at, @at, @internal_code, ${Object.keys(fields).map((k) => `@${k}`).join(', ')})`
        )
        .run({ ...fields, id: productId, at, internal_code: code })
    }
    const unitIds = saveUnits(db, session, productId, data, opts, at)
    saveBarcodes(db, productId, data, unitIds, at)
    reindexProduct(db, productId)
    writeAudit(db, {
      userId: session.userId,
      action: id ? 'producto.editar' : 'producto.crear',
      entity: 'products',
      entityId: productId,
      before,
      after: { ...fields, internal_code: code ?? (before as { internal_code?: string } | undefined)?.internal_code, units: data.units, barcodes: data.barcodes },
      at
    })
    return productId
  })()
}

function saveUnits(db: Db, session: Session, productId: string, data: ProductData, opts: SaveOptions, at: string): Map<string, string> {
  const sql = db.$client
  const existing = sql
    .prepare('SELECT id, name, factor, price_cents, active FROM product_units WHERE product_id = ? AND deleted_at IS NULL')
    .all(productId) as { id: string; name: string; factor: number; price_cents: number; active: number }[]
  const byId = new Map(existing.map((u) => [u.id, u]))
  // Datos antiguos pueden tener "Blister" y "blíster" a la vez: ante el empate gana la unidad activa.
  const byName = new Map([...existing].sort((a, b) => a.active - b.active).map((u) => [unitKey(u.name), u]))
  // Nombres exactos ocupados (incluidas las borradas: el índice único de SQLite las sigue contando).
  const taken = new Map(
    (sql.prepare('SELECT id, name FROM product_units WHERE product_id = ?').all(productId) as { id: string; name: string }[]).map((u) => [u.name, u.id])
  )
  const kept = new Set<string>()
  const activeKeys = new Set<string>()
  const claimed = new Set<string>()
  const ids = new Map<string, string>()
  const defaultIdx = Math.max(
    0,
    data.units.findIndex((u) => u.isDefault)
  )
  const fallbackDefault = data.units.findIndex((u) => u.factor === 1)
  const effectiveDefault = data.units.some((u) => u.isDefault) ? defaultIdx : fallbackDefault
  const priceHistory = sql.prepare(
    `INSERT INTO price_history (id, branch_id, created_at, updated_at, product_id, unit_id, old_price_cents, new_price_cents, changed_by, reason, changed_at)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  data.units.forEach((u, i) => {
    const match = (u.id ? byId.get(u.id) : undefined) ?? byName.get(unitKey(u.name))
    if (u.id && !byId.has(u.id)) throw new AppError('VALIDACION', 'Unidad desconocida.', { [`units.${i}.name`]: 'Unidad desconocida' })
    if (match && claimed.has(match.id)) {
      throw new AppError('CONFLICTO', `Hay dos unidades que corresponden a "${match.name}". Revise los nombres.`, { [`units.${i}.name`]: 'Unidad repetida' })
    }
    if (match) claimed.add(match.id)
    const sameName = byName.get(unitKey(u.name))
    if (match && unitKey(match.name) !== unitKey(u.name) && sameName && sameName.id !== match.id) {
      throw new AppError('CONFLICTO', `Ya existe otra unidad llamada "${u.name}" (puede estar desactivada).`, { [`units.${i}.name`]: 'Nombre repetido' })
    }
    if (match && match.factor !== u.factor) {
      const used = sql.prepare('SELECT 1 FROM sale_items WHERE unit_id = ? LIMIT 1').get(match.id)
        ?? sql.prepare('SELECT 1 FROM purchase_items WHERE unit_id = ? LIMIT 1').get(match.id)
      if (used || match.factor === 1) {
        throw new AppError('REGLA_NEGOCIO', `No se puede cambiar el factor de "${match.name}": ya tiene ventas o compras. Cree una unidad nueva.`, {
          [`units.${i}.factor`]: 'No se puede cambiar'
        })
      }
    }
    const isDefault = i === effectiveDefault ? 1 : 0
    const priceChanged = !match || match.price_cents !== u.priceCents
    if (priceChanged && !opts.canEditPrices && !(match === undefined && u.priceCents === 0)) {
      throw new AppError('SIN_PERMISO', 'Su usuario no puede cambiar precios de venta.', { [`units.${i}.priceCents`]: 'Sin permiso' })
    }
    let unitId: string
    // Si la forma normalizada ("blíster") ya la usa otra fila del producto, se conserva el nombre anterior.
    const owner = taken.get(u.name)
    const name = owner && owner !== match?.id ? (match ? match.name : null) : u.name
    if (name === null) {
      throw new AppError('CONFLICTO', `Ya existe una unidad llamada "${u.name}" en este producto (puede estar eliminada). Use otro nombre.`, {
        [`units.${i}.name`]: 'Nombre repetido'
      })
    }
    if (match) {
      unitId = match.id
      sql
        .prepare(
          `UPDATE product_units SET name = ?, factor = ?, price_cents = ?, is_base = ?, is_default = ?, active = ?, sort_order = ?,
             updated_at = ?, synced_at = NULL WHERE id = ?`
        )
        .run(name, u.factor, u.priceCents, u.factor === 1 ? 1 : 0, isDefault, u.factor === 1 || u.active ? 1 : 0, i, at, unitId)
    } else {
      unitId = newId()
      sql
        .prepare(
          `INSERT INTO product_units (id, branch_id, created_at, updated_at, product_id, name, factor, price_cents, is_base, is_default, active, sort_order)
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(unitId, at, at, productId, name, u.factor, u.priceCents, u.factor === 1 ? 1 : 0, isDefault, u.factor === 1 || u.active ? 1 : 0, i)
    }
    if (priceChanged) {
      priceHistory.run(newId(), at, at, productId, unitId, match ? match.price_cents : null, u.priceCents, session.userId, opts.priceReason ?? null, at)
    }
    kept.add(unitId)
    taken.set(name, unitId)
    // Con unidades homónimas heredadas (una activa y otra desactivada), los códigos de barras apuntan a la activa.
    const k = unitKey(u.name)
    if (!activeKeys.has(k)) ids.set(k, unitId)
    if (u.active !== false || u.factor === 1) activeKeys.add(k)
  })
  // Unidades que ya no vienen: se desactivan (las ventas antiguas las siguen referenciando).
  for (const u of existing) {
    if (!kept.has(u.id) && u.active === 1) {
      if (u.factor === 1) throw new AppError('REGLA_NEGOCIO', 'No se puede quitar la unidad mínima.')
      sql.prepare('UPDATE product_units SET active = 0, is_default = 0, updated_at = ?, synced_at = NULL WHERE id = ?').run(at, u.id)
    }
  }
  return ids
}

function saveBarcodes(db: Db, productId: string, data: ProductData, unitIds: Map<string, string>, at: string): void {
  const sql = db.$client
  const wanted = new Set(data.barcodes.map((b) => b.barcode))
  data.barcodes.forEach((b, i) => {
    const unitId = b.unitName ? (unitIds.get(unitKey(b.unitName)) ?? null) : null
    const row = sql
      .prepare(
        `SELECT b.id, b.product_id, b.deleted_at, p.name FROM product_barcodes b JOIN products p ON p.id = b.product_id WHERE b.barcode = ?`
      )
      .get(b.barcode) as { id: string; product_id: string; deleted_at: string | null; name: string } | undefined
    if (row && row.product_id !== productId && !row.deleted_at) {
      throw new AppError('CONFLICTO', `El código de barras ${b.barcode} ya pertenece a "${row.name}".`, { [`barcodes.${i}.barcode`]: 'Ya registrado' })
    }
    if (row) {
      sql
        .prepare('UPDATE product_barcodes SET product_id = ?, unit_id = ?, deleted_at = NULL, updated_at = ?, synced_at = NULL WHERE id = ?')
        .run(productId, unitId, at, row.id)
    } else {
      sql
        .prepare('INSERT INTO product_barcodes (id, branch_id, created_at, updated_at, product_id, unit_id, barcode) VALUES (?, NULL, ?, ?, ?, ?, ?)')
        .run(newId(), at, at, productId, unitId, b.barcode)
    }
  })
  const current = sql.prepare('SELECT id, barcode FROM product_barcodes WHERE product_id = ? AND deleted_at IS NULL').all(productId) as {
    id: string
    barcode: string
  }[]
  for (const r of current) {
    if (!wanted.has(r.barcode)) sql.prepare('UPDATE product_barcodes SET deleted_at = ?, updated_at = ?, synced_at = NULL WHERE id = ?').run(at, at, r.id)
  }
}

export function setProductActive(db: Db, session: Session, id: string, active: boolean, at = new Date().toISOString()): void {
  db.$client.transaction(() => {
    const res = db.$client
      .prepare('UPDATE products SET active = ?, updated_at = ?, synced_at = NULL WHERE id = ? AND deleted_at IS NULL')
      .run(active ? 1 : 0, at, id)
    if (res.changes !== 1) throw new AppError('NO_ENCONTRADO', 'El producto no existe.')
    writeAudit(db, { userId: session.userId, action: active ? 'producto.activar' : 'producto.desactivar', entity: 'products', entityId: id, at })
  })()
}

export function createNamed(db: Db, session: Session, table: 'categories' | 'laboratories', name: string): CatalogOptions {
  const at = new Date().toISOString()
  db.$client.transaction(() => {
    const id = findOrCreateNamed(db, table, name, at)
    writeAudit(db, { userId: session.userId, action: table === 'categories' ? 'categoria.crear' : 'laboratorio.crear', entity: table, entityId: id, after: { name }, at })
  })()
  return catalogOptions(db)
}
