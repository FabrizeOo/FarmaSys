/**
 * Permisos granulares. Los roles traen un conjunto por defecto que el administrador puede editar.
 * La verificación real ocurre en el proceso main (y en Supabase), nunca solo en la interfaz.
 */
export const PERMISSIONS = {
  'config.ver': 'Entrar al modo configuración',
  'config.editar': 'Cambiar la configuración del sistema',
  'usuarios.gestionar': 'Crear, editar y desactivar usuarios',
  'auditoria.ver': 'Ver el registro de auditoría',
  'productos.ver': 'Ver productos',
  'productos.editar': 'Crear y editar productos',
  'productos.importar': 'Importar productos desde Excel',
  'precios.editar': 'Cambiar precios de venta',
  'inventario.ver': 'Ver inventario y kardex',
  'inventario.ajustar': 'Registrar ajustes, bajas y mermas',
  'inventario.toma_fisica': 'Realizar toma de inventario físico',
  'inventario.transferir': 'Transferir entre sucursales',
  'compras.ver': 'Ver compras y proveedores',
  'compras.registrar': 'Registrar compras',
  'proveedores.editar': 'Crear y editar proveedores',
  'cuentas_pagar.gestionar': 'Gestionar cuentas por pagar',
  'ventas.registrar': 'Vender en el punto de venta',
  'ventas.anular': 'Anular ventas',
  'ventas.devolver': 'Registrar devoluciones',
  'ventas.descuento_extra': 'Autorizar descuentos sobre el límite',
  'ventas.controlados_aprobar': 'Aprobar venta de productos controlados',
  'clientes.editar': 'Crear y editar clientes',
  'caja.operar': 'Abrir, operar y cerrar su caja',
  'caja.reabrir': 'Reabrir una caja cerrada',
  'caja.ver_todas': 'Ver cajas de otros usuarios',
  'costos.ver': 'Ver costos y utilidades',
  'dashboard.ver': 'Ver el panel de indicadores',
  'reportes.ver': 'Ver y exportar reportes',
  'reportes.regulatorios': 'Reportes de recetas, controlados y DIGEMID',
  'facturacion.gestionar': 'Gestionar comprobantes electrónicos',
  'respaldos.gestionar': 'Respaldar y restaurar datos',
  'revision.supervisar': 'Revisar aprobaciones hechas sin internet'
} as const

export type Permission = keyof typeof PERMISSIONS

export const ROLE_KEYS = ['admin', 'quimico', 'cajero', 'almacenero'] as const
export type RoleKey = (typeof ROLE_KEYS)[number]

export const ROLE_LABELS: Record<RoleKey, string> = {
  admin: 'Administrador / Dueño',
  quimico: 'Químico Farmacéutico (Director Técnico)',
  cajero: 'Técnico / Cajero',
  almacenero: 'Almacenero'
}

const ALL = Object.keys(PERMISSIONS) as Permission[]

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, readonly Permission[]> = {
  admin: ALL,
  quimico: ALL.filter((p) => !['usuarios.gestionar', 'config.editar', 'respaldos.gestionar'].includes(p)),
  cajero: ['productos.ver', 'inventario.ver', 'ventas.registrar', 'clientes.editar', 'caja.operar'],
  almacenero: [
    'productos.ver',
    'productos.editar',
    'inventario.ver',
    'inventario.ajustar',
    'inventario.toma_fisica',
    'inventario.transferir',
    'compras.ver',
    'compras.registrar',
    'proveedores.editar'
  ]
}
