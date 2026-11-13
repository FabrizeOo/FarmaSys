import { lazy, useEffect } from 'react'
import { HashRouter, Route, Routes } from 'react-router-dom'
import { Toaster } from 'sonner'
import { AppLayout } from '@/components/layout/AppLayout'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { usePrefs } from '@/stores/prefs'
import PlaceholderPage from '@/pages/PlaceholderPage'
import HomePage from '@/pages/HomePage'

// Carga diferida: cada módulo se descarga en memoria solo cuando se abre (arranque más rápido).
const ConfigPage = lazy(() => import('@/pages/config/ConfigPage'))

const PLACEHOLDERS: [string, string][] = [
  ['/venta', 'Punto de venta'],
  ['/caja', 'Caja'],
  ['/productos', 'Productos'],
  ['/inventario', 'Inventario'],
  ['/compras', 'Compras'],
  ['/clientes', 'Clientes'],
  ['/reportes', 'Reportes'],
  ['/indicadores', 'Indicadores']
]

export function App() {
  const load = usePrefs((s) => s.load)
  const prefs = usePrefs((s) => s.prefs)

  useEffect(() => {
    void load()
  }, [load])

  return (
    <ErrorBoundary>
      <HashRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<HomePage />} />
            <Route path="/configuracion" element={<ConfigPage />} />
            {PLACEHOLDERS.map(([path, title]) => (
              <Route key={path} path={path} element={<PlaceholderPage title={title} />} />
            ))}
            <Route path="*" element={<PlaceholderPage title="Página no encontrada" />} />
          </Route>
        </Routes>
      </HashRouter>
      <Toaster
        position="bottom-right"
        richColors
        closeButton
        theme={prefs?.theme ?? 'system'}
        toastOptions={{ duration: 4000, style: { fontSize: '0.95rem' } }}
      />
    </ErrorBoundary>
  )
}
