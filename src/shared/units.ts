/**
 * Catálogo de unidades de venta usadas en farmacias y boticas del Perú (presentaciones habituales de DIGEMID y de las
 * listas de precios de droguerías). Es una ayuda para escribir: el nombre de la unidad sigue siendo texto libre, así que
 * una farmacia puede usar una unidad que no esté aquí.
 *
 * `base`: suele ser la unidad mínima (factor 1). Los empaques (blíster, caja…) agrupan unidades mínimas.
 */
export interface UnitOption {
  name: string
  group: UnitGroup
  base: boolean
  /** Ayuda corta para el personal. */
  hint?: string
}

export type UnitGroup = 'Sólidos orales' | 'Líquidos e inyectables' | 'Uso tópico y otros' | 'Empaques' | 'Medidas'

export const UNIT_GROUPS: readonly UnitGroup[] = ['Sólidos orales', 'Líquidos e inyectables', 'Uso tópico y otros', 'Empaques', 'Medidas']

export const PHARMACY_UNITS: readonly UnitOption[] = [
  // Sólidos orales (casi siempre la unidad mínima)
  { name: 'unidad', group: 'Sólidos orales', base: true, hint: 'Genérica, cuando no aplica otra' },
  { name: 'tableta', group: 'Sólidos orales', base: true },
  { name: 'tableta recubierta', group: 'Sólidos orales', base: true },
  { name: 'tableta masticable', group: 'Sólidos orales', base: true },
  { name: 'tableta efervescente', group: 'Sólidos orales', base: true },
  { name: 'comprimido', group: 'Sólidos orales', base: true },
  { name: 'cápsula', group: 'Sólidos orales', base: true },
  { name: 'cápsula blanda', group: 'Sólidos orales', base: true },
  { name: 'gragea', group: 'Sólidos orales', base: true },
  { name: 'pastilla', group: 'Sólidos orales', base: true, hint: 'Para chupar' },
  { name: 'sobre', group: 'Sólidos orales', base: true, hint: 'Polvo, granulado o suspensión' },
  { name: 'sachet', group: 'Sólidos orales', base: true },

  // Líquidos e inyectables
  { name: 'frasco', group: 'Líquidos e inyectables', base: true, hint: 'Jarabe, suspensión, solución' },
  { name: 'frasco gotero', group: 'Líquidos e inyectables', base: true },
  { name: 'botella', group: 'Líquidos e inyectables', base: true },
  { name: 'ampolla', group: 'Líquidos e inyectables', base: true },
  { name: 'ampolla bebible', group: 'Líquidos e inyectables', base: true },
  { name: 'vial', group: 'Líquidos e inyectables', base: true },
  { name: 'jeringa prellenada', group: 'Líquidos e inyectables', base: true },
  { name: 'bolsa', group: 'Líquidos e inyectables', base: true, hint: 'Suero, solución parenteral' },
  { name: 'lapicero', group: 'Líquidos e inyectables', base: true, hint: 'Insulina en pluma' },

  // Uso tópico y otros
  { name: 'tubo', group: 'Uso tópico y otros', base: true, hint: 'Crema, gel, ungüento' },
  { name: 'pomo', group: 'Uso tópico y otros', base: true },
  { name: 'pote', group: 'Uso tópico y otros', base: true },
  { name: 'spray', group: 'Uso tópico y otros', base: true },
  { name: 'aerosol', group: 'Uso tópico y otros', base: true },
  { name: 'inhalador', group: 'Uso tópico y otros', base: true },
  { name: 'óvulo', group: 'Uso tópico y otros', base: true },
  { name: 'supositorio', group: 'Uso tópico y otros', base: true },
  { name: 'parche', group: 'Uso tópico y otros', base: true },
  { name: 'apósito', group: 'Uso tópico y otros', base: true },
  { name: 'par', group: 'Uso tópico y otros', base: true, hint: 'Guantes, medias' },
  { name: 'rollo', group: 'Uso tópico y otros', base: true, hint: 'Esparadrapo, venda, algodón' },
  { name: 'kit', group: 'Uso tópico y otros', base: true, hint: 'Prueba rápida, nebulizador' },
  { name: 'lata', group: 'Uso tópico y otros', base: true, hint: 'Leche, suplemento' },

  // Empaques (agrupan unidades mínimas)
  { name: 'blíster', group: 'Empaques', base: false },
  { name: 'tira', group: 'Empaques', base: false },
  { name: 'caja', group: 'Empaques', base: false },
  { name: 'caja x 100', group: 'Empaques', base: false },
  { name: 'display', group: 'Empaques', base: false, hint: 'Exhibidor con varios sobres o cajitas' },
  { name: 'paquete', group: 'Empaques', base: false },
  { name: 'bolsa x 100', group: 'Empaques', base: false },
  { name: 'ciento', group: 'Empaques', base: false },
  { name: 'docena', group: 'Empaques', base: false },
  { name: 'frasco x 100', group: 'Empaques', base: false, hint: 'Frasco con tabletas a granel' },

  // Medidas (venta fraccionada a granel)
  { name: 'ml', group: 'Medidas', base: true },
  { name: 'litro', group: 'Medidas', base: false },
  { name: 'g', group: 'Medidas', base: true },
  { name: 'kg', group: 'Medidas', base: false },
  { name: 'onza', group: 'Medidas', base: false }
]

/** Clave de comparación: sin mayúsculas, tildes ni espacios repetidos ("Blister" = "blíster"). */
export function unitKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es')
    .replace(/\s+/g, ' ')
    .trim()
}

const BY_KEY = new Map(PHARMACY_UNITS.map((u) => [unitKey(u.name), u.name]))

/**
 * Si el nombre corresponde a una unidad del catálogo, devuelve su forma correcta ("BLISTER" → "blíster");
 * si no, devuelve el texto tal como lo escribió el usuario (sin espacios sobrantes).
 */
export function canonicalUnitName(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim()
  return BY_KEY.get(unitKey(clean)) ?? clean
}
