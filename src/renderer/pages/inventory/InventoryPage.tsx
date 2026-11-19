import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { AlertCounts } from '@shared/inventory'
import { call } from '@/lib/api'
import { Tabs, type TabItem } from '@/components/ui/tabs'
import { useCan } from '@/stores/session'
import { AlertsTab } from './AlertsTab'
import { AdjustTab } from './AdjustTab'
import { CountsTab } from './CountsTab'
import { KardexTab } from './KardexTab'

type Tab = 'alertas' | 'kardex' | 'ajustes' | 'toma'

export default function InventoryPage() {
  const [params, setParams] = useSearchParams()
  const canAdjust = useCan('inventario.ajustar')
  const canCount = useCan('inventario.toma_fisica')
  const [counts, setCounts] = useState<AlertCounts | null>(null)
  const tab = (params.get('tab') as Tab | null) ?? 'alertas'

  useEffect(() => {
    call('inventory.alertCounts').then(setCounts).catch(() => undefined)
  }, [tab])

  const tabs: TabItem<Tab>[] = [
    { id: 'alertas', label: 'Alertas', badge: counts ? counts.expired + counts.lowStock : undefined },
    { id: 'kardex', label: 'Kardex' }
  ]
  if (canAdjust) tabs.push({ id: 'ajustes', label: 'Ajustes y bajas' })
  if (canCount) tabs.push({ id: 'toma', label: 'Toma de inventario' })
  const current = tabs.some((t) => t.id === tab) ? tab : 'alertas'

  const go = (id: Tab, extra: Record<string, string> = {}) => setParams({ tab: id, ...extra })

  return (
    <div className="grid gap-5">
      <Tabs label="Secciones de inventario" tabs={tabs} value={current} onChange={(id) => go(id)} />
      {current === 'alertas' && <AlertsTab onKardex={(productId) => go('kardex', { producto: productId })} />}
      {current === 'kardex' && <KardexTab productId={params.get('producto')} onProduct={(id) => go('kardex', id ? { producto: id } : {})} />}
      {current === 'ajustes' && <AdjustTab />}
      {current === 'toma' && <CountsTab />}
    </div>
  )
}
