// Administración en línea, con la sesión de una PERSONA (nunca de una PC):
//  - grant: autoriza operaciones privilegiadas (usuarios, roles, configuración) cuyo autor es quien llama.
//    Así una PC alterada no puede fabricarlas a nombre de un administrador.
//  - account: crea o actualiza la cuenta de Auth de un perfil (correo sintético usuario@farmasys.invalid).
//    Un usuario puede cambiar su propia contraseña; para otros perfiles hace falta usuarios.gestionar.
//  - disable: bloquea la cuenta de Auth de un perfil desactivado.
//  - enable: la desbloquea cuando el perfil se reactiva (debe estar activo en la nube).
import { admin, caller, fail, json, personEmail, upsertUser } from '../_shared/common.ts'

type Body =
  | { action: 'grant'; op_ids: string[] }
  | { action: 'account'; profile_id: string; username: string; password: string }
  | { action: 'disable'; profile_id: string }
  | { action: 'enable'; profile_id: string }

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail('Método no permitido', 405)
  try {
    const sb = admin()
    const who = await caller(sb, req)
    const b = (await req.json()) as Body
    const manage = who.permissions.includes('usuarios.gestionar')

    if (b.action === 'grant') {
      if (!Array.isArray(b.op_ids) || b.op_ids.length === 0 || b.op_ids.length > 100) return fail('Lista de operaciones inválida')
      for (const id of b.op_ids) {
        const { error } = await sb.rpc('admin_grant_privileged', { p_op_id: String(id), p_author: who.profileId, p_granted_by: who.authId })
        if (error) return fail(error.message, 409)
      }
      return json({ granted: b.op_ids.length })
    }

    if (b.action === 'account') {
      if (!manage && b.profile_id !== who.profileId) return fail('Solo puede cambiar su propia contraseña', 403)
      if ((b.password ?? '').length < 8 || !(b.username ?? '').trim()) return fail('Datos incompletos')
      const { data: p } = await sb.from('profiles').select('id, username, active, deleted_at').eq('id', b.profile_id).maybeSingle()
      if (!p || p.deleted_at || !p.active) return fail('El perfil no existe en la nube o está desactivado (sincronice primero)', 404)
      if (String(p.username).toLowerCase() !== b.username.trim().toLowerCase()) return fail('El usuario no coincide con el perfil', 409)
      const id = await upsertUser(sb, personEmail(b.username), b.password, { kind: 'person', profile_id: b.profile_id })
      const { error } = await sb.rpc('admin_link_profile', { p_profile: b.profile_id, p_auth: id })
      if (error) return fail(error.message, 409)
      return json({ auth_user_id: id })
    }

    if (b.action === 'disable') {
      if (!manage) return fail('Sin permiso', 403)
      const { data: p } = await sb.from('profiles').select('auth_user_id').eq('id', b.profile_id).maybeSingle()
      if (p?.auth_user_id) {
        const { error } = await sb.auth.admin.updateUserById(String(p.auth_user_id), { ban_duration: '876000h' })
        if (error) return fail(error.message, 409)
      }
      return json({ disabled: true })
    }

    if (b.action === 'enable') {
      if (!manage) return fail('Sin permiso', 403)
      const { data: p } = await sb.from('profiles').select('auth_user_id, active, deleted_at').eq('id', b.profile_id).maybeSingle()
      if (!p || p.deleted_at || !p.active) return fail('El perfil no está activo en la nube (sincronice primero)', 409)
      if (p.auth_user_id) {
        const { error } = await sb.auth.admin.updateUserById(String(p.auth_user_id), { ban_duration: 'none' })
        if (error) return fail(error.message, 409)
      }
      return json({ enabled: true })
    }

    return fail('Acción desconocida')
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Error inesperado', 403)
  }
})
