import { hash, verify } from '@node-rs/argon2'

/**
 * argon2id con parámetros mínimos recomendados por OWASP (19 MiB, 2 pasadas).
 * Tarda ~50-150 ms incluso en PCs antiguas y corre en el pool de hilos de libuv (no congela la interfaz).
 */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

export function hashSecret(secret: string): Promise<string> {
  return hash(secret, OPTIONS)
}

export async function verifySecret(stored: string | null | undefined, secret: string): Promise<boolean> {
  if (!stored) {
    // Igualar el tiempo de respuesta para no revelar si el usuario existe.
    await verify(await dummyHash(), secret).catch(() => false)
    return false
  }
  try {
    return await verify(stored, secret)
  } catch {
    return false
  }
}

let dummy: Promise<string> | null = null
function dummyHash(): Promise<string> {
  dummy ??= hash('farmasys-dummy-secret', OPTIONS)
  return dummy
}
