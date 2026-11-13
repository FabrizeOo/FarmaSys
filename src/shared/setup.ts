import { z } from 'zod'
import { fullNameSchema, passwordSchema, pinSchema, usernameSchema } from './auth'
import { isValidRuc } from './validators'

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()

/** Datos del asistente de primer arranque (CLAUDE.md §5.1). */
export const setupInputSchema = z.object({
  pharmacy: z.object({
    ruc: z.string().trim().refine(isValidRuc, 'RUC inválido (revise los 11 dígitos)'),
    razonSocial: z.string().trim().min(3, 'Ingrese la razón social').max(200),
    nombreComercial: z.string().trim().min(2, 'Ingrese el nombre comercial').max(120),
    direccion: z.string().trim().min(5, 'Ingrese la dirección fiscal').max(250),
    distrito: optionalText(80),
    telefono: optionalText(30),
    autorizacionSanitaria: optionalText(60),
    directorTecnico: z.object({
      nombre: z.string().trim().min(3, 'Ingrese el nombre del Director Técnico').max(120),
      cqfp: z.string().trim().regex(/^[0-9A-Za-z-]{3,10}$/, 'Ingrese el N.° de colegiatura (CQFP)')
    })
  }),
  billing: z.object({
    /** IGV en puntos básicos (1800 = 18 %). */
    igvRateBp: z.number().int().min(0).max(5000),
    boletaSeries: z.string().trim().toUpperCase().regex(/^B[A-Z0-9]{3}$/, 'Serie de boleta: B + 3 caracteres (ej. B001)'),
    facturaSeries: z.string().trim().toUpperCase().regex(/^F[A-Z0-9]{3}$/, 'Serie de factura: F + 3 caracteres (ej. F001)')
  }),
  terminal: z.object({
    name: z.string().trim().min(2, 'Ponga un nombre a esta computadora').max(40)
  }),
  admin: z.object({
    fullName: fullNameSchema,
    username: usernameSchema,
    password: passwordSchema,
    pin: pinSchema
  })
})

export type SetupInput = z.input<typeof setupInputSchema>
export type SetupData = z.output<typeof setupInputSchema>
