// Arranca la app compilada con carpetas de datos temporales y espera "SMOKE OK".
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'

const dirs = []
const run = (dataDir, extra = {}) => {
  const env = { ...process.env, FARMASYS_SMOKE_TEST: '1', FARMASYS_DATA_DIR: dataDir, ELECTRON_RENDERER_URL: '', ...extra }
  // VS Code y otras herramientas definen ELECTRON_RUN_AS_NODE; con ella Electron corre como Node puro.
  delete env.ELECTRON_RUN_AS_NODE
  return spawnSync(electronPath, ['.'], { env, encoding: 'utf8', timeout: 150_000 })
}
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'farmasys-smoke-'))
  dirs.push(d)
  return d
}

try {
  const real = fresh()
  const scenarios = [
    // Primero: asistente + ingreso + modo configuración. Segundo: base existente → ingreso directo.
    { label: 'primer arranque', dir: real },
    { label: 'segundo arranque', dir: real },
    // Datos de prueba: cargar, ingresar, revisar, borrar y volver al asistente.
    { label: 'datos de prueba', dir: fresh(), env: { FARMASYS_SMOKE_DEMO: '1' } }
  ]
  for (const s of scenarios) {
    const r = run(s.dir, s.env)
    const out = `${r.stdout}\n${r.stderr}`
    if (r.status !== 0 || !out.includes('SMOKE OK')) {
      console.error(`Smoke test falló en ${s.label} (código ${r.status})\n${out}`)
      process.exit(1)
    }
    console.log(`✓ ${s.label}`)
  }
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
}
