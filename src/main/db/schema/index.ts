import { sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { commonColumns } from './common'

export * from './org'
export * from './users'
export * from './catalog'
export * from './inventory'
export * from './purchases'
export * from './cash'
export * from './sales'
export * from './einvoice'
export * from './sync'

/** Configuración del negocio (sincronizable). value es JSON. branchId nulo = global. */
export const settings = sqliteTable(
  'settings',
  {
    ...commonColumns(),
    key: text().notNull(),
    value: text().notNull()
  },
  (t) => [uniqueIndex('settings_branch_key_uq').on(t.branchId, t.key)]
)

/** Datos internos de esta instalación (solo local, nunca se sincroniza). */
export const localMeta = sqliteTable('local_meta', {
  key: text().primaryKey(),
  value: text().notNull(),
  updatedAt: text().notNull()
})
