import { app } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'

/** Carpeta de datos de la app (por usuario de Windows). Ej.: %APPDATA%\FarmaSys */
export function dataDir(): string {
  return app.getPath('userData')
}

export function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true })
  return path
}

export function databasePath(): string {
  return join(ensureDir(join(dataDir(), 'data')), 'farmasys.db')
}

export function backupsDir(): string {
  return ensureDir(join(dataDir(), 'respaldos'))
}

export function logsDir(): string {
  return ensureDir(join(dataDir(), 'logs'))
}

/** Migraciones SQL: en desarrollo desde el código fuente, empaquetado desde resources/. */
export function migrationsDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'migrations')
    : join(app.getAppPath(), 'src', 'main', 'db', 'migrations')
}
