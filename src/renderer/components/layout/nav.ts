import {
  BarChart3,
  Boxes,
  FileText,
  LayoutDashboard,
  Package,
  Settings,
  ShoppingCart,
  Truck,
  Users,
  Wallet,
  type LucideIcon
} from 'lucide-react'
import type { Permission } from '@shared/permissions'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Atajo de teclado global (Alt + tecla). */
  shortcut?: string
  /** Permiso para ver la sección (el proceso main vuelve a verificar cada acción). */
  permission?: Permission
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: LayoutDashboard, shortcut: 'I' },
  { to: '/venta', label: 'Punto de venta', icon: ShoppingCart, shortcut: 'V', permission: 'ventas.registrar' },
  { to: '/caja', label: 'Caja', icon: Wallet, shortcut: 'C', permission: 'caja.operar' },
  { to: '/productos', label: 'Productos', icon: Package, shortcut: 'P', permission: 'productos.ver' },
  { to: '/inventario', label: 'Inventario', icon: Boxes, shortcut: 'N', permission: 'inventario.ver' },
  { to: '/compras', label: 'Compras', icon: Truck, shortcut: 'O', permission: 'compras.ver' },
  { to: '/clientes', label: 'Clientes', icon: Users, permission: 'clientes.editar' },
  { to: '/reportes', label: 'Reportes', icon: FileText, shortcut: 'R', permission: 'reportes.ver' },
  { to: '/indicadores', label: 'Indicadores', icon: BarChart3, permission: 'dashboard.ver' },
  { to: '/configuracion', label: 'Configuración', icon: Settings }
]
