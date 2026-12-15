import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupDocument } from '../../src/main/domains/doclookup/service'
import { docLookupConfigInputSchema, docLookupInputSchema, type DocLookupInput } from '../../src/shared/doclookup'
import { AppError, type ErrorCode } from '../../src/shared/errors'
import { customerInputSchema } from '../../src/shared/sales'

type FetchFn = NonNullable<Parameters<typeof lookupDocument>[2]>
const TOKEN = 'token-falso-para-tests-unitarios'
const DNI: DocLookupInput = { docType: 'DNI', docNumber: '00000001' }
const RUC: DocLookupInput = { docType: 'RUC', docNumber: '20131312955' }

// Formatos reales de apiperu.dev; cada prueba construye su propia respuesta.
const dniData = {
  numero: '00000001', nombre_completo: 'BARDALES AHUANARI, RENE',
  nombres: 'RENE', apellido_paterno: 'BARDALES', apellido_materno: 'AHUANARI',
  codigo_verificacion: 4, direccion: '', direccion_completa: '',
  ubigeo_reniec: '', ubigeo_sunat: '', ubigeo: [null, null, null]
}
const rucData = {
  direccion: 'AV. X NRO. 1', direccion_completa: 'AV. X NRO. 1, LIMA - LIMA - LIMA',
  ruc: '20131312955', nombre_o_razon_social: 'SUPERINTENDENCIA ...',
  estado: 'ACTIVO', condicion: 'HABIDO'
}

function fakeFetch(body: unknown, status = 200) {
  return vi.fn<FetchFn>().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn<() => Promise<unknown>>().mockResolvedValue(body)
  })
}

async function expectAppError(promise: Promise<unknown>, code: ErrorCode) {
  await expect(promise).rejects.toBeInstanceOf(AppError)
  await expect(promise).rejects.toMatchObject({ code })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('lookupDocument: peticiones y resultados', () => {
  it.each([null, ''])('sin token (%j) falla sin consultar fetch', async token => {
    const fetchFn = fakeFetch({ success: true, data: dniData })
    await expectAppError(lookupDocument(DNI, token, fetchFn), 'SIN_CONFIGURAR')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it.each([
    { input: DNI, data: dniData, url: 'https://apiperu.dev/api/dni/00000001' },
    { input: RUC, data: rucData, url: 'https://apiperu.dev/api/ruc/20131312955' }
  ])('envia URL, Bearer y Accept correctos para $input.docType', async ({ input, data, url }) => {
    const fetchFn = fakeFetch({ success: true, data })
    await lookupDocument(input, TOKEN, fetchFn)
    expect(fetchFn).toHaveBeenCalledExactlyOnceWith(url, {
      headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' },
      signal: expect.any(AbortSignal)
    })
  })

  it('arma el nombre del DNI en orden y convierte direccion vacia a null', async () => {
    const fetchFn = fakeFetch({ success: true, data: dniData })
    await expect(lookupDocument(DNI, TOKEN, fetchFn)).resolves.toEqual({
      ...DNI, name: 'RENE BARDALES AHUANARI', address: null, status: null, condition: null
    })
  })

  it.each([
    { nombres: undefined },
    { nombres: '   ' },
    { apellido_paterno: undefined, apellido_materno: undefined },
    { nombres: undefined, apellido_paterno: undefined, apellido_materno: undefined }
  ])('usa nombre_completo si faltan partes necesarias: %j', async missing => {
    const fetchFn = fakeFetch({ success: true, data: { ...dniData, ...missing } })
    await expect(lookupDocument(DNI, TOKEN, fetchFn)).resolves.toMatchObject({
      name: 'BARDALES AHUANARI, RENE'
    })
  })

  it('obtiene razon social, direccion completa, estado y condicion del RUC', async () => {
    const fetchFn = fakeFetch({ success: true, data: rucData })
    await expect(lookupDocument(RUC, TOKEN, fetchFn)).resolves.toEqual({
      ...RUC, name: 'SUPERINTENDENCIA ...', address: 'AV. X NRO. 1, LIMA - LIMA - LIMA',
      status: 'ACTIVO', condition: 'HABIDO'
    })
  })

  it.each([undefined, null, '', ' \t\n '])('usa direccion si direccion_completa es %j', async fullAddress => {
    const fetchFn = fakeFetch({ success: true, data: { ...rucData, direccion_completa: fullAddress } })
    await expect(lookupDocument(RUC, TOKEN, fetchFn)).resolves.toMatchObject({ address: 'AV. X NRO. 1' })
  })

  it('normaliza espacios, tabulaciones y saltos de linea en nombres del DNI', async () => {
    const fetchFn = fakeFetch({ success: true, data: {
      ...dniData, nombres: '  RENE\t  JUAN\n', apellido_paterno: ' BARDALES  ', apellido_materno: '\n AHUANARI '
    } })
    await expect(lookupDocument(DNI, TOKEN, fetchFn)).resolves.toMatchObject({ name: 'RENE JUAN BARDALES AHUANARI' })
  })

  it('normaliza tambien nombre_completo y los textos del RUC', async () => {
    const dniFetch = fakeFetch({ success: true, data: {
      ...dniData, nombres: null, nombre_completo: '  BARDALES   AHUANARI,\n RENE  '
    } })
    await expect(lookupDocument(DNI, TOKEN, dniFetch)).resolves.toMatchObject({ name: 'BARDALES AHUANARI, RENE' })
    const rucFetch = fakeFetch({ success: true, data: {
      ...rucData, nombre_o_razon_social: '  FARMACIA   SALUD\n SAC ',
      direccion_completa: '  AV.\t X   1 ', estado: ' ACTIVO  ', condicion: '\n HABIDO '
    } })
    await expect(lookupDocument(RUC, TOKEN, rucFetch)).resolves.toMatchObject({
      name: 'FARMACIA SALUD SAC', address: 'AV. X 1', status: 'ACTIVO', condition: 'HABIDO'
    })
  })

  it('recorta nombres a 120 y cada apellido a 60, y el nombre armado al tope de 200 del formulario', async () => {
    const fetchFn = fakeFetch({ success: true, data: {
      ...dniData, nombres: 'N'.repeat(121), apellido_paterno: 'P'.repeat(61), apellido_materno: 'M'.repeat(61)
    } })
    const r = await lookupDocument(DNI, TOKEN, fetchFn)
    expect(r.name).toBe(`${'N'.repeat(120)} ${'P'.repeat(60)} ${'M'.repeat(60)}`.slice(0, 200))
    expect(customerInputSchema.safeParse({ docType: 'DNI', docNumber: DNI.docNumber, name: r.name, address: null, phone: null, email: null }).success).toBe(true)
  })

  it('recorta nombre_completo a 200 caracteres', async () => {
    const fetchFn = fakeFetch({ success: true, data: {
      ...dniData, nombres: null, nombre_completo: 'C'.repeat(201)
    } })
    await expect(lookupDocument(DNI, TOKEN, fetchFn)).resolves.toMatchObject({ name: 'C'.repeat(200) })
  })

  it.each(['direccion_completa', 'direccion'] as const)('recorta razon social a 200, %s a 250 y estado/condicion a 40', async addressField => {
    const fetchFn = fakeFetch({ success: true, data: {
      ...rucData, nombre_o_razon_social: 'R'.repeat(201), direccion_completa: '',
      [addressField]: 'D'.repeat(251), estado: 'E'.repeat(41), condicion: 'C'.repeat(41)
    } })
    await expect(lookupDocument(RUC, TOKEN, fetchFn)).resolves.toMatchObject({
      name: 'R'.repeat(200), address: 'D'.repeat(250), status: 'E'.repeat(40), condition: 'C'.repeat(40)
    })
  })
})

describe('lookupDocument: errores del proveedor', () => {
  it.each([401, 403])('HTTP %i indica token sin configurar', async status => {
    const fetchFn = fakeFetch({ success: false, message: 'No autorizado. Token inválido o no enviado.' }, status)
    await expectAppError(lookupDocument(DNI, TOKEN, fetchFn), 'SIN_CONFIGURAR')
  })

  it('HTTP 429 indica limite de consultas', async () => {
    await expectAppError(lookupDocument(DNI, TOKEN, fakeFetch({ success: false }, 429)), 'REGLA_NEGOCIO')
  })

  it.each([
    { label: 'HTTP 404 incluso con datos', status: 404, body: { success: true, data: dniData } },
    { label: 'success false incluso con datos', status: 200, body: { success: false, data: dniData } },
    { label: 'data ausente', status: 200, body: { success: true } },
    { label: 'data null', status: 200, body: { success: true, data: null } },
    { label: 'body null', status: 200, body: null },
    { label: 'success ausente', status: 200, body: { data: dniData } },
    { label: 'HTTP 500', status: 500, body: { success: true, data: dniData } }
  ])('$label produce NO_ENCONTRADO', async ({ status, body }) => {
    await expectAppError(lookupDocument(DNI, TOKEN, fakeFetch(body, status)), 'NO_ENCONTRADO')
  })

  it.each([
    new TypeError('Failed to fetch'),
    Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
  ])('fetch que rechaza con $name produce SIN_CONEXION', async error => {
    const fetchFn = vi.fn<FetchFn>().mockRejectedValue(error)
    await expectAppError(lookupDocument(DNI, TOKEN, fetchFn), 'SIN_CONEXION')
  })

  it.each([
    { status: 200, code: 'NO_ENCONTRADO' },
    { status: 401, code: 'SIN_CONFIGURAR' },
    { status: 403, code: 'SIN_CONFIGURAR' },
    { status: 429, code: 'REGLA_NEGOCIO' }
  ] as const)('json() que falla con HTTP $status produce $code', async ({ status, code }) => {
    const fetchFn = vi.fn<FetchFn>().mockResolvedValue({
      ok: status === 200, status, json: vi.fn().mockRejectedValue(new SyntaxError('Invalid JSON'))
    })
    await expectAppError(lookupDocument(DNI, TOKEN, fetchFn), code)
  })

  it.each([
    { input: DNI, data: { ...dniData, numero: '00000002' } },
    { input: RUC, data: { ...rucData, ruc: '20100070970' } }
  ])('rechaza numero distinto al $input.docType consultado', async ({ input, data }) => {
    await expectAppError(lookupDocument(input, TOKEN, fakeFetch({ success: true, data })), 'NO_ENCONTRADO')
  })

  it.each(['', ' ', 'A', null, 123])('rechaza razon social inutilizable: %j', async name => {
    const fetchFn = fakeFetch({ success: true, data: { ...rucData, nombre_o_razon_social: name } })
    await expectAppError(lookupDocument(RUC, TOKEN, fetchFn), 'NO_ENCONTRADO')
  })
})

describe('lookupDocument: timeout', () => {
  it('aborta a los 8 segundos y termina en SIN_CONEXION', async () => {
    vi.useFakeTimers()
    const onAbort = vi.fn()
    const fetchFn = vi.fn<FetchFn>((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        onAbort()
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      }, { once: true })
    }))
    // Registrar el manejador antes de avanzar evita rechazos sin manejar.
    const assertion = expectAppError(lookupDocument(DNI, TOKEN, fetchFn), 'SIN_CONEXION')
    await vi.advanceTimersByTimeAsync(7_999)
    expect(onAbort).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retira el temporizador cuando la consulta termina antes del timeout', async () => {
    vi.useFakeTimers()
    const fetchFn = fakeFetch({ success: true, data: dniData })
    await lookupDocument(DNI, TOKEN, fetchFn)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(fetchFn.mock.calls[0]?.[1].signal.aborted).toBe(false)
  })
})

describe('docLookupInputSchema', () => {
  it.each([DNI, RUC])('acepta $docType valido y conserva el numero', input => {
    expect(docLookupInputSchema.parse(input)).toEqual(input)
  })

  it('recorta espacios alrededor del numero', () => {
    expect(docLookupInputSchema.parse({ ...DNI, docNumber: ' 00000001 ' })).toEqual(DNI)
  })

  it.each([
    { docType: 'RUC', docNumber: '20131312954' },
    { docType: 'DNI', docNumber: '0000001' },
    { docType: 'DNI', docNumber: '000000001' },
    { docType: 'DNI', docNumber: '0000000A' },
    { docType: 'RUC', docNumber: '2013131295A' },
    { docType: 'DNI', docNumber: 'abcdefgh' },
    { docType: 'CE', docNumber: '00000001' }
  ])('rechaza documento invalido: %j', input => {
    expect(docLookupInputSchema.safeParse(input).success).toBe(false)
  })
})

describe('docLookupConfigInputSchema', () => {
  it('acepta null para borrar el token', () => {
    expect(docLookupConfigInputSchema.parse({ token: null })).toEqual({ token: null })
  })

  it.each([20, 200])('acepta token de %i caracteres', length => {
    const token = 'T'.repeat(length)
    expect(docLookupConfigInputSchema.parse({ token })).toEqual({ token })
  })

  it.each(['', 'corto', 'T'.repeat(19), 'T'.repeat(201), ' '.repeat(20), ` ${'T'.repeat(19)} `])('rechaza token fuera de limites: %j', token => {
    expect(docLookupConfigInputSchema.safeParse({ token }).success).toBe(false)
  })

  it('recorta espacios alrededor del token', () => {
    expect(docLookupConfigInputSchema.parse({ token: `  ${TOKEN}\n` })).toEqual({ token: TOKEN })
  })
})
