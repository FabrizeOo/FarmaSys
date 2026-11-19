import { createHash } from 'node:crypto'
import type { Statement } from 'better-sqlite3'
import { hashSync } from '@node-rs/argon2'
import type { Db } from '../client'
import { equivalenceKeyFor, lotIdFor, newId, normalizeLotCode } from '../../../shared/ids'
import { DEFAULT_ROLE_PERMISSIONS, ROLE_KEYS, ROLE_LABELS } from '../../../shared/permissions'
import { isValidRuc, rucCheckDigit } from '../../../shared/validators'
import { computeSale, splitIgv } from '../../../shared/tax'
import { DEMO_CATEGORIES, DEMO_PRODUCTS, type DemoProduct } from './demo-catalog'
import { demoRng } from './rng'

export interface SeedSummary {
  products: number
  suppliers: number
  users: number
  customers: number
  purchases: number
  sales: number
  saleItems: number
  lots: number
  movements: number
  cashSessions: number
  elapsedMs: number
}

type Row = Record<string, string | number | null>
interface DemoLot { id: string; expiry: string; qty: number }
interface DemoUnit { id: string; name: string; factor: number; price: number }
interface Product extends DemoProduct {
  id: string
  index: number
  units: DemoUnit[]
  lots: DemoLot[]
  stock: number
  value: number
}

const DAY = 86400000
const METHODS = ['efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'] as const
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const dateAt = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
const limaTime = (date: string, hour: number, minute = 0, second = 0) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}-05:00`).toISOString()

function demoRuc(first10: string): string {
  const ruc = first10 + rucCheckDigit(first10)
  if (!isValidRuc(ruc)) throw new Error('RUC demo inválido')
  return ruc
}

function ean13(index: number): string {
  const prefix = `299${String(index + 1).padStart(9, '0')}`
  const sum = [...prefix].reduce((n, digit, i) => n + Number(digit) * (i % 2 ? 3 : 1), 0)
  return prefix + ((10 - sum % 10) % 10)
}

/** Datos de negocio reproducibles; las identidades nuevas usan newId(), como el resto de la app. */
export function seedDemoData(db: Db, opts: { today: string; randomSeed?: number }): SeedSummary {
  const started = performance.now()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.today) || !Number.isFinite(Date.parse(`${opts.today}T00:00:00Z`)) || dateAt(opts.today, 0) !== opts.today) {
    throw new Error('today debe ser una fecha válida YYYY-MM-DD de Lima')
  }
  if (!Number.isSafeInteger(opts.randomSeed ?? 2026)) throw new Error('randomSeed debe ser entero')
  return db.$client.transaction(() => {
    const sql = db.$client
    const flag = sql.prepare("SELECT value FROM local_meta WHERE key = 'demo_data'").get() as { value: string } | undefined
    if (flag?.value === '1') throw new Error('Ya existen datos de prueba')
    const rand = demoRng(opts.randomSeed ?? 2026)
    const firstDate = dateAt(opts.today, -90)
    const initialAt = limaTime(firstDate, 7)
    const finalAt = limaTime(opts.today, 22, 59)
    let branchId: string | null = null
    const statements = new Map<string, Statement>()
    const counts: Record<string, number> = {}
    const rawInsert = (table: string, row: Row) => {
      const columns = Object.keys(row)
      const key = `${table}:${columns.join(',')}`
      let statement = statements.get(key)
      if (!statement) {
        statement = sql.prepare(`INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
        statements.set(key, statement)
      }
      statement.run(...Object.values(row))
      counts[table] = (counts[table] ?? 0) + 1
    }
    const insert = (table: string, row: Row, at = initialAt): string => {
      const id = row.id as string | undefined ?? newId()
      rawInsert(table, { id, branch_id: branchId, created_at: at, updated_at: at, synced_at: null, ...row })
      return id
    }
    const existingBranch = sql.prepare('SELECT id FROM branches ORDER BY created_at, id LIMIT 1').get() as { id: string } | undefined
    branchId = existingBranch?.id ?? insert('branches', { code: 'PRINCIPAL', name: 'Sucursal Principal', is_main: 1 })
    const existingTerminal = sql.prepare('SELECT id FROM terminals WHERE branch_id = ? ORDER BY created_at, id LIMIT 1').get(branchId) as { id: string } | undefined
    const terminalId = existingTerminal?.id ?? insert('terminals', { name: 'Caja 1', enrolled_at: initialAt })
    const series = new Map<string, { id: string; series: string; next: number }>()
    for (const [type, code] of Object.entries({ boleta: 'B001', factura: 'F001', nota_credito_boleta: 'BC01', nota_credito_factura: 'FC01', nota_venta: 'NV01' })) {
      const existing = sql.prepare('SELECT id, series FROM document_series WHERE terminal_id = ? AND doc_type = ? ORDER BY created_at, id LIMIT 1').get(terminalId, type) as { id: string; series: string } | undefined
      const id = existing?.id ?? insert('document_series', { terminal_id: terminalId, doc_type: type, series: code })
      const selectedSeries = existing?.series ?? code
      const last = sql.prepare('SELECT COALESCE(MAX(number), 0) n FROM sales WHERE doc_type = ? AND series = ?').get(type, selectedSeries) as { n: number }
      series.set(type, { id, series: selectedSeries, next: last.n + 1 })
    }
    const users = new Map<string, string>()
    const discounts = { admin: 10000, quimico: 2000, cajero: 500, almacenero: 0 }
    const usernames = { admin: 'demo.admin', quimico: 'demo.qf', cajero: 'demo.cajero', almacenero: 'demo.almacen' }
    const validity = new Date(`${opts.today}T12:00:00Z`)
    validity.setUTCFullYear(validity.getUTCFullYear() + 10)
    for (const role of ROLE_KEYS) {
      // Los roles existentes los administra el dueño: no se tocan sus permisos ni límites.
      const old = sql.prepare('SELECT id FROM roles WHERE key = ?').get(role) as { id: string } | undefined
      const roleId = old?.id ?? insert('roles', { key: role, name: ROLE_LABELS[role], is_system: 1, max_discount_bp: discounts[role] })
      if (!old) for (const permission of DEFAULT_ROLE_PERMISSIONS[role]) insert('role_permissions', { role_id: roleId, permission })
      // Sal determinista SOLO para cuentas públicas de demostración.
      const hash = (secret: string) => hashSync(secret, { memoryCost: 4096, timeCost: 2, parallelism: 1, salt: Buffer.from(sha(`demo:${opts.randomSeed ?? 2026}:${role}:${secret}`).slice(0, 32), 'hex') })
      const userId = insert('profiles', { username: usernames[role], full_name: `${ROLE_LABELS[role]} Demo`, role_id: roleId, pin_hash: role === 'admin' || role === 'quimico' ? hash('1234') : null, cqfp: role === 'quimico' ? 'DEMO-12345' : null })
      rawInsert('local_credentials', { profile_id: userId, password_hash: hash('demo1234'), permissions_snapshot: JSON.stringify((sql.prepare('SELECT permission FROM role_permissions WHERE role_id = ? ORDER BY permission').all(roleId) as { permission: string }[]).map(r => r.permission)), role_key: role, valid_until: validity.toISOString(), updated_at: initialAt })
      users.set(role, userId)
    }
    const admin = users.get('admin')!
    const qf = users.get('quimico')!
    const warehouse = users.get('almacenero')!
    const issuerDefaults: Record<string, unknown> = { ruc: demoRuc('2099999900'), razon_social: 'Farmacia Demostración SAC', nombre_comercial: 'FarmaSys Demo', igv_rate_bp: 1800, expiry_alert_days: [30, 60, 90], min_expiry_months_purchase: 6 }
    for (const [key, value] of Object.entries(issuerDefaults)) {
      if (!sql.prepare('SELECT id FROM settings WHERE key = ? LIMIT 1').get(key)) insert('settings', { branch_id: null, key, value: JSON.stringify(value) })
    }
    const issuerSetting = sql.prepare("SELECT value FROM settings WHERE key = 'ruc' ORDER BY branch_id IS NOT NULL LIMIT 1").get() as { value: string }
    const issuer: unknown = JSON.parse(issuerSetting.value)
    if (typeof issuer !== 'string' || !isValidRuc(issuer)) throw new Error('El RUC configurado no es válido')
    const categories = new Map<string, string>(DEMO_CATEGORIES.map(c => [c.name, insert('categories', { name: c.name, margin_bp: c.margin })]))
    const labs = new Map([...new Set(DEMO_PRODUCTS.map(p => p.laboratory))].map(name => [name, insert('laboratories', { name })]))
    const products: Product[] = DEMO_PRODUCTS.map((p, index) => {
      const solid = p.form === 'Tableta' || p.form === 'Cápsula'
      const id = insert('products', {
        internal_code: `DEMO-${String(index + 1).padStart(3, '0')}`, name: p.name, dci: p.dci, concentration: p.concentration,
        dosage_form: p.form, presentation: solid ? 'Caja x 100 unidades' : p.form === 'Jarabe' ? 'Frasco x 120 ml' : 'Envase individual',
        laboratory_id: labs.get(p.laboratory)!, category_id: categories.get(p.category)!, sanitary_registration: `FICTICIO-RS-${index + 1}`,
        digemid_code: `FICTICIO-DIG-${index + 1}`, sale_condition: p.condition, tax_affectation: p.tax ?? 'gravado', base_unit_name: p.baseUnit,
        min_stock_base: p.condition === 'controlado' ? 60 : solid ? 100 : 15, shelf_location: `DEMO-${1 + index % 6}`,
        equivalence_key: equivalenceKeyFor(p.dci, p.concentration, p.form), is_generic: Number(p.generic),
        notes: `DATO DE PRUEBA. Registro sanitario y DIGEMID ficticios.${p.tax ? ` Afectación ${p.tax} exclusivamente ilustrativa; no representa una clasificación tributaria real.` : ''}`
      })
      const units = (solid ? [1, 10, 100] : [1]).map((factor, i) => {
        const name = factor === 1 ? p.baseUnit : factor === 10 ? 'blíster' : 'caja'
        const price = p.price * factor
        const unitId = insert('product_units', { product_id: id, name, factor, price_cents: price, is_base: Number(factor === 1), is_default: Number(factor === 1), sort_order: i })
        insert('price_history', { product_id: id, unit_id: unitId, old_price_cents: null, new_price_cents: price, changed_by: admin, reason: 'DATO DE PRUEBA', changed_at: initialAt })
        return { id: unitId, name, factor, price }
      })
      insert('product_barcodes', { product_id: id, unit_id: units[0]!.id, barcode: ean13(index) })
      return { ...p, id, index, units, lots: [], stock: 0, value: 0 }
    })
    const suppliers = [0, 1, 2].map(i => ({ id: insert('suppliers', { ruc: demoRuc(`209999991${i}`), business_name: `Droguería Demo ${i + 1} SAC`, contact_name: `Contacto Demo ${i + 1}`, payment_terms_days: i * 15, notes: 'DATO DE PRUEBA' }), terms: i * 15 }))
    const customers = Array.from({ length: 15 }, (_, i) => {
      const docType = i < 3 ? 'RUC' : 'DNI'
      const doc = i < 3 ? demoRuc(`209999992${i}`) : String(90000000 + i)
      const name = i < 3 ? `Empresa Demo ${i + 1} SAC` : `Cliente Demo ${i + 1}`
      const address = `Calle de Prueba ${100 + i}, Lima`
      return { id: insert('customers', { doc_type: docType, doc_number: doc, name, address, notes: 'DATO DE PRUEBA' }), docType, doc, name, address }
    })
    const audit = (action: string, entity: string, id: string, at: string) => insert('audit_log', { user_id: admin, action, entity, entity_id: id, after: JSON.stringify({ demo: true }), terminal_id: terminalId, machine_name: 'DEMO-PC', occurred_at: at }, at)
    const movement = (p: Product, lot: DemoLot, qty: number, type: string, refType: string, refId: string, user: string, at: string, cost: number, approval: string | null = null) => {
      const id = insert('inventory_movements', { product_id: p.id, lot_id: lot.id, type, qty_base: qty, ref_type: refType, ref_id: refId, user_id: user, terminal_id: terminalId, occurred_at: at, approval_id: approval, reason: 'DATO DE PRUEBA' }, at)
      insert('movement_costs', { movement_id: id, unit_cost_micro_provisional: cost }, at)
      lot.qty += qty
      p.stock += qty
      p.value += cost * qty
      if (lot.qty < 0) throw new Error('Saldo de lote demo negativo')
      return id
    }
    const purchaseBatch = (batch: number, day: number) => {
      const date = dateAt(opts.today, day)
      const at = limaTime(date, 7)
      for (const supplier of suppliers) {
        const lines = products.filter(p => p.index % 3 === suppliers.indexOf(supplier)).map(p => {
          const low = p.condition === 'controlado'
          const qty = low ? (batch === 1 ? 10 : 5) : batch === 0 ? (p.index < 2 ? 3000 : 300) : batch === 1 ? 1500 : 300
          const bonus = low ? 0 : qty / 10
          const unitCost = Math.max(1, Math.floor(p.price * (55 + batch * 5) / 100))
          const total = qty * unitCost
          // Costo de inventario sin IGV en productos gravados (igual que el registro de compras).
          const cost = (p.tax ?? 'gravado') === 'gravado' ? Math.round(total * 100_000_000 / ((qty + bonus) * 11_800)) : Math.round(total * 10000 / (qty + bonus))
          const expiry = dateAt(opts.today, batch === 0 ? (p.index === 0 ? -10 : 15) : batch === 1 ? (p.index % 2 ? 45 : 75) : 365 + p.index * 21)
          const code = `DEMO-${p.index + 1}-${batch + 1}`
          const lot: DemoLot = { id: lotIdFor(p.id, code, expiry), expiry, qty: 0 }
          insert('lots', { id: lot.id, product_id: p.id, lot_code: code, lot_code_norm: normalizeLotCode(code), expiry_date: expiry }, at)
          p.lots.push(lot)
          p.lots.sort((a, b) => a.expiry.localeCompare(b.expiry))
          return { p, lot, qty, bonus, unitCost, total, cost, code }
        })
        const total = lines.reduce((s, l) => s + l.total, 0)
        // Solo las líneas gravadas llevan IGV; exoneradas e inafectas entran completas a la base.
        const base = lines.reduce((s, l) => s + ((l.p.tax ?? 'gravado') === 'gravado' ? splitIgv(l.total, 1800).baseCents : l.total), 0)
        const due = dateAt(date, supplier.terms)
        const purchaseId = insert('purchases', { supplier_id: supplier.id, doc_type: 'factura', doc_series: 'FDEM', doc_number: String(batch + 1), issue_date: date, received_at: at, payment_condition: supplier.terms ? 'credito' : 'contado', due_date: supplier.terms ? due : null, subtotal_cents: base, igv_cents: total - base, total_cents: total, status: 'confirmada', user_id: warehouse, confirmed_at: at, notes: 'DATO DE PRUEBA' }, at)
        lines.forEach((l, i) => {
          const itemId = insert('purchase_items', { purchase_id: purchaseId, line_no: i + 1, product_id: l.p.id, unit_id: l.p.units[0]!.id, unit_factor: 1, qty_units: l.qty, bonus_units: l.bonus, qty_base: l.qty + l.bonus, lot_id: l.lot.id, lot_code: l.code, expiry_date: l.lot.expiry }, at)
          insert('purchase_item_costs', { purchase_item_id: itemId, unit_cost_cents: l.unitCost, line_total_cents: l.total, base_unit_cost_micro: l.cost }, at)
          movement(l.p, l.lot, l.qty + l.bonus, 'compra', 'purchase', purchaseId, warehouse, at, l.cost)
        })
        if (supplier.terms) {
          const payableId = insert('payables', { purchase_id: purchaseId, supplier_id: supplier.id, total_cents: total, due_date: due }, at)
          const paidAt = limaTime(dateAt(date, Math.min(5, -day)), 16)
          insert('payable_payments', { payable_id: payableId, amount_cents: batch === 0 ? total : Math.floor(total / 2), method: 'transferencia', reference: `DEMO-ABONO-${batch}`, paid_at: paidAt, user_id: admin }, paidAt)
        }
        audit('compra.confirmar', 'purchases', purchaseId, at)
      }
    }
    // Aprobaciones con PIN sin internet: las antiguas ya revisadas por el administrador; las de la
    // última semana quedan en la cola de revisión del supervisor (PLAN §5.1).
    const reviewCutoff = dateAt(opts.today, -7)
    const approve = (action: string, payload: string, seller: string, at: string) => {
      const reviewed = at.slice(0, 10) < reviewCutoff
      return insert('approvals', { action, payload_hash: sha(payload), approver_id: qf, requested_by: seller, terminal_id: terminalId, method: 'pin_offline', status: reviewed ? 'revisada' : 'offline_sin_verificar', approved_at: at, reviewed_by: reviewed ? admin : null, reviewed_at: reviewed ? new Date(Date.parse(at) + DAY).toISOString() : null, review_notes: reviewed ? 'Revisión de demostración' : null }, at)
    }
    purchaseBatch(0, -90)
    purchaseBatch(1, -75)
    for (let day = -59; day <= 0; day++) {
      if (day === -5) purchaseBatch(2, day)
      const date = dateAt(opts.today, day)
      const sessions = new Map<string, { id: string; expected: number[] }>()
      for (const seller of [users.get('cajero')!, qf]) {
        const opened = limaTime(date, 8)
        const closed = day === 0 ? null : limaTime(date, 23)
        sessions.set(seller, { id: insert('cash_sessions', { terminal_id: terminalId, user_id: seller, status: closed ? 'cerrada' : 'abierta', opening_cents: 20000, opened_at: opened, closed_at: closed, closed_by: closed ? seller : null }, opened), expected: [20000, 0, 0, 0, 0] })
      }
      const saleCount = rand(15, 45)
      for (let n = 0; n < saleCount; n++) {
        const seller = n % 5 === 0 ? qf : users.get('cajero')!
        const session = sessions.get(seller)!
        // Intervalos disjuntos: incluso anulaciones +1 s conservan el orden del kardex.
        const minute = Math.floor(n * 840 / saleCount) + rand(0, 4)
        const at = limaTime(date, 8 + Math.floor(minute / 60), minute % 60, rand(0, 40))
        const chosen: { p: Product; unit: DemoUnit; qty: number; discount: number }[] = []
        const lineCount = rand(1, 4)
        for (let line = 0; line < lineCount; line++) {
          const available = products.filter(p => !chosen.some(c => c.p === p) && p.lots.some(l => l.expiry >= date && l.qty > 0))
          const p = available[rand(0, available.length - 1)]!
          const balance = p.lots.filter(l => l.expiry >= date).reduce((s, l) => s + l.qty, 0)
          const roll = rand(1, 100)
          const factor = p.condition === 'controlado' ? 1 : roll > 99 ? 100 : roll > 75 ? 10 : 1
          const unit = p.units.find(u => u.factor === factor && u.factor <= balance) ?? p.units[0]!
          const qty = rand(1, Math.min(3, Math.floor(balance / unit.factor)))
          const discount = rand(0, 9) === 0 ? Math.floor(unit.price * qty * 2 / 100) : 0
          chosen.push({ p, unit, qty, discount })
        }
        const inputs = chosen.map(c => ({ unitPriceCents: c.unit.price, quantity: c.qty, lineDiscountCents: c.discount, affectation: c.p.tax ?? 'gravado' as const }))
        const net = inputs.reduce((s, l) => s + l.unitPriceCents * l.quantity - l.lineDiscountCents, 0)
        const globalDiscount = rand(0, 9) === 0 ? Math.floor(net * 2 / 100) : 0
        const totals = computeSale(inputs, globalDiscount, 1800)
        const docRoll = rand(1, 100)
        const docType = docRoll <= 85 ? 'boleta' : docRoll <= 93 ? 'factura' : 'nota_venta'
        const doc = series.get(docType)!
        const number = doc.next++
        const customer = customers[docType === 'factura' ? rand(0, 2) : rand(3, 14)]!
        const saleId = newId()
        const method = rand(0, METHODS.length - 1)
        const mixed = n % 11 === 0
        const amounts = mixed ? [{ method: 0, amount: Math.floor(totals.totalCents / 2) }, { method: 1 + rand(0, 3), amount: totals.totalCents - Math.floor(totals.totalCents / 2) }] : [{ method, amount: totals.totalCents }]
        const payments = amounts.map(p => ({ ...p, received: p.method === 0 ? Math.ceil(p.amount / 1000) * 1000 : p.amount }))
        const change = payments.reduce((s, p) => s + p.received - p.amount, 0)
        const hasControl = chosen.some(c => c.p.condition === 'controlado')
        const approval = hasControl ? approve('venta.controlado', JSON.stringify({ demo: true, saleId, date, items: chosen.map(c => ({ productId: c.p.id, qtyBase: c.qty * c.unit.factor })) }), seller, at) : null
        insert('sales', { id: saleId, terminal_id: terminalId, cash_session_id: session.id, doc_type: docType, series: doc.series, number, issued_at: at, issue_date: date, customer_id: customer.id, customer_doc_type: customer.docType, customer_doc_number: customer.doc, customer_name: customer.name, customer_address: customer.address, gross_cents: totals.grossCents, discount_cents: totals.discountCents, op_gravadas_cents: totals.opGravadasCents, op_exoneradas_cents: totals.opExoneradasCents, op_inafectas_cents: totals.opInafectasCents, igv_cents: totals.igvCents, total_cents: totals.totalCents, igv_rate_bp: 1800, paid_cents: totals.totalCents + change, change_cents: change, user_id: seller, approval_id: approval }, at)
        const rx = chosen.some(c => c.p.condition !== 'libre') ? insert('prescriptions', { sale_id: saleId, doctor_name: 'Médico Demo', doctor_cmp: '999999', patient_name: customer.name, patient_doc_number: customer.doc, prescription_date: date, special_prescription_number: hasControl ? `DEMO-ESP-${date}-${n + 1}` : null, notes: 'DATO DE PRUEBA' }, at) : null
        const allocations: { p: Product; lot: DemoLot; qty: number; cost: number }[] = []
        chosen.forEach((c, i) => {
          const result = totals.lines[i]!
          const qtyBase = c.qty * c.unit.factor
          const itemId = insert('sale_items', { sale_id: saleId, line_no: i + 1, product_id: c.p.id, unit_id: c.unit.id, product_name: c.p.name, unit_name: c.unit.name, unit_factor: c.unit.factor, qty_units: c.qty, qty_base: qtyBase, unit_price_cents: c.unit.price, line_discount_cents: result.lineDiscountCents, global_discount_cents: result.globalDiscountCents, base_cents: result.baseCents, igv_cents: result.igvCents, total_cents: result.totalCents, tax_affectation: result.affectation, sunat_affectation_code: result.sunatAffectationCode, igv_rate_bp: result.igvRateBp, sale_condition: c.p.condition }, at)
          const cost = Math.round(c.p.value / c.p.stock)
          insert('sale_item_costs', { sale_item_id: itemId, cost_micro_provisional: cost * qtyBase }, at)
          let remaining = qtyBase
          for (const lot of c.p.lots) {
            if (lot.expiry < date || lot.qty <= 0 || remaining === 0) continue
            const qty = Math.min(remaining, lot.qty)
            const movementId = movement(c.p, lot, -qty, 'venta', 'sale', saleId, seller, at, cost, approval)
            insert('sale_item_lots', { sale_item_id: itemId, lot_id: lot.id, qty_base: qty, movement_id: movementId }, at)
            allocations.push({ p: c.p, lot, qty, cost })
            if (c.p.condition === 'controlado') insert('controlled_records', { sale_id: saleId, sale_item_id: itemId, prescription_id: rx!, product_id: c.p.id, lot_id: lot.id, qty_base: qty, approved_by: qf, approval_id: approval!, recorded_at: at }, at)
            remaining -= qty
          }
          if (remaining) throw new Error('Stock demo insuficiente')
        })
        for (const p of payments) {
          rawInsert('sale_payments', { id: newId(), branch_id: branchId, created_at: at, updated_at: at, synced_at: null, sale_id: saleId, method: METHODS[p.method]!, amount_cents: p.amount, received_cents: p.method === 0 ? p.received : null, reference: p.method === 0 ? null : `DEMO-${date}-${n}` })
          session.expected[p.method]! += p.received - (p.method === 0 ? change : 0)
        }
        if (docType !== 'nota_venta') insert('einvoice_documents', { sale_id: saleId, doc_key: `${issuer}-${docType === 'boleta' ? '03' : '01'}-${doc.series}-${number}`, content_hash: sha(JSON.stringify({ issuer, docType, series: doc.series, number, customer, totals })), status: day === 0 ? 'pendiente' : 'aceptado', provider: 'mock', environment: 'beta', attempts: day === 0 ? 0 : 1, sent_at: day === 0 ? null : at, accepted_at: day === 0 ? null : at }, at)
        if (n === 0 && [-50, -25, -2].includes(day)) {
          const voidAt = new Date(Date.parse(at) + 1000).toISOString()
          const voidApproval = approve('venta.anular', JSON.stringify({ saleId, reason: 'Anulación de demostración' }), seller, voidAt)
          insert('sale_voids', { sale_id: saleId, reason: 'DATO DE PRUEBA: error de selección; reembolso pendiente', user_id: seller, approval_id: voidApproval, terminal_id: terminalId, cash_session_id: session.id, refund_cents: 0, voided_at: voidAt }, voidAt)
          for (const a of allocations) movement(a.p, a.lot, a.qty, 'anulacion_venta', 'sale', saleId, seller, voidAt, a.cost, voidApproval)
          audit('venta.anular', 'sales', saleId, voidAt)
        }
      }
      if (day !== 0) for (const session of sessions.values()) METHODS.forEach((method, i) => {
        const difference = i === 0 && day % 13 === 0 ? rand(-100, 100) : 0
        insert('cash_counts', { session_id: session.id, method, expected_cents: session.expected[i]!, counted_cents: session.expected[i]! + difference, difference_cents: difference, notes: 'Arqueo de demostración' }, limaTime(date, 23))
      })
    }
    for (const doc of series.values()) sql.prepare('UPDATE document_series SET next_number = ?, updated_at = ?, synced_at = NULL WHERE id = ?').run(doc.next, finalAt, doc.id)
    sql.prepare(`INSERT INTO stock_balances (branch_id, lot_id, product_id, qty_base, updated_at)
      SELECT branch_id, lot_id, product_id, SUM(qty_base), ? FROM inventory_movements GROUP BY branch_id, lot_id, product_id
      ON CONFLICT(branch_id, lot_id) DO UPDATE SET qty_base = excluded.qty_base, product_id = excluded.product_id, updated_at = excluded.updated_at`).run(finalAt)
    audit('demo.sembrar', 'branches', branchId, finalAt)
    // El borrado elimina SOLO estas cuentas (nunca por prefijo de nombre de usuario).
    sql.prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('demo_profile_ids', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(JSON.stringify([...users.values()]), finalAt)
    sql.prepare("INSERT INTO local_meta (key, value, updated_at) VALUES ('demo_data', '1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(finalAt)
    return { products: counts.products ?? 0, suppliers: counts.suppliers ?? 0, users: counts.profiles ?? 0, customers: counts.customers ?? 0, purchases: counts.purchases ?? 0, sales: counts.sales ?? 0, saleItems: counts.sale_items ?? 0, lots: counts.lots ?? 0, movements: counts.inventory_movements ?? 0, cashSessions: counts.cash_sessions ?? 0, elapsedMs: Math.round(performance.now() - started) }
  })()
}
