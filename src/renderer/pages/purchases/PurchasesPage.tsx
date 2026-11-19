import { useSearchParams } from 'react-router-dom'
import { Tabs, type TabItem } from '@/components/ui/tabs'
import { useCan } from '@/stores/session'
import { PurchaseForm } from './PurchaseForm'
import { PurchasesListTab } from './PurchasesListTab'
import { SuppliersTab } from './SuppliersTab'
import { PayablesTab } from './PayablesTab'
import { ReorderTab } from './ReorderTab'

type Tab = 'compras' | 'nueva' | 'proveedores' | 'por_pagar' | 'pedido'

export default function PurchasesPage() {
  const [params, setParams] = useSearchParams()
  const canRegister = useCan('compras.registrar')
  const canPayables = useCan('cuentas_pagar.gestionar')
  const tab = (params.get('tab') as Tab | null) ?? 'compras'

  const tabs: TabItem<Tab>[] = [{ id: 'compras', label: 'Compras registradas' }]
  if (canRegister) tabs.push({ id: 'nueva', label: 'Nueva compra' })
  tabs.push({ id: 'proveedores', label: 'Proveedores' })
  if (canPayables) tabs.push({ id: 'por_pagar', label: 'Cuentas por pagar' })
  tabs.push({ id: 'pedido', label: 'Pedido sugerido' })
  const current = tabs.some((t) => t.id === tab) ? tab : 'compras'
  const go = (id: Tab) => setParams({ tab: id })

  return (
    <div className="grid gap-5">
      <Tabs label="Secciones de compras" tabs={tabs} value={current} onChange={go} />
      {current === 'compras' && <PurchasesListTab />}
      {current === 'nueva' && <PurchaseForm onDone={() => go('compras')} />}
      {current === 'proveedores' && <SuppliersTab />}
      {current === 'por_pagar' && <PayablesTab />}
      {current === 'pedido' && <ReorderTab />}
    </div>
  )
}
