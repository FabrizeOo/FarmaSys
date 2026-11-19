import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { sessionOf } from '../products/handlers'
import { dashboardBranches, dashboardData } from './service'

export function registerDashboardHandlers(): void {
  handle('dashboard.data', (q, ctx) => dashboardData(getDb(), sessionOf(ctx), q))
  handle('dashboard.branches', (_i, ctx) => dashboardBranches(getDb(), sessionOf(ctx)))
}
