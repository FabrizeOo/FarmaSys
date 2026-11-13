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

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Atajo de teclado global (Alt + tecla). */
  shortcut?: string
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: LayoutDashboard, shortcut: 'I' },
  { to: '/venta', label: 'Punto de venta', icon: ShoppingCart, shortcut: 'V' },
  { to: '/caja', label: 'Caja', icon: Wallet, shortcut: 'C' },
  { to: '/productos', label: 'Productos', icon: Package, shortcut: 'P' },
  { to: '/inventario', label: 'Inventario', icon: Boxes, shortcut: 'N' },
  { to: '/compras', label: 'Compras', icon: Truck, shortcut: 'O' },
  { to: '/clientes', label: 'Clientes', icon: Users },
  { to: '/reportes', label: 'Reportes', icon: FileText, shortcut: 'R' },
  { to: '/indicadores', label: 'Indicadores', icon: BarChart3 },
  { to: '/configuracion', label: 'Configuración', icon: Settings }
]
