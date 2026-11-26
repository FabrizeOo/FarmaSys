// Enrola una PC nueva. La llama un administrador con su sesión (JWT). Crea la cuenta de máquina de la PC,
// la registra y le reserva series propias. Devuelve sus credenciales UNA vez (la PC las guarda con safeStorage).
import { admin, caller, fail, json, randomPassword, terminalEmail, upsertUser } from '../_shared/common.ts'

interface Body {
  terminal_id: string
  name: string
  fingerprint: string | null
  branch_id: string
  /** Qué puede descargar esta PC: 'general' siempre; 'compras', 'auditoria', 'costos' si es una PC de administración. */
  scopes?: string[]
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail('Método no permitido', 405)
  try {
    const sb = admin()
    const who = await caller(sb, req)
    if (!who.permissions.includes('config.editar') || !who.permissions.includes('usuarios.gestionar')) {
      return fail('Solo un administrador puede enrolar una PC', 403)
    }
    const b = (await req.json()) as Body
    if (!/^[0-9a-f-]{36}$/i.test(b?.terminal_id ?? '') || !b.branch_id || !(b.name ?? '').trim()) return fail('Datos incompletos')
    // Un administrador asignado a una sucursal solo agrega PCs a la suya.
    if (who.branchId && who.branchId !== b.branch_id) return fail('Solo puede agregar PCs a su propia sucursal', 403)
    const scopes = b.scopes?.length ? b.scopes : ['general']
    // Primero se valida: una solicitud inválida nunca rota la contraseña de una PC ya enrolada.
    const check = await sb.rpc('admin_enroll_check', { p_terminal_id: b.terminal_id, p_branch_id: b.branch_id, p_scopes: scopes })
    if (check.error) return fail(check.error.message, 409)
    const password = randomPassword()
    const auth = await upsertUser(sb, terminalEmail(b.terminal_id), password, { kind: 'terminal', terminal_id: b.terminal_id, branch_id: b.branch_id })
    const { data, error } = await sb.rpc('admin_enroll_terminal', {
      p_terminal_id: b.terminal_id, p_terminal_auth: auth, p_branch_id: b.branch_id, p_name: b.name.trim(),
      p_fingerprint: b.fingerprint, p_enrolled_by: who.profileId, p_scopes: scopes
    })
    if (error) return fail(error.message, 409)
    return json({ terminal_email: terminalEmail(b.terminal_id), terminal_password: password, series: data })
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Error inesperado', 403)
  }
})
