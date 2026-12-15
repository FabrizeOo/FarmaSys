import { dialog } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { AppError } from '@shared/errors'
import { LOGO_MAX_BYTES } from '@shared/pharmacy'
import { getDb } from '../../db/client'
import { handle } from '../../ipc/registry'
import { assertSessionStill } from '../../session-guard'
import { sessionOf, windowOf } from '../products/handlers'
import { getPharmacy, savePharmacy, setPharmacyLogo } from './service'

export function registerPharmacyHandlers(): void {
  handle('pharmacy.get', (_i, ctx) => getPharmacy(getDb(), sessionOf(ctx).branchId))
  handle('pharmacy.save', (input, ctx) => {
    const s = sessionOf(ctx)
    return savePharmacy(getDb(), s.userId, s.branchId, input)
  })
  handle('pharmacy.loadLogo', async (_i, ctx) => {
    const s = sessionOf(ctx)
    const win = windowOf(ctx) ?? undefined
    const opts = { title: 'Logo de la farmacia', filters: [{ name: 'Imagen PNG o JPG', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile' as const] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const file = res.filePaths[0]
    if (res.canceled || !file) return getPharmacy(getDb(), s.branchId)
    const info = await stat(file)
    if (info.size > LOGO_MAX_BYTES) throw new AppError('VALIDACION', `El logo pesa ${Math.round(info.size / 1024)} KB; el máximo es ${LOGO_MAX_BYTES / 1024} KB. Redúzcalo e intente de nuevo.`)
    const data = await readFile(file)
    // El diálogo pudo quedar abierto mucho tiempo: misma sesión, con permiso y modo configuración vigentes.
    assertSessionStill(s, { permissions: ['config.editar'], configMode: true })
    setPharmacyLogo(getDb(), s.userId, data, basename(file))
    return getPharmacy(getDb(), s.branchId)
  })
  handle('pharmacy.removeLogo', (_i, ctx) => {
    const s = sessionOf(ctx)
    setPharmacyLogo(getDb(), s.userId, null, null)
    return getPharmacy(getDb(), s.branchId)
  })
}
