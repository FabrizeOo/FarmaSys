import { safeStorage } from 'electron'
import type { Db } from '../db/client'
import { getSetting, setSetting } from './settings'

/**
 * Secretos locales (clave SOL, certificado digital, clave de Supabase) cifrados con safeStorage de Electron
 * (DPAPI en Windows: solo este usuario de Windows en esta PC puede descifrarlos). Se guardan en la tabla settings
 * con prefijo "secreto." y NUNCA se sincronizan ni se envían a la interfaz.
 */
const PREFIX = 'secreto.'

export function setSecret(db: Db, key: string, value: string | Buffer | null): void {
  if (value === null) return setSetting(db, PREFIX + key, null)
  if (!safeStorage.isEncryptionAvailable()) throw new Error('El cifrado del sistema no está disponible en esta PC.')
  const plain = Buffer.isBuffer(value) ? value.toString('base64') : value
  setSetting(db, PREFIX + key, safeStorage.encryptString(plain).toString('base64'))
}

export function getSecret(db: Db, key: string): string | null {
  const stored = getSetting<string | null>(db, PREFIX + key, null)
  if (!stored) return null
  return safeStorage.decryptString(Buffer.from(stored, 'base64'))
}

export function hasSecret(db: Db, key: string): boolean {
  return getSetting<string | null>(db, PREFIX + key, null) !== null
}

/** Claves de settings que son secretas (excluidas de la sincronización y de la auditoría). */
export const isSecretKey = (key: string): boolean => key.startsWith(PREFIX)
