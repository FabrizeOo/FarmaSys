import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { prefsSchema, type Prefs } from '@shared/ipc/contract'
import { dataDir } from './paths'

/**
 * Preferencias propias de esta PC, guardadas en un JSON pequeño (no en la base de datos)
 * porque algunas, como desactivar la GPU, se necesitan antes de que la app termine de iniciar.
 */
export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  lightMode: false,
  disableGpu: false,
  textSize: 'normal'
}

let cache: Prefs | null = null

function prefsFile(): string {
  return join(dataDir(), 'preferencias.json')
}

export function loadPrefs(): Prefs {
  if (cache) return cache
  try {
    const raw = JSON.parse(readFileSync(prefsFile(), 'utf8')) as unknown
    const parsed = prefsSchema.partial().safeParse(raw)
    cache = { ...DEFAULT_PREFS, ...(parsed.success ? parsed.data : {}) }
  } catch {
    cache = { ...DEFAULT_PREFS }
  }
  return cache
}

export function savePrefs(patch: Partial<Prefs>): Prefs {
  const next = prefsSchema.parse({ ...loadPrefs(), ...patch })
  const file = prefsFile()
  // Escritura atómica: si se corta la luz a mitad, no queda un JSON a medias.
  writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), 'utf8')
  renameSync(`${file}.tmp`, file)
  cache = next
  return next
}
