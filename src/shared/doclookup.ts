import { z } from 'zod'
import { isValidDni, isValidRuc } from './validators'

/** Consulta de DNI (RENIEC) y RUC (SUNAT) por internet para autocompletar los datos del cliente. */
export const docLookupInputSchema = z
  .object({
    docType: z.enum(['DNI', 'RUC']),
    docNumber: z.string().trim()
  })
  .refine((v) => (v.docType === 'DNI' ? isValidDni(v.docNumber) : isValidRuc(v.docNumber)), {
    message: 'Número de documento inválido',
    path: ['docNumber']
  })
export type DocLookupInput = z.infer<typeof docLookupInputSchema>

export interface DocLookupResult {
  docType: 'DNI' | 'RUC'
  docNumber: string
  /** Nombre completo (DNI) o razón social (RUC). */
  name: string
  address: string | null
  /** Solo RUC: estado y condición del contribuyente (ACTIVO / HABIDO...). */
  status: string | null
  condition: string | null
}

export interface DocLookupConfig {
  hasToken: boolean
}

export const docLookupConfigInputSchema = z.object({
  /** null borra el token; cadena vacía no se acepta. */
  token: z.string().trim().min(20, 'El token parece incompleto.').max(200).nullable()
})
export type DocLookupConfigInput = z.infer<typeof docLookupConfigInputSchema>
