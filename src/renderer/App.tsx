import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { HashRouter, Route, Routes } from 'react-router-dom'
import { Toaster } from 'sonner'
import type { Permission } from '@shared/permissions'
import { AppLayout } from '@/components/layout/AppLayout'
import { NAV_ITEMS } from '@/components/layout/nav'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { ForcedPasswordChange } from '@/components/auth/AccountForms'
import { usePrefs } from '@/stores/prefs'
import { useCan, useSession } from '@/stores/session'
import { useActivityPing } from '@/lib/useActivityPing'
import PlaceholderPage from '@/pages/PlaceholderPage'
import HomePage from '@/pages/HomePage'
import LoginPage from '@/pages/auth/LoginPage'

// Carga diferida: cada módulo se descarga en memoria solo cuando se abre (arranque más rápido).
const ConfigPage = lazy(() => import('@/pages/config/ConfigPage'))
const SetupWizard = lazy(() => import('@/pages/setup/SetupWizard'))

const PLACEHOLDERS = NAV_ITEMS.filter((n) => n.to !== '/' && n.to !== '/configuracion')

function RequirePermission({ permission, children }: { permission: Permission | undefined; children: ReactNode }) {
  const allowed = useCan(permission)
  return allowed ? children : <PlaceholderPage title="Sin acceso" description="Su usuario no tiene permiso para esta sección." />
}

function Loading() {
  return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Cargando…</div>
}

/** Decide qué mostrar: asistente de primer arranque, ingreso, cambio de contraseña obligatorio o la app. */
function Gate() {
  const session = useSession((s) => s.session)
  const needsSetup = useSession((s) => s.needsSetup)
  const load = useSession((s) => s.load)
  // También durante el cambio de contraseña obligatorio, no solo dentro del menú principal.
  useActivityPing(!!session)

  useEffect(() => {
    void load()
  }, [load])

  if (needsSetup === undefined || session === undefined) return <Loading />
  if (!session && needsSetup) {
    return (
      <Suspense fallback={<Loading />}>
        <SetupWizard />
      </Suspense>
    )
  }
  if (!session) return <LoginPage />
  if (session.mustChangePassword) return <ForcedPasswordChange />

  return (
    <HashRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="/configuracion" element={<ConfigPage />} />
          {PLACEHOLDERS.map(({ to, label, permission }) => (
            <Route
              key={to}
              path={to}
              element={
                <RequirePermission permission={permission}>
                  <PlaceholderPage title={label} />
                </RequirePermission>
              }
            />
          ))}
          <Route path="*" element={<PlaceholderPage title="Página no encontrada" />} />
        </Route>
      </Routes>
    </HashRouter>
  )
}

export function App() {
  const loadPrefs = usePrefs((s) => s.load)
  const prefs = usePrefs((s) => s.prefs)

  useEffect(() => {
    void loadPrefs()
  }, [loadPrefs])

  return (
    <ErrorBoundary>
      <Gate />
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
