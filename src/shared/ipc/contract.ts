import { z } from 'zod'
import { PERMISSIONS, type Permission } from '../permissions'
import {
  approvalActionSchema,
  fullNameSchema,
  passwordSchema,
  pinSchema,
  usernameSchema
} from '../auth'
import { setupInputSchema } from '../setup'
import {
  productInputSchema,
  productSearchSchema,
  type CatalogOptions,
  type ImportIssue,
  type ProductDetail,
  type ProductRow
} from '../catalog'
import {
  adjustmentInputSchema,
  countScopeSchema,
  expiryOnlySchema,
  initialStockInputSchema,
  kardexQuerySchema,
  type AdjustmentResult,
  type AlertCounts,
  type CountDetail,
  type CountSummary,
  type InventoryAlerts,
  type KardexPage
} from '../inventory'
import {
  cashCloseInputSchema,
  cashHistoryQuerySchema,
  cashMovementInputSchema,
  cashReopenInputSchema,
  type CashHistoryRow,
  type CashSessionSummary
} from '../cash'
import { dashboardQuerySchema, type DashboardBranch, type DashboardData } from '../dashboard'
import { reportExportSchema, reportQuerySchema, type ReportCatalogItem, type ReportDoc, type ReportFilterOptions } from '../reports'
import { sunatConfigInputSchema, type EInvoiceSummary, type SunatConfig } from '../einvoice'
import { pharmacyInputSchema, type PharmacyInfo } from '../pharmacy'
import { docLookupConfigInputSchema, docLookupInputSchema, type DocLookupConfig, type DocLookupResult } from '../doclookup'
import {
  cartPreviewInputSchema,
  cashOpenInputSchema,
  customerInputSchema,
  heldSaleInputSchema,
  saleInputSchema,
  saleVoidInputSchema,
  type CartPreview,
  type CashSessionInfo,
  type Customer,
  type HeldSale,
  type SaleDetail,
  type SaleListItem
} from '../sales'
import {
  payablePaymentInputSchema,
  purchaseAnnulInputSchema,
  purchaseInputSchema,
  purchaseListQuerySchema,
  supplierInputSchema,
  type Payable,
  type PurchaseDetail,
  type PurchasePreview,
  type PurchaseProductInfo,
  type PurchaseSummary,
  type ReorderSuggestion,
  type Supplier
} from '../purchases'

/**
 * Contrato IPC único entre renderer y main. Cada canal declara:
 *  - el esquema Zod de su entrada (se valida en main, nunca se confía en el renderer),
 *  - el permiso requerido ('public' = sin sesión; 'session' = cualquier usuario logueado),
 *  - el tipo de salida (solo a nivel de tipos).
 */
export type Access = 'public' | 'session' | Permission

export interface ChannelSpec<I extends z.ZodType, O> {
  readonly input: I
  readonly access: Access
  /** Exige el modo configuración desbloqueado con PIN (además del permiso). */
  readonly configMode?: boolean
  /** Solo para inferencia de tipos; nunca tiene valor. */
  readonly __output?: O
}

function channel<O>() {
  return <I extends z.ZodType>(
    input: I,
    access: Access,
    opts: { configMode?: boolean } = {}
  ): ChannelSpec<I, O> => ({ input, access, ...opts })
}

const CFG = { configMode: true } as const

// ---------- Tipos de dominio expuestos ----------

export const themeSchema = z.enum(['light', 'dark', 'system'])
export const textSizeSchema = z.enum(['normal', 'grande'])

/** Preferencias de esta PC (no viajan a la nube). */
export const prefsSchema = z.object({
  theme: themeSchema,
  /** Modo liviano para PCs antiguas: sin animaciones, sombras ni gráficos en vivo. */
  lightMode: z.boolean(),
  /** Desactiva la aceleración por GPU (requiere reiniciar). Útil en equipos con drivers viejos. */
  disableGpu: z.boolean(),
  textSize: textSizeSchema
})
export type Prefs = z.infer<typeof prefsSchema>
export const prefsPatchSchema = prefsSchema.partial().strict()

export interface SystemInfo {
  appVersion: string
  electronVersion: string
  platform: string
  arch: string
  osRelease: string
  totalMemoryMb: number
  cpuCount: number
  dataDir: string
  isPackaged: boolean
  /** true si la PC luce de bajos recursos (sugiere activar modo liviano). */
  lowSpecHint: boolean
}

export interface HealthReport {
  database: { ok: boolean; journalMode: string; schemaVersion: string; sizeKb: number }
  worker: { ok: boolean; roundTripMs: number }
}

/** atencion: todo al día, pero hay algo que revisar (cambios rechazados, cuentas por rehacer). */
export type SyncState = 'solo_local' | 'sincronizado' | 'pendiente' | 'sin_conexion' | 'sincronizando' | 'atencion'
export interface SyncStatus {
  state: SyncState
  pending: number
  lastSyncAt: string | null
}

export interface BackupInfo {
  file: string
  at: string
  reason: string
  reasonLabel: string
  sizeBytes: number
}

export interface BackupStatus {
  folder: string
  /** Los más recientes primero (hasta 60). */
  items: BackupInfo[]
  total: number
  running: boolean
  lastError: string | null
  keepDays: number
  everyHours: number
}

export interface DemoStatus {
  hasDemoData: boolean
  products: number
  sales: number
}

/** Lo que el renderer sabe de la sesión (nunca hashes ni secretos). */
export interface PublicSession {
  userId: string
  username: string
  displayName: string
  role: string
  roleLabel: string
  permissions: Permission[]
  maxDiscountBp: number
  offline: boolean
  mustChangePassword: boolean
  /** ISO hasta el que el modo configuración está desbloqueado; null = bloqueado. */
  configModeUntil: string | null
  /** 0 = sin cierre automático. */
  inactivityMinutes: number
}

export type SessionEndReason = 'logout' | 'inactividad' | 'desactivado' | 'bloqueado'
export interface SessionChanged {
  session: PublicSession | null
  reason?: SessionEndReason
}

export interface SetupStatus {
  needsSetup: boolean
  /** Hay datos de prueba cargados (el login muestra los usuarios demo). */
  demo: boolean
  /** La PC se estaba uniendo a una farmacia en la nube y se cortó: el asistente ofrece reanudar. */
  joining?: boolean
}

export interface CloudStatus {
  connected: boolean
  /** Una conexión empezó y se cortó: repetir con los mismos datos la continúa. */
  resumable: boolean
  url: string | null
  terminalName: string | null
  scopes: string[]
  sync: SyncStatus
  pending: number
  rejected: number
  inbox: number
  lastError: string | null
  /** El usuario conectado validó su ingreso en línea (puede autorizar cambios de seguridad). */
  onlineUser: boolean
  pendingAccounts: number
  /** Usuarios cuyo cambio de contraseña en la nube se perdió (hay que restablecerla). */
  lostAccounts: string[]
  accountProblem: string | null
  stuck: number
  connecting: boolean
  progress: { step: string; done: number | null } | null
}

export interface JoinPreview {
  branches: { id: string; name: string }[]
  defaultBranchId: string | null
  pharmacyName: string | null
}

export interface Approver {
  id: string
  fullName: string
  roleLabel: string
}

export interface ApprovalGranted {
  approvalId: string
  status: 'verificada' | 'offline_sin_verificar'
  approverName: string
}

export interface PendingApproval {
  id: string
  action: string
  actionLabel: string
  approvedAt: string
  approverName: string
  requesterName: string
  consumedRef: string | null
}

export interface UserInfo {
  id: string
  username: string
  fullName: string
  roleId: string
  roleLabel: string
  active: boolean
  hasPin: boolean
  cqfp: string | null
  mustChangePassword: boolean
  locked: boolean
  /**
   * Cuenta en la nube: `sin_nube` (esta PC no está conectada), `activa` (ya tiene cuenta) o `pendiente`
   * (creado antes de conectar o su cuenta aún no subió: debe restablecerse su contraseña para crearla).
   */
  cloudAccount: 'sin_nube' | 'activa' | 'pendiente'
  /** Vencimiento del ingreso sin internet en ESTA PC (null: no vence o nunca ingresó aquí). */
  offlineUntil: string | null
}

export interface RoleInfo {
  id: string
  key: string
  name: string
  isSystem: boolean
  maxDiscountBp: number
  activeUsers: number
  permissions: Permission[]
}

export interface AuditRow {
  id: string
  occurredAt: string
  userName: string | null
  action: string
  entity: string
  entityId: string | null
  before: unknown
  after: unknown
  machineName: string | null
}

/** Vista previa de una importación de Excel (el archivo queda en memoria hasta aplicar o cancelar). */
export interface ImportPreview {
  token: string
  fileName: string
  validRows: number
  withInitialStock: number
  errors: ImportIssue[]
  /** Primeras filas válidas para revisar. */
  sample: { rowNumber: number; internalCode: string | null; name: string; laboratory: string | null; units: number; initialQty: number | null }[]
}

export interface ImportResult {
  created: number
  stockLoaded: number
  errors: ImportIssue[]
}

export interface FileSaved {
  saved: boolean
  path: string | null
}

export interface AuditPage {
  rows: AuditRow[]
  total: number
}

export const securitySettingsSchema = z.object({
  /** 0 = nunca cerrar sesión por inactividad. */
  inactivityMinutes: z.number().int().min(0).max(480),
  lockoutMinutes: z.number().int().min(1).max(1440)
})
export type SecuritySettings = z.infer<typeof securitySettingsSchema>

const idSchema = z.string().min(1).max(64)
const permissionSchema = z.enum(Object.keys(PERMISSIONS) as [Permission, ...Permission[]])
const cqfpSchema = z
  .string()
  .trim()
  .max(20)
  .transform((v) => (v === '' ? null : v))
  .nullable()

export const createUserSchema = z.object({
  fullName: fullNameSchema,
  username: usernameSchema,
  roleId: idSchema,
  password: passwordSchema,
  pin: pinSchema.nullable(),
  cqfp: cqfpSchema
})

export const updateUserSchema = z.object({
  id: idSchema,
  fullName: fullNameSchema,
  roleId: idSchema,
  active: z.boolean(),
  cqfp: cqfpSchema
})

export const auditQuerySchema = z.object({
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
  search: z.string().trim().max(80).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional()
})

/** Contenido de una aprobación: solo JSON simple (se sella con hash). */
const approvalJsonSchema = z.json()

export const cloudProjectSchema = z.object({
  url: z.string().trim().min(10, 'Pegue la dirección del proyecto').max(200),
  publishableKey: z.string().trim().min(20, 'Pegue la clave pública').max(500)
})

// ---------- Canales ----------

export const ipcContract = {
  'system.info': channel<SystemInfo>()(z.undefined(), 'public'),
  'system.health': channel<HealthReport>()(z.undefined(), 'public'),
  'prefs.get': channel<Prefs>()(z.undefined(), 'public'),
  'prefs.update': channel<Prefs>()(prefsPatchSchema, 'public'),
  'sync.status': channel<SyncStatus>()(z.undefined(), 'public'),
  'app.relaunch': channel<void>()(z.undefined(), 'public'),
  'demo.status': channel<DemoStatus>()(z.undefined(), 'public'),

  // Respaldos locales
  'backup.status': channel<BackupStatus>()(z.undefined(), 'respaldos.gestionar', CFG),
  'backup.now': channel<BackupStatus>()(z.undefined(), 'respaldos.gestionar', CFG),
  'backup.copyTo': channel<FileSaved>()(z.undefined(), 'respaldos.gestionar', CFG),
  'backup.openFolder': channel<void>()(z.undefined(), 'respaldos.gestionar', CFG),
  /** Reemplaza todos los datos por un respaldo (exige escribir la frase): luego el programa se reinicia. */
  'backup.restore': channel<{ restarting: boolean }>()(
    z.object({ file: z.string().max(200).nullable(), confirmation: z.literal('RESTAURAR') }),
    'respaldos.gestionar',
    CFG
  ),
  'demo.seed': channel<DemoStatus>()(z.undefined(), 'config.editar', CFG),
  /** Exige escribir la frase de confirmación: es irreversible. */
  'demo.wipe': channel<DemoStatus>()(
    z.object({ confirmation: z.literal('BORRAR DATOS DE PRUEBA') }),
    'config.editar',
    CFG
  ),

  // Nube (Supabase)
  'cloud.status': channel<CloudStatus>()(z.undefined(), 'session'),
  'cloud.probe': channel<void>()(cloudProjectSchema, 'config.editar', CFG),
  'cloud.connect': channel<CloudStatus>()(
    cloudProjectSchema.extend({ bootstrapCode: z.string().trim().min(12, 'El código tiene al menos 12 caracteres').max(200), password: z.string().min(1).max(200) }),
    'config.editar',
    CFG
  ),
  'cloud.syncNow': channel<CloudStatus>()(z.undefined(), 'session'),

  // Primer arranque (solo funcionan mientras no exista ningún usuario)
  'setup.joinPreview': channel<JoinPreview>()(cloudProjectSchema.extend({ username: usernameSchema, password: z.string().min(1).max(200) }), 'public'),
  'setup.join': channel<void>()(
    cloudProjectSchema.extend({
      username: usernameSchema,
      password: z.string().min(1).max(200),
      terminalName: z.string().trim().min(1, 'Ponga un nombre a esta PC').max(40),
      kind: z.enum(['caja', 'administracion']),
      branchId: z.string().min(1).max(64).nullable()
    }),
    'public'
  ),
  'setup.joinProgress': channel<{ step: string; done: number | null } | null>()(z.undefined(), 'public'),
  'setup.status': channel<SetupStatus>()(z.undefined(), 'public'),
  'setup.complete': channel<void>()(setupInputSchema, 'public'),
  'setup.loadDemo': channel<DemoStatus>()(z.undefined(), 'public'),

  // Sesión
  'auth.session': channel<PublicSession | null>()(z.undefined(), 'public'),
  'auth.login': channel<PublicSession>()(
    z.object({ username: z.string().trim().toLowerCase().min(1).max(40), password: z.string().min(1).max(128) }),
    'public'
  ),
  'auth.logout': channel<void>()(z.undefined(), 'session'),
  /** El renderer avisa que hubo interacción (teclado/mouse); reinicia el contador de inactividad. */
  'auth.activity': channel<void>()(z.undefined(), 'session'),
  'auth.changePassword': channel<PublicSession>()(
    z.object({ current: z.string().min(1).max(128), next: passwordSchema }),
    'session'
  ),
  'auth.changePin': channel<void>()(z.object({ password: z.string().min(1).max(128), pin: pinSchema }), 'session'),

  // Modo configuración
  'config.unlock': channel<PublicSession>()(z.object({ pin: z.string().regex(/^\d{4,6}$/) }), 'config.ver'),
  'config.lock': channel<PublicSession>()(z.undefined(), 'session'),
  'security.get': channel<SecuritySettings>()(z.undefined(), 'config.ver', CFG),
  'security.update': channel<SecuritySettings>()(securitySettingsSchema, 'config.editar', CFG),

  // Aprobaciones con PIN
  'approvals.approvers': channel<Approver[]>()(z.object({ action: approvalActionSchema }), 'session'),
  'approvals.request': channel<ApprovalGranted>()(
    z.object({
      action: approvalActionSchema,
      // Solo JSON: el contenido aprobado se sella con un hash de su forma canónica.
      payload: approvalJsonSchema,
      approverId: idSchema,
      pin: z.string().regex(/^\d{4,6}$/, 'PIN de 4 a 6 dígitos')
    }),
    'session'
  ),
  'approvals.pending': channel<PendingApproval[]>()(z.undefined(), 'revision.supervisar'),
  'approvals.review': channel<void>()(
    z.object({ id: idSchema, decision: z.enum(['revisada', 'rechazada']), notes: z.string().trim().min(3).max(500) }),
    'revision.supervisar'
  ),

  // Usuarios y roles (modo configuración)
  'users.list': channel<UserInfo[]>()(z.undefined(), 'usuarios.gestionar', CFG),
  'users.create': channel<UserInfo[]>()(createUserSchema, 'usuarios.gestionar', CFG),
  'users.update': channel<UserInfo[]>()(updateUserSchema, 'usuarios.gestionar', CFG),
  'users.resetPassword': channel<UserInfo[]>()(z.object({ id: idSchema, password: passwordSchema }), 'usuarios.gestionar', CFG),
  'users.setPin': channel<UserInfo[]>()(z.object({ id: idSchema, pin: pinSchema.nullable() }), 'usuarios.gestionar', CFG),
  'users.unlock': channel<UserInfo[]>()(z.object({ id: idSchema }), 'usuarios.gestionar', CFG),
  'roles.list': channel<RoleInfo[]>()(z.undefined(), 'usuarios.gestionar', CFG),
  'roles.update': channel<RoleInfo[]>()(
    z.object({
      id: idSchema,
      permissions: z.array(permissionSchema).max(100),
      maxDiscountBp: z.number().int().min(0).max(10_000)
    }),
    'usuarios.gestionar',
    CFG
  ),

  // Auditoría
  'audit.list': channel<AuditPage>()(auditQuerySchema, 'auditoria.ver'),

  // Productos
  'products.search': channel<ProductRow[]>()(productSearchSchema, 'productos.ver'),
  'products.get': channel<ProductDetail>()(z.object({ id: idSchema }), 'productos.ver'),
  'products.save': channel<ProductDetail>()(
    z.object({ id: idSchema.nullable(), product: productInputSchema, priceReason: z.string().trim().max(200).nullable().default(null) }),
    'productos.editar'
  ),
  'products.setActive': channel<ProductDetail>()(z.object({ id: idSchema, active: z.boolean() }), 'productos.editar'),
  'catalog.options': channel<CatalogOptions>()(z.undefined(), 'productos.ver'),
  'catalog.createCategory': channel<CatalogOptions>()(z.object({ name: z.string().trim().min(2).max(60) }), 'productos.editar'),
  'catalog.createLaboratory': channel<CatalogOptions>()(z.object({ name: z.string().trim().min(2).max(80) }), 'productos.editar'),
  'products.importTemplate': channel<FileSaved>()(z.undefined(), 'productos.importar'),
  /** Abre el diálogo para elegir el Excel, lo valida y devuelve la vista previa (null = canceló). */
  'products.importPreview': channel<ImportPreview | null>()(z.undefined(), 'productos.importar'),
  'products.importApply': channel<ImportResult>()(z.object({ token: z.string().uuid() }), 'productos.importar'),
  'products.importDiscard': channel<void>()(z.object({ token: z.string().uuid() }), 'productos.importar'),

  // Inventario
  'inventory.alerts': channel<InventoryAlerts>()(z.undefined(), 'inventario.ver'),
  'inventory.alertCounts': channel<AlertCounts>()(z.undefined(), 'inventario.ver'),
  'inventory.kardex': channel<KardexPage>()(kardexQuerySchema, 'inventario.ver'),
  'inventory.exportKardex': channel<FileSaved>()(kardexQuerySchema, 'inventario.ver'),
  'inventory.adjust': channel<AdjustmentResult>()(adjustmentInputSchema, 'inventario.ajustar'),
  'inventory.initialStock': channel<ProductDetail>()(initialStockInputSchema, 'inventario.ajustar'),

  // Toma de inventario físico
  'counts.list': channel<CountSummary[]>()(z.undefined(), 'inventario.toma_fisica'),
  'counts.start': channel<CountDetail>()(countScopeSchema, 'inventario.toma_fisica'),
  'counts.get': channel<CountDetail>()(z.object({ id: idSchema }), 'inventario.toma_fisica'),
  'counts.setCounted': channel<void>()(
    z.object({ countId: idSchema, itemId: idSchema, countedBase: z.number().int().min(0).max(10_000_000).nullable() }),
    'inventario.toma_fisica'
  ),
  'counts.addLot': channel<CountDetail>()(
    z.object({ countId: idSchema, productId: idSchema }).and(expiryOnlySchema),
    'inventario.toma_fisica'
  ),
  /** Contenido exacto que el supervisor debe aprobar para confirmar la toma. */
  'counts.approvalPayload': channel<z.infer<typeof approvalJsonSchema>>()(z.object({ countId: idSchema }), 'inventario.toma_fisica'),
  'counts.confirm': channel<{ adjustments: number }>()(z.object({ countId: idSchema, approvalId: idSchema }), 'inventario.toma_fisica'),
  'counts.cancel': channel<void>()(z.object({ countId: idSchema }), 'inventario.toma_fisica'),

  // Compras y proveedores
  'suppliers.list': channel<Supplier[]>()(z.undefined(), 'compras.ver'),
  'suppliers.save': channel<Supplier>()(z.object({ id: idSchema.nullable(), data: supplierInputSchema }), 'proveedores.editar'),
  'purchases.list': channel<PurchaseSummary[]>()(purchaseListQuerySchema, 'compras.ver'),
  'purchases.get': channel<PurchaseDetail>()(z.object({ id: idSchema }), 'compras.ver'),
  'purchases.productInfo': channel<PurchaseProductInfo>()(z.object({ productId: idSchema }), 'compras.registrar'),
  'purchases.preview': channel<PurchasePreview>()(purchaseInputSchema, 'compras.registrar'),
  'purchases.register': channel<PurchaseDetail>()(purchaseInputSchema, 'compras.registrar'),
  'purchases.annul': channel<PurchaseDetail>()(purchaseAnnulInputSchema, 'compras.registrar'),
  'purchases.reorder': channel<ReorderSuggestion[]>()(z.undefined(), 'compras.ver'),
  'payables.list': channel<Payable[]>()(z.object({ includePaid: z.boolean() }), 'cuentas_pagar.gestionar'),
  'payables.pay': channel<Payable[]>()(payablePaymentInputSchema, 'cuentas_pagar.gestionar'),

  // Punto de venta
  'cash.current': channel<CashSessionInfo | null>()(z.undefined(), 'ventas.registrar'),
  'cash.open': channel<CashSessionInfo>()(cashOpenInputSchema, 'caja.operar'),
  'sales.preview': channel<CartPreview>()(cartPreviewInputSchema, 'ventas.registrar'),
  'sales.register': channel<SaleDetail>()(saleInputSchema, 'ventas.registrar'),
  'sales.get': channel<SaleDetail>()(z.object({ id: idSchema }), 'ventas.registrar'),
  'sales.list': channel<SaleListItem[]>()(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), mine: z.boolean() }), 'ventas.registrar'),
  'sales.void': channel<SaleDetail>()(saleVoidInputSchema, 'ventas.registrar'),
  'sales.print': channel<{ ok: boolean; error: string | null }>()(z.object({ id: idSchema, format: z.enum(['80mm', 'A4']) }), 'ventas.registrar'),
  'sales.pdf': channel<FileSaved>()(z.object({ id: idSchema }), 'ventas.registrar'),
  'sales.held': channel<HeldSale[]>()(z.undefined(), 'ventas.registrar'),
  'sales.hold': channel<HeldSale[]>()(heldSaleInputSchema, 'ventas.registrar'),
  'sales.deleteHeld': channel<HeldSale[]>()(z.object({ id: idSchema }), 'ventas.registrar'),
  'customers.search': channel<Customer[]>()(z.object({ q: z.string().max(60) }), 'ventas.registrar'),
  'customers.save': channel<Customer | null>()(customerInputSchema, 'clientes.editar'),
  // Datos de la farmacia (emisor) y logo
  'pharmacy.get': channel<PharmacyInfo>()(z.undefined(), 'config.ver', CFG),
  'pharmacy.save': channel<PharmacyInfo>()(pharmacyInputSchema, 'config.editar', CFG),
  'pharmacy.loadLogo': channel<PharmacyInfo>()(z.undefined(), 'config.editar', CFG),
  'pharmacy.removeLogo': channel<PharmacyInfo>()(z.undefined(), 'config.editar', CFG),
  // Consulta de DNI (RENIEC) / RUC (SUNAT) por internet para autocompletar al cliente
  'doclookup.query': channel<DocLookupResult>()(docLookupInputSchema, 'ventas.registrar'),
  'doclookup.config': channel<DocLookupConfig>()(z.undefined(), 'config.ver', CFG),
  'doclookup.saveConfig': channel<DocLookupConfig>()(docLookupConfigInputSchema, 'config.editar', CFG),

  // Facturación electrónica (SUNAT)
  'einvoice.seriesReview': channel<import('../sales').SeriesReview>()(z.undefined(), 'config.editar', CFG),
  'einvoice.confirmSeries': channel<import('../sales').SeriesReview>()(z.object({ series: z.array(z.object({ id: idSchema, nextNumber: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) })) }), 'config.editar', CFG),
  'einvoice.config': channel<SunatConfig>()(z.undefined(), 'config.ver', CFG),
  'einvoice.saveConfig': channel<SunatConfig>()(sunatConfigInputSchema, 'config.editar', CFG),
  'einvoice.loadCertificate': channel<SunatConfig>()(z.undefined(), 'config.editar', CFG),
  'einvoice.summary': channel<EInvoiceSummary>()(z.undefined(), 'ventas.registrar'),
  'einvoice.retryNow': channel<EInvoiceSummary>()(z.undefined(), 'ventas.registrar'),
  'printing.config': channel<{ printers: { name: string; isDefault: boolean }[]; selected: string | null }>()(z.undefined(), 'config.ver', CFG),
  'printing.save': channel<void>()(z.object({ printer: z.string().max(200).nullable() }), 'config.editar', CFG),

  // Caja
  /** sessionId null = la caja abierta del usuario en esta PC (null si no hay). */
  'cash.summary': channel<CashSessionSummary | null>()(z.object({ sessionId: idSchema.nullable() }), 'caja.operar'),
  'cash.movement': channel<CashSessionSummary>()(cashMovementInputSchema, 'caja.operar'),
  'cash.close': channel<CashSessionSummary>()(cashCloseInputSchema, 'caja.operar'),
  'cash.reopen': channel<CashSessionSummary>()(cashReopenInputSchema, 'caja.operar'),
  'cash.history': channel<CashHistoryRow[]>()(cashHistoryQuerySchema, 'caja.operar'),
  'cash.filters': channel<{ users: { id: string; name: string }[]; terminals: { id: string; name: string }[] }>()(z.undefined(), 'caja.ver_todas'),
  'cash.print': channel<{ ok: boolean; error: string | null }>()(z.object({ sessionId: idSchema, format: z.enum(['80mm', 'A4']) }), 'caja.operar'),
  'cash.pdf': channel<FileSaved>()(z.object({ sessionId: idSchema }), 'caja.operar'),

  // Indicadores (dashboard)
  'dashboard.data': channel<DashboardData>()(dashboardQuerySchema, 'dashboard.ver'),
  'dashboard.branches': channel<DashboardBranch[]>()(z.undefined(), 'dashboard.ver'),

  // Reportes: el permiso de cada reporte (reportes.ver / reportes.regulatorios / compras / inventario) se verifica en el servicio.
  'reports.catalog': channel<ReportCatalogItem[]>()(z.undefined(), 'session'),
  'reports.filters': channel<ReportFilterOptions>()(z.undefined(), 'session'),
  'reports.preview': channel<ReportDoc>()(reportQuerySchema, 'session'),
  'reports.export': channel<FileSaved>()(reportExportSchema, 'session')
} as const

export type IpcContract = typeof ipcContract
export type Channel = keyof IpcContract
export type InputOf<C extends Channel> = z.input<IpcContract[C]['input']>
export type ParsedInputOf<C extends Channel> = z.output<IpcContract[C]['input']>
export type OutputOf<C extends Channel> = IpcContract[C] extends ChannelSpec<z.ZodType, infer O> ? O : never

// ---------- Eventos main → renderer ----------

export interface IpcEvents {
  'sync.status': SyncStatus
  'prefs.changed': Prefs
  'session.changed': SessionChanged
}
export type EventName = keyof IpcEvents

export { IPC_INVOKE, IPC_EVENT_PREFIX } from "./constants"
