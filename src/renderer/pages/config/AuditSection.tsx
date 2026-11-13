import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { formatLimaDateTime } from '@shared/dates'
import type { AuditPage } from '@shared/ipc/contract'
import { call, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

const PAGE = 50

/** Nombres legibles de las acciones más comunes. */
const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'Ingresó',
  'auth.login_fallido': 'Intento de ingreso fallido',
  'auth.bloqueo': 'Usuario bloqueado',
  'auth.logout_logout': 'Cerró sesión',
  'auth.logout_inactividad': 'Sesión cerrada por inactividad',
  'auth.logout_desactivado': 'Sesión cerrada (usuario no disponible)',
  'auth.cambiar_contrasena': 'Cambió su contraseña',
  'auth.cambiar_pin': 'Cambió su PIN',
  'pin.bloqueo': 'PIN bloqueado',
  'config.desbloquear': 'Entró al modo configuración',
  'config.seguridad': 'Cambió la seguridad',
  'usuario.crear': 'Creó un usuario',
  'usuario.editar': 'Editó un usuario',
  'usuario.reiniciar_contrasena': 'Reinició una contraseña',
  'usuario.asignar_pin': 'Asignó un PIN',
  'usuario.quitar_pin': 'Quitó un PIN',
  'usuario.desbloquear': 'Desbloqueó un usuario',
  'rol.editar': 'Editó permisos de un rol',
  'aprobacion.otorgar': 'Autorizó con PIN',
  'aprobacion.revisar': 'Revisó una aprobación',
  'instalacion.configurar': 'Configuró la instalación',
  'demo.cargar': 'Cargó datos de prueba',
  'demo.borrar': 'Borró datos de prueba'
}

function summary(value: unknown): string {
  if (value === null || value === undefined) return ''
  const text = JSON.stringify(value)
  return text.length > 140 ? `${text.slice(0, 140)}…` : text
}

export function AuditSection() {
  const [page, setPage] = useState<AuditPage | null>(null)
  const [offset, setOffset] = useState(0)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')

  const load = useCallback(() => {
    call('audit.list', { limit: PAGE, offset, ...(query ? { search: query } : {}) })
      .then(setPage)
      .catch((e) => toast.error(errorMessage(e)))
  }, [offset, query])

  useEffect(load, [load])

  return (
    <Card>
      <CardHeader>
        <CardTitle>Auditoría</CardTitle>
        <CardDescription>Registro permanente de acciones importantes: quién, qué, cuándo y en qué computadora.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form
          className="flex max-w-md gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            setOffset(0)
            setQuery(search.trim())
          }}
        >
          <Input placeholder="Buscar por usuario o acción…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar" />
          <Button type="submit" variant="outline" size="icon" aria-label="Buscar">
            <Search />
          </Button>
        </form>
        {!page ? (
          <p className="text-muted-foreground">Cargando…</p>
        ) : page.rows.length === 0 ? (
          <p className="text-muted-foreground">No hay registros.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Fecha</th>
                  <th className="py-2 pr-3 font-medium">Usuario</th>
                  <th className="py-2 pr-3 font-medium">Acción</th>
                  <th className="py-2 pr-3 font-medium">Detalle</th>
                  <th className="py-2 font-medium">PC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {page.rows.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatLimaDateTime(r.occurredAt)}</td>
                    <td className="py-2 pr-3">{r.userName ?? '—'}</td>
                    <td className="py-2 pr-3">{ACTION_LABELS[r.action] ?? r.action}</td>
                    <td className="max-w-md break-all py-2 pr-3 font-mono text-xs text-muted-foreground" title={summary(r.after)}>
                      {summary(r.after)}
                    </td>
                    <td className="py-2 text-xs text-muted-foreground">{r.machineName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page && page.total > PAGE && (
          <div className="flex items-center justify-end gap-3 text-sm">
            <span className="text-muted-foreground">
              {offset + 1}–{Math.min(offset + PAGE, page.total)} de {page.total}
            </span>
            <Button variant="outline" size="icon" aria-label="Anterior" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              <ChevronLeft />
            </Button>
            <Button variant="outline" size="icon" aria-label="Siguiente" disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>
              <ChevronRight />
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
