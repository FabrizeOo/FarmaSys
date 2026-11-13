import { createHash } from 'node:crypto'
import { cpus, hostname, platform, totalmem } from 'node:os'
import type { Db } from '../db/client'
import { getMeta } from './settings'

export interface Installation {
  branchId: string | null
  terminalId: string | null
}

/**
 * Sucursal y terminal de esta PC. Las fija el asistente de primer arranque en local_meta;
 * si faltan (base creada por la semilla de prueba) se usa la primera registrada.
 */
export function getInstallation(db: Db): Installation {
  const sql = db.$client
  let branchId = getMeta(db, 'branch_id')
  let terminalId = getMeta(db, 'terminal_id')
  if (!branchId) {
    const row = sql
      .prepare('SELECT id FROM branches WHERE deleted_at IS NULL ORDER BY is_main DESC, created_at, id LIMIT 1')
      .get() as { id: string } | undefined
    branchId = row?.id ?? null
  }
  if (!terminalId && branchId) {
    const row = sql
      .prepare('SELECT id FROM terminals WHERE branch_id = ? AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1')
      .get(branchId) as { id: string } | undefined
    terminalId = row?.id ?? null
  }
  return { branchId, terminalId }
}

/** Nombre del equipo para la auditoría. */
export function machineName(): string {
  try {
    return hostname().slice(0, 64)
  } catch {
    return 'desconocido'
  }
}

/**
 * Huella del equipo (no secreta): detecta si la base se copió a otra PC o se restauró en otra máquina.
 * No identifica a la persona; solo combina datos del hardware.
 */
export function hardwareFingerprint(): string {
  const cpu = cpus()[0]?.model ?? ''
  return createHash('sha256')
    .update([machineName(), platform(), cpu, String(cpus().length), String(Math.round(totalmem() / 2 ** 30))].join('|'))
    .digest('hex')
    .slice(0, 32)
}
