import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeAudit } from '../../src/main/services/audit'
import { listAudit } from '../../src/main/domains/audit/service'
import { AT, authDb } from './helpers/auth-db'

describe('auditoría: privacidad, inmutabilidad y consulta', () => {
  let fixture: Awaited<ReturnType<typeof authDb>>
  beforeEach(async () => { fixture = await authDb() })
  afterEach(() => fixture.close())
  const db = () => fixture.db
  const record = (action: string, at = AT, extra: Partial<Parameters<typeof writeAudit>[1]> = {}) =>
    writeAudit(db(), { userId: 'owner', action, entity: 'profiles', at, ...extra })

  it('writeAudit oculta hash en cualquier posición, password, pin, token y secret, también anidados y en arrays', () => {
    const sensitive = {
      hash: 'HASH1', pin_hash: 'HASH2', payloadHashValue: 'HASH3', PASSWORD: 'CLAVE1', passwordConfirmation: 'CLAVE2',
      pin: '5839', access_token: 'TOKEN1', clientSecret: 'SECRET1',
      nested: { PIN: '6972', children: [{ password: 'CLAVE3', token: 'TOKEN2', nombre: 'visible' }] },
      name: 'visible', hasPin: true, qty: 4
    }
    record('prueba.privacidad', AT, { before: sensitive, after: [sensitive] })
    const row = db().$client.prepare('SELECT before, after FROM audit_log').get() as { before: string; after: string }
    const expected = {
      hash: '[oculto]', pin_hash: '[oculto]', payloadHashValue: '[oculto]', PASSWORD: '[oculto]', passwordConfirmation: '[oculto]',
      pin: '[oculto]', access_token: '[oculto]', clientSecret: '[oculto]',
      nested: { PIN: '[oculto]', children: [{ password: '[oculto]', token: '[oculto]', nombre: 'visible' }] },
      name: 'visible', hasPin: true, qty: 4
    }
    expect(JSON.parse(row.before)).toEqual(expected)
    expect(JSON.parse(row.after)).toEqual([expected])
    expect(sensitive.pin).toBe('5839') // Sanitizar no debe mutar el objeto del llamador.
  })

  // BUG: CRÍTICO. Debe ocultar currentPin/supervisor_pin; quedan PIN de autorización en texto plano en una tabla consultable.
  it('writeAudit oculta valores de PIN con nombres compuestos que identifican credenciales', () => {
    record('prueba.pin', AT, { after: { currentPin: '5839', supervisor_pin: '6972', hasPin: true } })
    const row = db().$client.prepare('SELECT after FROM audit_log').get() as { after: string }
    expect(JSON.parse(row.after)).toEqual({ currentPin: '[oculto]', supervisor_pin: '[oculto]', hasPin: true })
  })

  it('writeAudit conserva identidad, contexto local, fecha y valores públicos consultables', () => {
    record('usuario.editar', AT, { entityId: 'cashier', before: { active: true }, after: { active: false } })
    expect(db().$client.prepare('SELECT branch_id, terminal_id, user_id, occurred_at, machine_name FROM audit_log').get())
      .toMatchObject({ branch_id: 'branch', terminal_id: 'terminal', user_id: 'owner', occurred_at: AT, machine_name: expect.any(String) })
    expect(listAudit(db(), { limit: 10, offset: 0 })).toMatchObject({ total: 1, rows: [{
      userName: 'Nombre owner', action: 'usuario.editar', entity: 'profiles', entityId: 'cashier',
      occurredAt: AT, before: { active: true }, after: { active: false }
    }] })
  })

  it.each([
    "UPDATE audit_log SET action = 'alterada'",
    "UPDATE audit_log SET after = '{}', synced_at = '2030-01-01', updated_at = '2030-01-01'",
    "UPDATE audit_log SET occurred_at = '2030-01-01'",
    'DELETE FROM audit_log'
  ])('audit_log rechaza mutación y conserva la fila: %s', (sql) => {
    record('original')
    const before = db().$client.prepare('SELECT * FROM audit_log').all()
    expect(() => db().$client.prepare(sql).run()).toThrow(/solo inserción/)
    expect(db().$client.prepare('SELECT * FROM audit_log').all()).toEqual(before)
  })

  it('INSERT OR REPLACE tampoco puede reescribir la auditoría', () => {
    record('original')
    const row = db().$client.prepare('SELECT * FROM audit_log').get() as Record<string, unknown>
    const columns = Object.keys(row)
    expect(() => db().$client.prepare(`INSERT OR REPLACE INTO audit_log (${columns.map((c) => `"${c}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
      .run(...columns.map((c) => c === 'action' ? 'alterada' : row[c]))).toThrow(/solo inserción/)
    expect(db().$client.prepare('SELECT * FROM audit_log').get()).toEqual(row)
  })

  it('pagina en orden descendente, total independiente del limit y sin repetir filas con la misma fecha', () => {
    record('primero', '2026-11-13T10:00:00.000Z')
    record('segundo', AT)
    record('tercero', AT)
    record('último', '2026-11-13T20:00:00.000Z')
    const first = listAudit(db(), { limit: 2, offset: 0 })
    const second = listAudit(db(), { limit: 2, offset: 2 })
    expect(first.total).toBe(4)
    expect(second.total).toBe(4)
    expect(first.rows).toHaveLength(2)
    expect(second.rows).toHaveLength(2)
    const all = [...first.rows, ...second.rows]
    expect(new Set(all.map((r) => r.id)).size).toBe(4)
    expect(all.map((r) => r.action).sort()).toEqual(['primero', 'segundo', 'tercero', 'último'].sort())
    expect(all[0]?.action).toBe('último')
    expect(all[3]?.action).toBe('primero')
    expect(all.slice(1, 3).map((r) => r.id)).toEqual(all.slice(1, 3).map((r) => r.id).sort().reverse())
    expect(listAudit(db(), { limit: 2, offset: 99 })).toEqual({ total: 4, rows: [] })
  })

  it.each([
    { needle: '%', literal: 'precio%especial', decoy: 'precioXespecial' },
    { needle: '_', literal: 'precio_especial', decoy: 'precioXespecial' },
    { needle: '\\', literal: 'ruta\\local', decoy: 'rutalocal' }
  ])('busca $needle como carácter literal y mantiene el total filtrado', ({ needle, literal, decoy }) => {
    record(literal)
    record(decoy)
    const result = listAudit(db(), { search: needle, limit: 1, offset: 0 })
    expect(result.total).toBe(1)
    expect(result.rows.map((r) => r.action)).toEqual([literal])
    expect(listAudit(db(), { search: needle, limit: 1, offset: 1 })).toEqual({ total: 1, rows: [] })
  })

  it('busca por acción, entidad, nombre y usuario', () => {
    record('accion.unica', AT, { entity: 'entidad_unica' })
    record('otro.evento', AT, { userId: 'cashier', entity: 'otro' })
    for (const search of ['accion.unica', 'entidad_unica', 'Nombre owner', 'owner']) {
      expect(listAudit(db(), { search, limit: 10, offset: 0 }).rows.map((r) => r.action)).toEqual(['accion.unica'])
    }
  })

  it('rango inclusivo de Lima incluye las 23:30 de X aunque UTC ya sea X+1', () => {
    record('antes', '2026-11-13T04:59:59.999Z')
    record('medianoche.X', '2026-11-13T05:00:00.000Z')
    record('23:30.X', '2026-11-14T04:30:00.000Z')
    record('medianoche.siguiente', '2026-11-14T05:00:00.000Z')
    const result = listAudit(db(), { from: '2026-11-13', to: '2026-11-13', limit: 10, offset: 0 })
    expect(result.total).toBe(2)
    expect(result.rows.map((r) => r.action)).toEqual(['23:30.X', 'medianoche.X'])
    expect(listAudit(db(), { from: '2026-11-14', to: '2026-11-14', limit: 10, offset: 0 }).rows.map((r) => r.action))
      .toEqual(['medianoche.siguiente'])
  })

  it('acepta límites de fecha independientes y combina búsqueda, fecha y paginación', () => {
    record('objetivo.antes', '2026-11-13T04:59:59.999Z')
    record('objetivo.hoy', AT)
    record('otro.hoy', AT)
    record('objetivo.después', '2026-11-14T05:00:00.000Z')
    expect(listAudit(db(), { from: '2026-11-13', limit: 10, offset: 0 }).total).toBe(3)
    expect(listAudit(db(), { to: '2026-11-13', limit: 10, offset: 0 }).total).toBe(3)
    expect(listAudit(db(), { search: 'objetivo', from: '2026-11-13', to: '2026-11-13', limit: 1, offset: 0 }).rows.map((r) => r.action))
      .toEqual(['objetivo.hoy'])
  })
})
