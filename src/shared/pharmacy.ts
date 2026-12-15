import { z } from 'zod'

/** Datos de la farmacia editables después del asistente (CLAUDE.md §5.10). El RUC no se edita aquí. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()

export const pharmacyInputSchema = z.object({
  razonSocial: z.string().trim().min(3, 'Ingrese la razón social').max(200),
  nombreComercial: z.string().trim().min(2, 'Ingrese el nombre comercial').max(120),
  direccionFiscal: z.string().trim().min(5, 'Ingrese la dirección fiscal').max(250),
  /** Datos del local (sucursal de esta sesión). */
  direccionLocal: optionalText(250),
  distrito: optionalText(80),
  telefono: optionalText(30),
  autorizacionSanitaria: optionalText(60),
  directorTecnico: z.object({
    nombre: z.string().trim().min(3, 'Ingrese el nombre del Director Técnico').max(120),
    cqfp: z.string().trim().regex(/^[0-9A-Za-z-]{3,10}$/, 'Ingrese el N.° de colegiatura (CQFP)')
  })
})
export type PharmacyInput = z.input<typeof pharmacyInputSchema>
export type PharmacyParsed = z.output<typeof pharmacyInputSchema>

export interface PharmacyInfo extends PharmacyParsed {
  ruc: string
  branchName: string
  /** Logo como data URL (image/png o image/jpeg), o null. */
  logo: string | null
}

/** Límite del logo: va dentro de cada PDF y se sincroniza como ajuste. */
export const LOGO_MAX_BYTES = 256 * 1024
