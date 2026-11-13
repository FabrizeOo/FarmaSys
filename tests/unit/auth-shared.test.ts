import { describe, expect, it } from 'vitest'
import { canonicalJson, pinSchema } from '../../src/shared/auth'

describe('PIN de supervisor', () => {
  it.each(['1111', '0000', '99999', '222222', '1234', '4321', '0123', '987654', '', '123', '1234567', '58a9', ' 5839', '5839 '])
    ('rechaza PIN trivial o formato inválido %j', (pin) => {
      expect(pinSchema.safeParse(pin).success).toBe(false)
    })

  const sequences = ['0123456789', '9876543210'].flatMap((digits) =>
    [4, 5, 6].flatMap((length) => Array.from({ length: digits.length - length + 1 }, (_, start) => digits.slice(start, start + length))))
  it.each([...new Set(sequences)])('rechaza subsecuencia consecutiva %s', (pin) => {
    expect(pinSchema.safeParse(pin).success).toBe(false)
  })

  it.each(['5839', '6972', '58390', '583902', '0019', '9898'])('acepta PIN no trivial %s', (pin) => {
    expect(pinSchema.parse(pin)).toBe(pin)
  })
})

describe('JSON canónico para vincular aprobaciones al contenido', () => {
  it('ordena claves en cada nivel sin alterar el objeto original', () => {
    const value = { z: [{ b: 2, a: 1 }], a: { y: true, x: null } }
    expect(canonicalJson(value)).toBe('{"a":{"x":null,"y":true},"z":[{"a":1,"b":2}]}')
    expect(canonicalJson(value)).toBe(canonicalJson({ a: { x: null, y: true }, z: [{ a: 1, b: 2 }] }))
    expect(Object.keys(value)).toEqual(['z', 'a'])
  })

  it('preserva el orden y las repeticiones de arrays', () => {
    expect(canonicalJson([2, 1, 2])).toBe('[2,1,2]')
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]))
  })

  it('escapa strings y distingue tipos, claves y valores', () => {
    const value = { 'a"\\': 'línea\n"texto"', value: '1' }
    expect(JSON.parse(canonicalJson(value))).toEqual(value)
    expect(canonicalJson({ value: 1 })).not.toBe(canonicalJson({ value: '1' }))
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ b: 1 }))
    expect(canonicalJson({ a: null })).not.toBe(canonicalJson({}))
  })

  it('omite undefined de objetos y lo representa como null en arrays', () => {
    expect(canonicalJson({ b: undefined, a: 1 })).toBe('{"a":1}')
    expect(canonicalJson([undefined, null])).toBe('[null,null]')
  })

  it.each([NaN, Infinity, -Infinity])('rechaza número no finito %s incluso anidado', (value) => {
    expect(() => canonicalJson({ nested: [value] })).toThrow(/no finito/)
  })

  // BUG: IMPORTANTE. Debe representar huecos como null (JSON); Array(1) produce [] y colisiona con otro contenido al autorizar.
  it('preserva la longitud de arrays dispersos y no los confunde con arrays vacíos', () => {
    expect(canonicalJson(Array(1))).toBe('[null]')
    expect(canonicalJson(Array(1))).not.toBe(canonicalJson([]))
  })
})
