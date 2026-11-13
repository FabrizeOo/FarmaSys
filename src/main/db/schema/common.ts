import { text } from 'drizzle-orm/sqlite-core'

/**
 * Columnas comunes de toda tabla sincronizable (CLAUDE.md §2).
 * Fechas en ISO-8601 UTC (texto ordenable). Las fechas de negocio sin hora (vencimientos)
 * se guardan como "YYYY-MM-DD" en hora de Lima.
 */
export const commonColumns = () => ({
  id: text().primaryKey(),
  branchId: text(),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
  deletedAt: text(),
  syncedAt: text()
})
