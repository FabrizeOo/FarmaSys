import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatabase, type Db } from '../../src/main/db/client'
import { runMigrations } from '../../src/main/db/migrate'
import { SYNC_TABLES } from '../../src/main/sync/manifest'
import { captureTriggerStatements } from '../../src/main/sync/triggers'
import { isCaptureEnabled, loadCaptureState, setCaptureEnabled } from '../../src/main/sync/capture'

let dir: string
let db: Db
const triggers = () => (db.$client.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sync_cap_%'").get() as { n: number }).n

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'farmasys-cap-'))
  db = openDatabase(join(dir, 't.db'))
  runMigrations(db, join(import.meta.dirname, '../../src/main/db/migrations'), (tag) => join(dir, `${tag}.bak`))
})
afterEach(() => {
  db.$client.close()
  rmSync(dir, { recursive: true, force: true })
})

it('sin nube no hay triggers de captura (una sola PC no paga costo)', () => {
  loadCaptureState(db)
  expect(isCaptureEnabled(db)).toBe(false)
  expect(triggers()).toBe(0)
})

it('al conectar se instalan 2 triggers por tabla sincronizable y al desconectar se quitan', () => {
  setCaptureEnabled(db, true)
  expect(triggers()).toBe(SYNC_TABLES.length * 2)
  loadCaptureState(db)
  expect(isCaptureEnabled(db)).toBe(true)
  setCaptureEnabled(db, false)
  expect(triggers()).toBe(0)
})

it('ninguna tabla supera el límite de argumentos de json_object de SQLite (127)', () => {
  for (const t of SYNC_TABLES) expect(t.columns.length * 2, t.name).toBeLessThanOrEqual(127)
  expect(captureTriggerStatements()).toHaveLength(SYNC_TABLES.length * 2)
})
