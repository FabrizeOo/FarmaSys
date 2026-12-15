/**
 * Catálogo de operaciones sincronizables: cada canal IPC que escribe datos es un tipo de operación.
 * El servidor exige el MISMO permiso que el canal (tomado del contrato IPC al generar la migración) y solo acepta
 * las tablas y los tipos de movimiento de kardex declarados aquí. Un test verifica que los flujos reales no escriban
 * tablas no declaradas.
 *
 * `privileged`: cambia la seguridad (usuarios, roles, PIN ajenos, configuración). El servidor solo la acepta si un
 * administrador la autorizó en línea (Edge Function `admin-users`); una PC alterada no puede fabricarla.
 */
export interface SyncOpSpec {
  tables: readonly string[]
  movements?: readonly string[]
  privileged?: boolean
}

const AUDIT = 'audit_log'

export const SYNC_OPS: Readonly<Record<string, SyncOpSpec>> = {
  // Sesión (cualquier usuario autenticado; las guardias por columna limitan el perfil al propio)
  'auth.login': { tables: [AUDIT] },
  'auth.logout': { tables: [AUDIT] },
  'auth.activity': { tables: [AUDIT] },
  // Tocan profiles (tabla de seguridad): solo se aceptan con la autorización en línea de la propia persona.
  'auth.changePassword': { tables: ['profiles', AUDIT], privileged: true },
  'auth.changePin': { tables: ['profiles', AUDIT], privileged: true },
  'config.unlock': { tables: [AUDIT] },
  'config.lock': { tables: [AUDIT] },
  'approvals.request': { tables: ['approvals', AUDIT] },
  'approvals.review': { tables: ['approvals', AUDIT] },

  // Seguridad y configuración
  'security.update': { tables: ['settings', AUDIT], privileged: true },
  'users.create': { tables: ['profiles', AUDIT], privileged: true },
  'users.update': { tables: ['profiles', AUDIT], privileged: true },
  'users.resetPassword': { tables: ['profiles', AUDIT], privileged: true },
  'users.setPin': { tables: ['profiles', AUDIT], privileged: true },
  'users.unlock': { tables: ['profiles', AUDIT], privileged: true },
  'roles.update': { tables: ['roles', 'role_permissions', AUDIT], privileged: true },
  'einvoice.saveConfig': { tables: ['settings', AUDIT], privileged: true },
  'einvoice.loadCertificate': { tables: ['settings', AUDIT], privileged: true },
  'einvoice.retryNow': { tables: ['einvoice_documents', AUDIT] },
  // Datos de la farmacia (emisor) y logo: cambian lo que sale impreso en los comprobantes.
  'pharmacy.save': { tables: ['settings', 'branches', AUDIT], privileged: true },
  'pharmacy.loadLogo': { tables: ['settings', AUDIT], privileged: true },
  'pharmacy.removeLogo': { tables: ['settings', AUDIT], privileged: true },

  // Catálogo
  'products.save': { tables: ['products', 'product_units', 'product_barcodes', 'price_history', 'categories', 'laboratories', AUDIT] },
  'products.setActive': { tables: ['products', AUDIT] },
  'products.importApply': { tables: ['products', 'product_units', 'product_barcodes', 'price_history', 'categories', 'laboratories', AUDIT] },
  'catalog.createCategory': { tables: ['categories', AUDIT] },
  'catalog.createLaboratory': { tables: ['laboratories', AUDIT] },

  // Inventario
  'inventory.adjust': {
    tables: ['inventory_movements', 'movement_costs', 'lots', 'approvals', AUDIT],
    movements: ['ajuste_positivo', 'ajuste_negativo', 'merma', 'baja_vencimiento']
  },
  'inventory.initialStock': { tables: ['inventory_movements', 'movement_costs', 'lots', AUDIT], movements: ['inventario_inicial'] },
  'counts.start': { tables: ['stock_counts', 'stock_count_items', AUDIT] },
  'counts.setCounted': { tables: ['stock_count_items', AUDIT] },
  'counts.addLot': { tables: ['stock_count_items', 'lots', AUDIT] },
  'counts.cancel': { tables: ['stock_counts', AUDIT] },
  'counts.confirm': {
    tables: ['stock_counts', 'stock_count_items', 'inventory_movements', 'movement_costs', 'lots', 'approvals', AUDIT],
    movements: ['toma_fisica']
  },

  // Compras
  'suppliers.save': { tables: ['suppliers', AUDIT] },
  'purchases.register': {
    tables: ['purchases', 'purchase_items', 'purchase_item_costs', 'payables', 'lots', 'inventory_movements', 'movement_costs', 'product_units', 'price_history', AUDIT],
    movements: ['compra']
  },
  'purchases.annul': {
    tables: ['purchases', 'payables', 'inventory_movements', 'movement_costs', 'approvals', AUDIT],
    movements: ['devolucion_proveedor']
  },
  'payables.pay': { tables: ['payable_payments', AUDIT] },

  // Caja
  'cash.open': { tables: ['cash_sessions', AUDIT] },
  'cash.movement': { tables: ['cash_movements', AUDIT] },
  'cash.close': { tables: ['cash_sessions', 'cash_counts', AUDIT] },
  'cash.reopen': { tables: ['cash_sessions', 'approvals', AUDIT] },

  // Ventas
  'sales.register': {
    tables: [
      'sales', 'sale_items', 'sale_item_costs', 'sale_item_lots', 'sale_payments', 'prescriptions', 'controlled_records',
      'customers', 'document_series', 'einvoice_documents', 'inventory_movements', 'movement_costs', 'approvals', AUDIT
    ],
    movements: ['venta']
  },
  'sales.void': {
    tables: ['sales', 'sale_items', 'sale_voids', 'document_series', 'einvoice_documents', 'inventory_movements', 'movement_costs', 'approvals', 'cash_movements', AUDIT],
    movements: ['anulacion_venta']
  },
  'customers.save': { tables: ['customers', AUDIT] },

  // Escrituras de procesos en segundo plano (sin llamada IPC)
  'sistema.einvoice': { tables: ['einvoice_documents', AUDIT] },
  'sistema.sesion': { tables: [AUDIT] }
}

/**
 * Tablas de seguridad: CUALQUIER escritura (alta, cambio o borrado lógico) exige que la persona autora la haya
 * autorizado en línea con su propia sesión (Edge Function admin-users → privileged_grants), sin importar el tipo de
 * operación declarado. Una PC alterada no puede atribuirse a un administrador para darse roles o cambiar PIN ajenos.
 */
export const PRIVILEGED_TABLES: readonly string[] = ['profiles', 'roles', 'role_permissions']

/** Ajustes propios de cada PC o secretos: nunca se capturan ni se sincronizan. */
export const LOCAL_SETTING_KEYS: readonly string[] = ['impresora_tickets']
export const LOCAL_SETTING_PREFIXES: readonly string[] = ['secreto.']

/**
 * Columnas cuyo CAMBIO (en una fila existente) exige un permiso del AUTOR de la operación.
 * `onInsert`: también al crear la fila, salvo que el valor sea `insertFree` (p. ej. precio 0).
 * `self`: el autor puede cambiar esa columna en su propia fila (su PIN, su contraseña temporal).
 * `never`: ninguna PC la fija; solo el servidor (Edge Functions).
 */
export interface ColumnGuard {
  table: string
  column: string
  permission: string | null
  self?: boolean
  never?: boolean
  onInsert?: boolean
  insertFree?: string | number | boolean | null
}

export const COLUMN_GUARDS: readonly ColumnGuard[] = [
  { table: 'profiles', column: 'auth_user_id', permission: null, never: true, onInsert: true, insertFree: null },
  { table: 'profiles', column: 'active', permission: 'usuarios.gestionar' },
  { table: 'profiles', column: 'branch_id', permission: 'usuarios.gestionar' },
  { table: 'profiles', column: 'username', permission: 'usuarios.gestionar' },
  { table: 'profiles', column: 'deleted_at', permission: 'usuarios.gestionar' },
  { table: 'profiles', column: 'role_id', permission: 'usuarios.gestionar', onInsert: true },
  { table: 'profiles', column: 'pin_hash', permission: 'usuarios.gestionar', self: true },
  { table: 'profiles', column: 'must_change_password', permission: 'usuarios.gestionar', self: true },
  { table: 'roles', column: 'key', permission: 'usuarios.gestionar' },
  { table: 'roles', column: 'max_discount_bp', permission: 'usuarios.gestionar' },
  { table: 'role_permissions', column: 'permission', permission: 'usuarios.gestionar' },
  { table: 'role_permissions', column: 'role_id', permission: 'usuarios.gestionar' },
  { table: 'role_permissions', column: 'deleted_at', permission: 'usuarios.gestionar' },
  { table: 'product_units', column: 'price_cents', permission: 'precios.editar', onInsert: true, insertFree: 0 },
  // Revisar una aprobación hecha sin internet (cambiar su estado) es de supervisores.
  { table: 'approvals', column: 'status', permission: 'revision.supervisar' }
]

/** Alcance de descarga por tabla (cursor propio). Por defecto: general. */
export const PULL_SCOPES: Readonly<Record<string, { scope: string; permission: string }>> = {
  movement_costs: { scope: 'costos', permission: 'costos.ver' },
  sale_item_costs: { scope: 'costos', permission: 'costos.ver' },
  purchase_item_costs: { scope: 'costos', permission: 'costos.ver' },
  purchases: { scope: 'compras', permission: 'compras.ver' },
  purchase_items: { scope: 'compras', permission: 'compras.ver' },
  payables: { scope: 'compras', permission: 'compras.ver' },
  payable_payments: { scope: 'compras', permission: 'compras.ver' },
  suppliers: { scope: 'compras', permission: 'compras.ver' },
  audit_log: { scope: 'auditoria', permission: 'auditoria.ver' }
}
