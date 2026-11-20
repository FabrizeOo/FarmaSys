// Crea la organización (una sola vez) desde la PC que ya trabaja sola, con un código de un solo uso
// guardado como secreto de esta función (BOOTSTRAP_CODE). Reanudable: repetir con los mismos datos no duplica nada.
import { admin, fail, json, personEmail, randomPassword, safeEqual, terminalEmail, upsertUser } from '../_shared/common.ts'

interface Body {
  code: string
  ruc: string
  name: string
  owner: { profile_id: string; username: string; password: string }
  terminal: { id: string; name: string; fingerprint: string | null; branch_id: string }
  series: { doc_type: string; series: string }[]
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail('Método no permitido', 405)
  const expected = Deno.env.get('BOOTSTRAP_CODE') ?? ''
  if (expected.length < 12) return fail('El código de arranque no está configurado en Supabase', 500)
  let b: Body
  try {
    b = (await req.json()) as Body
  } catch {
    return fail('Solicitud inválida')
  }
  if (!b?.code || !safeEqual(b.code.trim(), expected)) return fail('Código de arranque incorrecto', 403)
  if (!/^\d{11}$/.test(b.ruc ?? '') || !b.owner?.profile_id || !b.owner?.username || (b.owner?.password ?? '').length < 8) {
    return fail('Datos incompletos')
  }
  if (!b.terminal?.id || !b.terminal?.branch_id || !Array.isArray(b.series)) return fail('Datos de la PC incompletos')
  try {
    const sb = admin()
    // ANTES de tocar cuentas: el código solo sirve para crear la organización o reanudar ESA misma creación.
    const { data: state, error: e0 } = await sb.rpc('admin_org_state')
    if (e0) return fail(e0.message, 500)
    const org = state as { status: string; owner_profile_id: string; bootstrap_terminal_id: string } | null
    if (org && (org.status === 'activa' || org.owner_profile_id !== b.owner.profile_id || org.bootstrap_terminal_id !== b.terminal.id)) {
      return fail('La organización ya fue creada; para agregar una PC use "Unirse a una farmacia existente"', 409)
    }
    const ownerAuth = await upsertUser(sb, personEmail(b.owner.username), b.owner.password, { kind: 'person', profile_id: b.owner.profile_id })
    const password = randomPassword()
    const terminalAuth = await upsertUser(sb, terminalEmail(b.terminal.id), password, {
      kind: 'terminal', terminal_id: b.terminal.id, branch_id: b.terminal.branch_id
    })
    const { error } = await sb.rpc('admin_bootstrap_org', {
      p_ruc: b.ruc, p_name: b.name, p_owner_auth: ownerAuth, p_owner_profile: b.owner.profile_id,
      p_terminal_id: b.terminal.id, p_terminal_auth: terminalAuth, p_branch_id: b.terminal.branch_id,
      p_terminal_name: b.terminal.name, p_fingerprint: b.terminal.fingerprint, p_series: b.series
    })
    if (error) return fail(error.message, 409)
    return json({ terminal_email: terminalEmail(b.terminal.id), terminal_password: password })
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Error inesperado', 500)
  }
})
