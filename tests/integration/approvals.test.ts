import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  approvalPayloadHash, consumeApproval, listApprovers, pendingReviews, requestApproval, reviewApproval,
  type ConsumeInput
} from '../../src/main/domains/auth/approvals'
import { APPROVAL_TTL_MINUTES } from '../../src/shared/auth'
import { setMeta } from '../../src/main/services/settings'
import { authDb, AT, NOW, PIN, session } from './helpers/auth-db'

describe('aprobaciones con PIN: permisos, contenido, consumo y revisión', () => {
  let fixture: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { fixture = await authDb() })
  afterEach(() => fixture.close())
  const db = () => fixture.db
  const payload = { saleId: 'venta-1', reason: 'Error de registro', lines: [{ id: 'item', qty: 2 }] }
  const grant = () => requestApproval(db(), session('cashier'), {
    action: 'venta.anular', payload, approverId: 'supervisor', pin: PIN
  }, NOW)
  const input = (approvalId: string): ConsumeInput => ({
    approvalId, action: 'venta.anular', payload, requestedBy: 'cashier', consumedRef: 'anulacion-1'
  })
  const stored = (id: string) => db().$client.prepare('SELECT * FROM approvals WHERE id = ?').get(id)

  it('listApprovers solo muestra usuarios activos con permiso y PIN', () => {
    expect(listApprovers(db(), 'venta.anular').map((u) => u.id)).toEqual(['owner', 'supervisor'])
    db().$client.prepare("UPDATE profiles SET pin_hash = NULL WHERE id = 'owner'").run()
    expect(listApprovers(db(), 'venta.anular').map((u) => u.id)).toEqual(['supervisor'])
    db().$client.prepare("UPDATE profiles SET active = 0 WHERE id = 'supervisor'").run()
    expect(listApprovers(db(), 'venta.anular')).toEqual([])
  })

  it('excluye perfiles y permisos borrados lógicamente', () => {
    db().$client.prepare("UPDATE profiles SET deleted_at = ? WHERE id = 'owner'").run(AT)
    db().$client.prepare("UPDATE role_permissions SET deleted_at = ? WHERE role_id = 'role-supervisor' AND permission = 'ventas.anular'").run(AT)
    expect(listApprovers(db(), 'venta.anular')).toEqual([])
  })

  // BUG: IMPORTANTE. Debe excluir roles con deleted_at; ofrece supervisores que requestApproval luego rechaza.
  it('no ofrece aprobadores cuyo rol fue borrado lógicamente', () => {
    db().$client.prepare("UPDATE roles SET deleted_at = ? WHERE id = 'role-supervisor'").run(AT)
    expect(listApprovers(db(), 'venta.anular').map((u) => u.id)).toEqual(['owner'])
  })

  it.each([
    ['inexistente', PIN, 'NO_ENCONTRADO'],
    ['cashier', PIN, 'SIN_PERMISO'],
    ['supervisor', '9999', 'PIN_INCORRECTO']
  ] as const)('requestApproval rechaza %s/%s sin insertar aprobación', async (approverId, pin, code) => {
    await expect(requestApproval(db(), session('cashier'), { action: 'venta.anular', payload, approverId, pin }, NOW))
      .rejects.toMatchObject({ code })
    expect(db().$client.prepare('SELECT COUNT(*) n FROM approvals').get()).toEqual({ n: 0 })
  })

  it.each([false, true])('sin/con nube (%s) persiste estado, método y solicitante correctos', async (cloud) => {
    if (cloud) setMeta(db(), 'cloud_mode', '1')
    const granted = await grant()
    expect(granted).toMatchObject({ status: cloud ? 'offline_sin_verificar' : 'verificada', approverName: 'Nombre supervisor' })
    expect(stored(granted.approvalId)).toMatchObject({
      method: cloud ? 'pin_offline' : 'pin_local', status: granted.status, approver_id: 'supervisor', requested_by: 'cashier',
      terminal_id: 'terminal', branch_id: 'branch', approved_at: AT, consumed_at: null
    })
    expect(pendingReviews(db(), 'branch', 'owner').map((r) => r.id)).toEqual(cloud ? [granted.approvalId] : [])
    expect(consumeApproval(db(), input(granted.approvalId), NOW + 1)).toEqual({ approverId: 'supervisor', status: granted.status })
  })

  it('regresión: venta de controlado solo la aprueba un Q.F. con CQFP', async () => {
    const add = db().$client.prepare("INSERT INTO role_permissions (id, role_id, permission, created_at, updated_at) VALUES (?, ?, 'ventas.controlados_aprobar', ?, ?)")
    add.run('rp-sup-ctrl', 'role-supervisor', AT, AT)
    // owner (admin) ya tiene todos los permisos pero no tiene CQFP.
    expect(listApprovers(db(), 'venta.controlado')).toEqual([])
    await expect(requestApproval(db(), session('cashier'), { action: 'venta.controlado', payload, approverId: 'owner', pin: PIN }, NOW))
      .rejects.toMatchObject({ code: 'SIN_PERMISO' })
    db().$client.prepare("UPDATE profiles SET cqfp = '12345' WHERE id = 'supervisor'").run()
    expect(listApprovers(db(), 'venta.controlado').map((u) => u.id)).toEqual(['supervisor'])
    await expect(requestApproval(db(), session('cashier'), { action: 'venta.controlado', payload, approverId: 'supervisor', pin: PIN }, NOW))
      .resolves.toMatchObject({ status: 'verificada' })
  })

  it('regresión: el hash rechaza objetos no JSON (Date) en lugar de tratarlos como {}', () => {
    expect(() => approvalPayloadHash('venta.anular', { fecha: new Date('2026-01-01') })).toThrow(TypeError)
    expect(() => approvalPayloadHash('venta.anular', { m: new Map() })).toThrow(TypeError)
  })

  it('la cola no muestra al supervisor sus propias autorizaciones (regresión)', async () => {
    setMeta(db(), 'cloud_mode', '1')
    const { approvalId } = await grant()
    expect(pendingReviews(db(), 'branch', 'supervisor')).toEqual([])
    expect(pendingReviews(db(), 'branch', 'owner').map((r) => r.id)).toEqual([approvalId])
  })

  it('hash estable con claves reordenadas a todos los niveles; distingue acciones y arrays', () => {
    const a = { z: [{ b: 2, a: 1 }], a: { y: 'sí', x: 3 } }
    const b = { a: { x: 3, y: 'sí' }, z: [{ a: 1, b: 2 }] }
    expect(approvalPayloadHash('venta.anular', a)).toBe(approvalPayloadHash('venta.anular', b))
    expect(approvalPayloadHash('venta.anular', a)).not.toBe(approvalPayloadHash('caja.reabrir', a))
    expect(approvalPayloadHash('venta.anular', [1, 2])).not.toBe(approvalPayloadHash('venta.anular', [2, 1]))
  })

  it('consume una vez aun si las claves llegan en otro orden', async () => {
    const { approvalId } = await grant()
    const consume = { ...input(approvalId), payload: { lines: [{ qty: 2, id: 'item' }], reason: 'Error de registro', saleId: 'venta-1' } }
    expect(consumeApproval(db(), consume, NOW + 1)).toEqual({ approverId: 'supervisor', status: 'verificada' })
    expect(stored(approvalId)).toMatchObject({ consumed_at: new Date(NOW + 1).toISOString(), consumed_ref: 'anulacion-1' })
    expect(() => consumeApproval(db(), consume, NOW + 2)).toThrow(/ya fue usada/)
  })

  it.each([
    { patch: { action: 'caja.reabrir' as const }, message: /otra operación/ },
    { patch: { requestedBy: 'owner' }, message: /otro usuario/ },
    { patch: { payload: { ...payload, lines: [{ id: 'item', qty: 3 }] } }, message: /datos cambiaron/ }
  ])('rechaza alteración del consumo: $patch', async ({ patch, message }) => {
    const { approvalId } = await grant()
    expect(() => consumeApproval(db(), { ...input(approvalId), ...patch }, NOW + 1)).toThrow(message)
    expect(stored(approvalId)).toMatchObject({ consumed_at: null, consumed_ref: null })
    expect(() => consumeApproval(db(), input(approvalId), NOW + 1)).not.toThrow()
  })

  it('rechaza autorización inexistente', () => {
    expect(() => consumeApproval(db(), input('inexistente'), NOW)).toThrow(/no existe/)
  })

  it('permite antes del TTL y rechaza después del TTL sin consumir', async () => {
    const first = await grant()
    const second = await grant()
    expect(() => consumeApproval(db(), input(first.approvalId), NOW + APPROVAL_TTL_MINUTES * 60_000 - 1)).not.toThrow()
    expect(() => consumeApproval(db(), input(second.approvalId), NOW + APPROVAL_TTL_MINUTES * 60_000 + 1)).toThrow(/venció/)
    expect(stored(second.approvalId)).toMatchObject({ consumed_at: null })
  })

  it('no consume una aprobación rechazada en revisión', async () => {
    setMeta(db(), 'cloud_mode', '1')
    const { approvalId } = await grant()
    reviewApproval(db(), session(), approvalId, 'rechazada', 'No corresponde')
    expect(() => consumeApproval(db(), input(approvalId), NOW + 1)).toThrow(/rechazada/)
    expect(stored(approvalId)).toMatchObject({ consumed_at: null })
  })

  // BUG: CRÍTICO. Una autorización borrada debe ser inválida; hoy permite ejecutar la operación protegida.
  it('no consume una aprobación borrada lógicamente', async () => {
    const { approvalId } = await grant()
    db().$client.prepare('UPDATE approvals SET deleted_at = ? WHERE id = ?').run(AT, approvalId)
    expect(() => consumeApproval(db(), input(approvalId), NOW + 1)).toThrow()
  })

  // BUG: IMPORTANTE. El hash debe distinguir un array vacío de otro con longitud 1; permite cambiar contenido aprobado.
  it('el hash no permite sustituir un array disperso aprobado por un array vacío', async () => {
    const { approvalId } = await requestApproval(db(), session('cashier'), {
      action: 'venta.anular', payload: { lines: Array(1) }, approverId: 'supervisor', pin: PIN
    }, NOW)
    expect(() => consumeApproval(db(), { ...input(approvalId), payload: { lines: [] } }, NOW + 1)).toThrow(/datos cambiaron/)
  })

  it('el consumo se revierte si falla la operación dentro de la transacción', async () => {
    const { approvalId } = await grant()
    expect(() => db().$client.transaction(() => {
      consumeApproval(db(), input(approvalId), NOW + 1)
      throw new Error('Operación cancelada')
    })()).toThrow('Operación cancelada')
    expect(stored(approvalId)).toMatchObject({ consumed_at: null, consumed_ref: null })
    expect(() => consumeApproval(db(), input(approvalId), NOW + 2)).not.toThrow()
  })

  it('quien aprobó no puede revisar su propia aprobación', async () => {
    setMeta(db(), 'cloud_mode', '1')
    const { approvalId } = await grant()
    expect(() => reviewApproval(db(), session('supervisor'), approvalId, 'revisada', 'Conforme')).toThrow(/Otra persona/)
    expect(stored(approvalId)).toMatchObject({ status: 'offline_sin_verificar', reviewed_by: null })
  })

  it.each(['revisada', 'rechazada'] as const)('otra persona revisa offline a %s una sola vez', async (decision) => {
    setMeta(db(), 'cloud_mode', '1')
    const { approvalId } = await grant()
    reviewApproval(db(), session(), approvalId, decision, 'Documentación revisada')
    expect(stored(approvalId)).toMatchObject({ status: decision, reviewed_by: 'owner', review_notes: 'Documentación revisada', reviewed_at: expect.any(String) })
    expect(pendingReviews(db(), 'branch', 'owner')).toEqual([])
    expect(() => reviewApproval(db(), session(), approvalId, 'revisada', 'Segundo intento')).toThrow(/ya fue revisada/)
  })

  it('no revisa una aprobación local verificada ni una inexistente', async () => {
    const { approvalId } = await grant()
    expect(() => reviewApproval(db(), session(), approvalId, 'revisada', 'Conforme')).toThrow(/ya fue revisada/)
    expect(() => reviewApproval(db(), session(), 'inexistente', 'revisada', 'Conforme')).toThrow(/no existe/)
  })
})
