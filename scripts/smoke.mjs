// Arranca la app compilada con una carpeta de datos temporal y espera "SMOKE OK".
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'

const dataDir = mkdtempSync(join(tmpdir(), 'farmasys-smoke-'))
const env = { ...process.env, FARMASYS_SMOKE_TEST: '1', FARMASYS_DATA_DIR: dataDir, ELECTRON_RENDERER_URL: '' }
// VS Code y otras herramientas definen ELECTRON_RUN_AS_NODE; con ella Electron corre como Node puro.
delete env.ELECTRON_RUN_AS_NODE
const run = () =>
  spawnSync(electronPath, ['.'], {
    env,
    encoding: 'utf8',
    timeout: 60_000
  })
try {
  // Dos arranques: el primero crea la base y migra; el segundo abre una base existente.
  for (const label of ['primer arranque', 'segundo arranque']) {
    const r = run()
    const out = `${r.stdout}\n${r.stderr}`
    if (r.status !== 0 || !out.includes('SMOKE OK')) {
      console.error(`Smoke test falló en ${label} (código ${r.status})\n${out}`)
      process.exit(1)
    }
    console.log(`✓ ${label}`)
  }
} finally {
  rmSync(dataDir, { recursive: true, force: true })
}
