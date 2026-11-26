import { app, dialog, type BrowserWindow } from 'electron'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rucCheckDigit } from '@shared/validators'
import { log } from './logger'

const SMOKE_USER = 'smoke.admin'
const SMOKE_PASSWORD = 'Smoke12345'
const SMOKE_PIN = '2468'
/** Variante con datos de prueba: cargar demo → ingresar → cola de revisión → borrar demo → vuelve el asistente. */
const DEMO = process.env['FARMASYS_SMOKE_DEMO'] === '1'

/**
 * Prueba de humo de punta a punta a través del preload real:
 * asistente (primer arranque) → ingreso → menú → modo configuración con PIN → cierre de sesión.
 * En el segundo arranque la base ya existe: debe ir directo al ingreso.
 */
export function runSmokeTest(win: BrowserWindow): void {
  const fail = (reason: string) => {
    log.error(`SMOKE FAIL: ${reason}`)
    app.exit(1)
  }
  const timer = setTimeout(() => fail('tiempo agotado'), 120_000)
  const shotsDir = process.env['FARMASYS_SMOKE_SHOTS']
  const shot = async (name: string) => {
    if (!shotsDir) return
    await new Promise((r) => setTimeout(r, 600))
    writeFileSync(join(shotsDir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
  }
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>
  const waitFor = (selector: string) =>
    js<boolean>(`new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (document.querySelector(${JSON.stringify(selector)})) resolve(true);
        else if (Date.now() - started > 15000) resolve(false);
        else setTimeout(tick, 100);
      };
      tick();
    })`)
  const invoke = (channel: string, input?: unknown) =>
    js<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }>(
      `window.api.invoke(${JSON.stringify(channel)}, ${input === undefined ? 'undefined' : JSON.stringify(input)})`
    )

  const demoFlow = async () => {
    if (!(await waitFor('[data-screen="setup"]'))) return fail('demo: se esperaba el asistente')
    const seeded = await invoke('setup.loadDemo')
    if (!seeded.ok) return fail(`setup.loadDemo: ${JSON.stringify(seeded.error)}`)
    await js('location.reload()')
    if (!(await waitFor('[data-screen="login"]'))) return fail('demo: no apareció el ingreso')
    await shot('demo-01-ingreso')
    const login = await invoke('auth.login', { username: 'demo.admin', password: 'demo1234' })
    if (!login.ok) return fail(`demo login: ${JSON.stringify(login.error)}`)
    if (!(await waitFor('nav[aria-label="Menú principal"]'))) return fail('demo: el menú no se mostró')
    const pending = await invoke('approvals.pending')
    if (!pending.ok || !Array.isArray(pending.data) || pending.data.length === 0) return fail('demo: la cola de revisión está vacía')
    await shot('demo-02-inicio')
    // Fase 4: catálogo, kardex, alertas y un ajuste con PIN de supervisor.
    const found = (await invoke('products.search', { q: 'parac' })) as { ok: boolean; data?: { id: string; sellableBase: number }[] }
    if (!found.ok || !found.data?.length) return fail(`demo: la búsqueda "parac" no encontró nada ${JSON.stringify(found)}`)
    const product = found.data.find((p) => p.sellableBase > 0) ?? found.data[0]!
    const alerts = (await invoke('inventory.alerts')) as { ok: boolean; data?: { expired: unknown[]; expiring: unknown[] } }
    if (!alerts.ok || !alerts.data?.expired.length || !alerts.data.expiring.length) return fail('demo: faltan alertas de vencidos/por vencer')
    const kx = (await invoke('inventory.kardex', { productId: product.id })) as { ok: boolean; data?: { rows: { balance: number }[]; withCosts: boolean } }
    if (!kx.ok || !kx.data?.rows.length || !kx.data.withCosts) return fail(`demo: kardex inválido ${JSON.stringify(kx)}`)
    const detail = (await invoke('products.get', { id: product.id })) as { ok: boolean; data?: { lots: { lotId: string; qtyBase: number; expired: boolean }[] } }
    const lot = detail.data?.lots.find((l) => l.qtyBase > 0 && !l.expired)
    if (!lot) return fail('demo: el producto no tiene lotes vigentes')
    const adj = { type: 'merma', productId: product.id, lotId: lot.lotId, newLot: null, qtyBase: 1, reason: 'Prueba de humo: blíster dañado' }
    const approvers = (await invoke('approvals.approvers', { action: 'inventario.ajustar' })) as { ok: boolean; data?: { id: string }[] }
    const approval = (await invoke('approvals.request', { action: 'inventario.ajustar', payload: adj, approverId: approvers.data?.[0]?.id, pin: '1234' })) as {
      ok: boolean
      data?: { approvalId: string }
      error?: unknown
    }
    if (!approval.ok) return fail(`demo: aprobación de ajuste ${JSON.stringify(approval.error)}`)
    const adjusted = (await invoke('inventory.adjust', { ...adj, approvalId: approval.data!.approvalId })) as { ok: boolean; data?: { lotBalance: number }; error?: unknown }
    if (!adjusted.ok || adjusted.data?.lotBalance !== lot.qtyBase - 1) return fail(`demo: ajuste ${JSON.stringify(adjusted)}`)
    const replay = await invoke('inventory.adjust', { ...adj, approvalId: approval.data!.approvalId })
    if (replay.ok) return fail('demo: la aprobación se pudo usar dos veces')
    await js(`location.hash = '#/productos'`)
    if (!(await waitFor('[aria-label="Productos"] [role="cell"]'))) return fail('demo: la tabla de productos no se mostró')
    await shot('demo-04-productos')
    await js(`location.hash = '#/inventario'`)
    if (!(await waitFor('[aria-label="Secciones de inventario"]'))) return fail('demo: inventario no se mostró')
    await shot('demo-05-alertas')
    await js(`location.hash = '#/inventario?tab=kardex&producto=${product.id}'`)
    if (!(await waitFor('[aria-label="Kardex"] [role="cell"]'))) return fail('demo: el kardex no se mostró')
    await shot('demo-06-kardex')
    // Fase 5: compra a crédito con lote nuevo y bonificación; luego la pantalla de compras.
    const sups = (await invoke('suppliers.list')) as { ok: boolean; data?: { id: string; paymentTermsDays: number }[] }
    const sup = sups.data?.find((s) => s.paymentTermsDays > 0)
    if (!sup) return fail('demo: no hay proveedor con crédito')
    const info = (await invoke('purchases.productInfo', { productId: product.id })) as { ok: boolean; data?: { units: { id: string; factor: number }[] } }
    const unit = info.data?.units.find((u) => u.factor === 1)
    if (!unit) return fail(`demo: unidades de compra ${JSON.stringify(info)}`)
    const expiry = `${new Date().getFullYear() + 2}-06-30`
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())
    const purchase = {
      supplierId: sup.id, docType: 'factura', docSeries: 'F001', docNumber: '999', issueDate: today, paymentCondition: 'credito', dueDate: today, notes: null,
      items: [{ productId: product.id, unitId: unit.id, qtyUnits: 10, bonusUnits: 2, lotCode: 'SMOKE-1', expiryDate: expiry, unitCostCents: 50, discountCents: 0, newSalePriceCents: null }],
      acceptShortExpiry: false
    }
    const bought = (await invoke('purchases.register', purchase)) as { ok: boolean; data?: { id: string; totalCents: number; lines: { qtyBase: number }[] }; error?: unknown }
    if (!bought.ok || bought.data?.totalCents !== 500 || bought.data.lines[0]?.qtyBase !== 12) return fail(`demo: compra ${JSON.stringify(bought)}`)
    const dupPurchase = await invoke('purchases.register', purchase)
    if (dupPurchase.ok) return fail('demo: se registró dos veces el mismo comprobante')
    const payables = (await invoke('payables.list', { includePaid: false })) as { ok: boolean; data?: { purchaseId: string }[] }
    if (!payables.data?.some((p) => p.purchaseId === bought.data!.id)) return fail('demo: la compra a crédito no generó cuenta por pagar')
    await js(`location.hash = '#/compras'`)
    if (!(await waitFor('[aria-label="Compras"] [role="cell"]'))) return fail('demo: la lista de compras no se mostró')
    await shot('demo-07-compras')
    await js(`location.hash = '#/compras?tab=nueva'`)
    if (!(await waitFor('#pu-supplier'))) return fail('demo: el formulario de compra no se mostró')
    await shot('demo-08-nueva-compra')
    // Fase 6: caja, venta con boleta, reintento idempotente, anulación con PIN y nota de crédito.
    const cashNow = (await invoke('cash.current')) as { ok: boolean; data?: unknown }
    if (!cashNow.data) {
      const opened = await invoke('cash.open', { openingCents: 10000 })
      if (!opened.ok) return fail(`demo: abrir caja ${JSON.stringify(opened)}`)
    }
    const saleLines = [{ productId: product.id, unitId: unit.id, qtyUnits: 2, lineDiscountCents: 0 }]
    const pv = (await invoke('sales.preview', { docType: 'boleta', lines: saleLines, globalDiscountCents: 0 })) as { ok: boolean; data?: { totalCents: number; needsPrescription: boolean } }
    if (!pv.ok || !pv.data?.totalCents) return fail(`demo: vista previa ${JSON.stringify(pv)}`)
    const opId = crypto.randomUUID()
    const rx = pv.data.needsPrescription ? { doctorName: 'Dr. Prueba', doctorCmp: '12345', patientName: 'Paciente Prueba', patientDocNumber: null, prescriptionDate: today, specialPrescriptionNumber: null, notes: null } : null
    const saleInput = {
      opId, docType: 'boleta', customerId: null, customer: null, lines: saleLines, globalDiscountCents: 0,
      payments: [{ method: 'efectivo', amountCents: pv.data.totalCents, receivedCents: pv.data.totalCents + 500, reference: null }],
      prescription: rx, discountApprovalId: null, controlledApprovalId: null
    }
    const sold = (await invoke('sales.register', saleInput)) as { ok: boolean; data?: { id: string; changeCents: number; einvoiceStatus: string | null }; error?: unknown }
    if (!sold.ok || sold.data?.changeCents !== 500 || sold.data.einvoiceStatus !== 'pendiente') return fail(`demo: venta ${JSON.stringify(sold)}`)
    const again = (await invoke('sales.register', saleInput)) as { ok: boolean; data?: { id: string } }
    if (again.data?.id !== sold.data.id) return fail('demo: reintentar la venta la duplicó')
    const voidPayload = { saleId: sold.data.id, reason: 'Prueba de humo: cliente desistió' }
    const voidApprovers = (await invoke('approvals.approvers', { action: 'venta.anular' })) as { ok: boolean; data?: { id: string }[] }
    const voidApproval = (await invoke('approvals.request', { action: 'venta.anular', payload: voidPayload, approverId: voidApprovers.data?.[0]?.id, pin: '1234' })) as { ok: boolean; data?: { approvalId: string } }
    if (!voidApproval.ok) return fail('demo: aprobación de anulación')
    const voided = (await invoke('sales.void', { ...voidPayload, approvalId: voidApproval.data!.approvalId })) as { ok: boolean; data?: { voided: boolean }; error?: unknown }
    if (!voided.ok || !voided.data?.voided) return fail(`demo: anulación ${JSON.stringify(voided)}`)
    await js(`location.hash = '#/venta'`)
    if (!(await waitFor('[aria-label="Buscar producto (F2)"]'))) return fail('demo: el punto de venta no se mostró')
    await shot('demo-09-punto-de-venta')
    await js(`location.hash = '#/venta?tab=ventas'`)
    if (!(await waitFor('[aria-label="Ventas"] [role="cell"]'))) return fail('demo: la lista de ventas no se mostró')
    await shot('demo-10-ventas-hoy')
    // Fase 7: ingreso, egreso, cierre con faltante y observaciones, y reapertura con PIN.
    const mv1 = await invoke('cash.movement', { opId: crypto.randomUUID(), type: 'ingreso', amountCents: 2000, reason: 'Prueba de humo: sencillo' })
    const mv2 = (await invoke('cash.movement', { opId: crypto.randomUUID(), type: 'egreso', amountCents: 500, reason: 'Prueba de humo: movilidad' })) as {
      ok: boolean
      data?: { id: string; methods: { method: string; expectedCents: number }[] }
    }
    if (!mv1.ok || !mv2.ok || !mv2.data) return fail(`demo: ingreso/egreso ${JSON.stringify(mv2)}`)
    await js(`location.hash = '#/caja'`)
    if (!(await waitFor('[aria-label="Secciones de caja"]'))) return fail('demo: la caja no se mostró')
    await shot('demo-11-caja')
    const cashExpected = mv2.data.methods.find((m) => m.method === 'efectivo')!.expectedCents
    const counts = mv2.data.methods.filter((m) => m.method === 'efectivo' || m.expectedCents !== 0).map((m) => ({ method: m.method, countedCents: m.method === 'efectivo' ? cashExpected - 100 : m.expectedCents }))
    const noNotes = await invoke('cash.close', { sessionId: mv2.data.id, counts, notes: null })
    if (noNotes.ok) return fail('demo: se cerró la caja con diferencia sin observaciones')
    const closedCash = (await invoke('cash.close', { sessionId: mv2.data.id, counts, notes: 'Prueba de humo: faltó S/ 1' })) as { ok: boolean; data?: { differenceCents: number | null } }
    if (!closedCash.ok || closedCash.data?.differenceCents !== -100) return fail(`demo: cierre ${JSON.stringify(closedCash)}`)
    const saleClosed = await invoke('sales.register', { ...saleInput, opId: crypto.randomUUID() })
    if (saleClosed.ok) return fail('demo: se vendió con la caja cerrada')
    const reopenPayload = { sessionId: mv2.data.id, reason: 'Prueba de humo: corregir arqueo' }
    const reopenApprovers = (await invoke('approvals.approvers', { action: 'caja.reabrir' })) as { data?: { id: string }[] }
    const reopenApproval = (await invoke('approvals.request', { action: 'caja.reabrir', payload: reopenPayload, approverId: reopenApprovers.data?.[0]?.id, pin: '1234' })) as { ok: boolean; data?: { approvalId: string } }
    const reopened = (await invoke('cash.reopen', { ...reopenPayload, approvalId: reopenApproval.data?.approvalId })) as { ok: boolean; data?: { status: string } }
    if (!reopened.ok || reopened.data?.status !== 'abierta') return fail(`demo: reapertura ${JSON.stringify(reopened)}`)
    await js(`location.hash = '#/caja?tab=historial'`)
    if (!(await waitFor('[aria-label="Historial de cajas"] [role="cell"]'))) return fail('demo: el historial de cajas no se mostró')
    await shot('demo-12-historial-cajas')
    // Fase 8: indicadores con 60 días de ventas simuladas.
    const limaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())
    const from = new Date(Date.parse(`${limaToday}T12:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10)
    const dash = (await invoke('dashboard.data', { from, to: limaToday, branchId: null })) as {
      ok: boolean
      data?: { range: { salesCents: number; count: number; profitCents: number | null }; daily: unknown[]; topByQty: unknown[]; inventory: { costCents: number | null; priceCents: number } }
      error?: unknown
    }
    if (!dash.ok || !dash.data) return fail(`demo: dashboard.data ${JSON.stringify(dash.error)}`)
    const d = dash.data
    if (d.daily.length !== 30 || d.range.count === 0 || d.topByQty.length === 0 || d.range.profitCents === null || d.inventory.priceCents <= 0) {
      return fail(`demo: dashboard incompleto ${JSON.stringify({ ...d.range, days: d.daily.length, top: d.topByQty.length, inv: d.inventory })}`)
    }
    log.info(`dashboard: ${JSON.stringify({ range: d.range, inventory: d.inventory })}`)
    const badRange = await invoke('dashboard.data', { from: limaToday, to: from, branchId: null })
    if (badRange.ok || badRange.error?.code !== 'VALIDACION') return fail('demo: el dashboard aceptó un rango invertido')
    await js(`location.hash = '#/indicadores'`)
    if (!(await waitFor('[aria-label="Resumen del día"]'))) return fail('demo: el dashboard no se mostró')
    await js('new Promise((r) => setTimeout(r, 500))')
    await shot('demo-13-indicadores')
    // Fase 9: los 11 reportes con datos de prueba y exportación real a Excel y PDF.
    const catalog = (await invoke('reports.catalog')) as { ok: boolean; data?: { id: string }[] }
    if (!catalog.ok || (catalog.data?.length ?? 0) < 11) return fail(`demo: catálogo de reportes ${JSON.stringify(catalog)}`)
    for (const r of catalog.data!) {
      const q = { reportId: r.id, from, to: limaToday, branchId: null, userId: null, supplierId: null }
      const pv = (await invoke('reports.preview', q)) as { ok: boolean; data?: { tables: { rows: unknown[] }[] }; error?: unknown }
      if (!pv.ok || !pv.data?.tables.length) return fail(`demo: reporte ${r.id} ${JSON.stringify(pv.error)}`)
    }
    const badReport = await invoke('reports.preview', { reportId: 'ventas_detalle', from: limaToday, to: from, branchId: null })
    if (badReport.ok || badReport.error?.code !== 'VALIDACION') return fail('demo: el reporte aceptó un rango invertido')
    // El diálogo "Guardar como" se responde solo durante la prueba (no se puede pulsar).
    const exportDir = mkdtempSync(join(tmpdir(), 'farmasys-smoke-rep-'))
    const realSave = dialog.showSaveDialog
    let exportIndex = 0
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      const opts = args[args.length - 1] as { defaultPath?: string }
      return { canceled: false, filePath: join(exportDir, `${exportIndex++}-${opts.defaultPath ?? 'reporte'}`) }
    }) as typeof dialog.showSaveDialog
    try {
      for (const [reportId, format, magic] of [['ventas_detalle', 'xlsx', 'PK'], ['registro_ventas', 'pdf', '%PDF'], ['controlados', 'pdf', '%PDF']] as const) {
        const ex = (await invoke('reports.export', { query: { reportId, from, to: limaToday, branchId: null }, format })) as { ok: boolean; data?: { saved: boolean; path: string | null }; error?: unknown }
        if (!ex.ok || !ex.data?.saved || !ex.data.path) return fail(`demo: exportar ${reportId} ${format} ${JSON.stringify(ex.error)}`)
        const head = readFileSync(ex.data.path).subarray(0, magic.length).toString('latin1')
        if (head !== magic) return fail(`demo: ${reportId}.${format} no es un archivo válido`)
      }
    } finally {
      dialog.showSaveDialog = realSave
      rmSync(exportDir, { recursive: true, force: true })
    }
    await js(`location.hash = '#/reportes'`)
    if (!(await waitFor('[aria-label="Vista previa"] tbody tr'))) return fail('demo: la vista previa de reportes no se mostró')
    await shot('demo-14-reportes')
    await js(`location.hash = '#/'`)
    const wipeLocked = await invoke('demo.wipe', { confirmation: 'BORRAR DATOS DE PRUEBA' })
    if (wipeLocked.error?.code !== 'MODO_CONFIGURACION') return fail('demo.wipe funcionó sin PIN')
    const unlock = await invoke('config.unlock', { pin: '1234' })
    if (!unlock.ok) return fail(`demo config.unlock: ${JSON.stringify(unlock.error)}`)
    await js('location.hash = "#/configuracion"')
    await shot('demo-03-configuracion')
    const wipe = await invoke('demo.wipe', { confirmation: 'BORRAR DATOS DE PRUEBA' })
    if (!wipe.ok) return fail(`demo.wipe: ${JSON.stringify(wipe.error)}`)
    // El usuario demo dejó de existir: la sesión se cierra y, sin usuarios reales, vuelve el asistente.
    if (!(await waitFor('[data-screen="setup"]'))) return fail('demo: tras borrar no volvió el asistente')
    const status = await invoke('auth.session')
    if (status.data !== null) return fail('demo: la sesión siguió abierta tras borrar')
    clearTimeout(timer)
    log.info('SMOKE OK: demo → ingreso → revisión → borrado → asistente')
    console.log('SMOKE OK')
    app.exit(0)
  }

  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning') log.warn(`[renderer ${event.level}] ${event.message}`)
  })
  win.webContents.on('preload-error', (_e, path, error) => log.error(`[preload] ${path}`, error))
  win.webContents.once('did-fail-load', (_e, code, desc) => fail(`no cargó (${code} ${desc})`))
  win.webContents.once('did-finish-load', () => {
    void (async () => {
      try {
        const steps: string[] = []
        if (!(await waitFor('[data-screen="setup"], [data-screen="login"]'))) return fail('no apareció el asistente ni el ingreso')
        if (DEMO) return await demoFlow()

        if (await js<boolean>('!!document.querySelector(\'[data-screen="setup"]\')')) {
          await shot('01-asistente')
          if (!(await js<boolean>(`document.body.textContent.includes('Unirse a una farmacia existente')`))) return fail('el asistente no ofrece unirse a una farmacia')
          const base = '2060000001'
          const setup = await invoke('setup.complete', {
            pharmacy: {
              ruc: `${base}${rucCheckDigit(base)}`,
              razonSocial: 'Botica Prueba de Humo SAC',
              nombreComercial: 'Botica Humo',
              direccion: 'Av. Siempre Viva 123',
              distrito: 'Lima',
              telefono: '',
              autorizacionSanitaria: '',
              directorTecnico: { nombre: 'Q.F. Ana Prueba', cqfp: '12345' }
            },
            billing: { igvRateBp: 1800, boletaSeries: 'B001', facturaSeries: 'F001' },
            terminal: { name: 'Caja Humo' },
            admin: { fullName: 'Admin Humo', username: SMOKE_USER, password: SMOKE_PASSWORD, pin: SMOKE_PIN }
          })
          if (!setup.ok) return fail(`setup.complete: ${JSON.stringify(setup.error)}`)
          const again = await invoke('setup.complete', {})
          if (again.ok) return fail('setup.complete se pudo repetir')
          steps.push('asistente')
        } else {
          await shot('01-ingreso')
        }

        const bad = await invoke('auth.login', { username: SMOKE_USER, password: 'incorrecta1' })
        if (bad.ok || bad.error?.code !== 'CREDENCIALES') return fail(`login incorrecto no fue rechazado: ${JSON.stringify(bad)}`)
        const login = await invoke('auth.login', { username: SMOKE_USER, password: SMOKE_PASSWORD })
        if (!login.ok) return fail(`login: ${JSON.stringify(login.error)}`)
        if (!(await waitFor('nav[aria-label="Menú principal"]'))) return fail('el menú no se mostró tras ingresar')
        const navCount = await js<number>('document.querySelector(\'nav[aria-label="Menú principal"]\').children.length')
        if (navCount < 5) return fail(`menú incompleto (${navCount})`)
        steps.push('ingreso')
        await shot('02-inicio')

        const health = await invoke('system.health')
        if (!health.ok) return fail(`system.health: ${JSON.stringify(health.error)}`)
        const unknown = await invoke('canal.inexistente')
        if (unknown.ok) return fail('un canal inexistente no fue rechazado')

        const lockedUsers = await invoke('users.list')
        if (lockedUsers.error?.code !== 'MODO_CONFIGURACION') return fail(`users.list sin PIN: ${JSON.stringify(lockedUsers)}`)
        const unlock = await invoke('config.unlock', { pin: SMOKE_PIN })
        if (!unlock.ok) return fail(`config.unlock: ${JSON.stringify(unlock.error)}`)
        const users = await invoke('users.list')
        if (!users.ok) return fail(`users.list con PIN: ${JSON.stringify(users.error)}`)
        steps.push('modo configuración')
        await js('location.hash = "#/configuracion"')
        await shot('03-configuracion')

        // Respaldo manual verificado y pestañas nuevas (Nube, Respaldos).
        const backup = (await invoke('backup.now')) as { ok: boolean; data?: { items: unknown[] }; error?: unknown }
        if (!backup.ok || !backup.data?.items.length) return fail(`backup.now: ${JSON.stringify(backup.error)}`)
        const cloud = (await invoke('cloud.status')) as { ok: boolean; data?: { connected: boolean } }
        if (!cloud.ok || cloud.data?.connected !== false) return fail(`cloud.status: ${JSON.stringify(cloud)}`)
        for (const [label, selector, name] of [
          ['Nube', '#cloud-url', '03b-config-nube'],
          ['Respaldos', 'table', '03c-config-respaldos']
        ] as const) {
          if (!(await waitFor('[role="tab"]'))) return fail('no cargó la configuración')
          await js(`[...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.click()`)
          if (!(await waitFor(selector))) return fail(`la pestaña ${label} no se mostró`)
          await shot(name)
        }
        steps.push('respaldo y nube')

        const logout = await invoke('auth.logout')
        if (!logout.ok) return fail('logout')
        const after = await invoke('users.list')
        if (after.error?.code !== 'NO_AUTENTICADO') return fail('tras cerrar sesión aún se aceptan llamadas')
        if (!(await waitFor('[data-screen="login"]'))) return fail('no volvió a la pantalla de ingreso')
        steps.push('cierre de sesión')

        clearTimeout(timer)
        log.info(`SMOKE OK: ${steps.join(' → ')}`)
        console.log('SMOKE OK')
        app.exit(0)
      } catch (err) {
        fail(String(err))
      }
    })()
  })
}
