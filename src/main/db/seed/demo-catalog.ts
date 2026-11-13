import type { TaxAffectation } from '../../../shared/tax'

export interface DemoProduct {
  name: string
  dci: string
  concentration: string
  form: string
  baseUnit: string
  laboratory: string
  category: string
  price: number
  condition: 'libre' | 'receta' | 'controlado'
  generic: boolean
  tax?: TaxAffectation
}

export const DEMO_CATEGORIES = [
  { name: 'Dolor y fiebre', margin: 4500 },
  { name: 'Antiinfecciosos', margin: 3500 },
  { name: 'Digestivo y alergias', margin: 4000 },
  { name: 'Tratamientos crónicos', margin: 3000 },
  { name: 'Respiratorio', margin: 3500 },
  { name: 'Vitaminas y cuidado', margin: 5000 },
  { name: 'Controlados', margin: 3000 }
] as const

// Precios ilustrativos por unidad base, CON IGV, en céntimos. Ningún registro es oficial.
export const DEMO_PRODUCTS: readonly DemoProduct[] = [
  { name: 'Paracetamol genérico', dci: 'Paracetamol', concentration: '500 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Portugal', category: 'Dolor y fiebre', price: 20, condition: 'libre', generic: true },
  { name: 'Panadol', dci: 'Paracetamol', concentration: '500 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Medifarma', category: 'Dolor y fiebre', price: 100, condition: 'libre', generic: false },
  { name: 'Ibuprofeno genérico', dci: 'Ibuprofeno', concentration: '400 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Genfar', category: 'Dolor y fiebre', price: 40, condition: 'libre', generic: true },
  { name: 'Doloral', dci: 'Ibuprofeno', concentration: '400 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Farmindustria', category: 'Dolor y fiebre', price: 130, condition: 'libre', generic: false },
  { name: 'Amoxicilina', dci: 'Amoxicilina', concentration: '500 mg', form: 'Cápsula', baseUnit: 'cápsula', laboratory: 'IQFarma', category: 'Antiinfecciosos', price: 60, condition: 'receta', generic: true },
  { name: 'Azitromicina', dci: 'Azitromicina', concentration: '500 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Teva', category: 'Antiinfecciosos', price: 280, condition: 'receta', generic: true },
  { name: 'Omeprazol genérico', dci: 'Omeprazol', concentration: '20 mg', form: 'Cápsula', baseUnit: 'cápsula', laboratory: 'Portugal', category: 'Digestivo y alergias', price: 35, condition: 'libre', generic: true },
  { name: 'Omezol', dci: 'Omeprazol', concentration: '20 mg', form: 'Cápsula', baseUnit: 'cápsula', laboratory: 'Hersil', category: 'Digestivo y alergias', price: 160, condition: 'libre', generic: false },
  { name: 'Loratadina', dci: 'Loratadina', concentration: '10 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Genfar', category: 'Digestivo y alergias', price: 40, condition: 'libre', generic: true },
  { name: 'Cetirizina', dci: 'Cetirizina', concentration: '10 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Medifarma', category: 'Digestivo y alergias', price: 60, condition: 'libre', generic: true },
  { name: 'Naproxeno', dci: 'Naproxeno', concentration: '550 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Farmindustria', category: 'Dolor y fiebre', price: 80, condition: 'libre', generic: true },
  { name: 'Diclofenaco', dci: 'Diclofenaco', concentration: '50 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Portugal', category: 'Dolor y fiebre', price: 35, condition: 'libre', generic: true },
  { name: 'Metformina', dci: 'Metformina', concentration: '850 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Teva', category: 'Tratamientos crónicos', price: 50, condition: 'receta', generic: true },
  { name: 'Losartán', dci: 'Losartán', concentration: '50 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'IQFarma', category: 'Tratamientos crónicos', price: 65, condition: 'receta', generic: true },
  { name: 'Enalapril', dci: 'Enalapril', concentration: '10 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Genfar', category: 'Tratamientos crónicos', price: 30, condition: 'receta', generic: true },
  { name: 'Atorvastatina', dci: 'Atorvastatina', concentration: '20 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Medifarma', category: 'Tratamientos crónicos', price: 110, condition: 'receta', generic: true },
  { name: 'Salbutamol inhalador', dci: 'Salbutamol', concentration: '100 mcg/dosis', form: 'Aerosol', baseUnit: 'inhalador', laboratory: 'Teva', category: 'Respiratorio', price: 1800, condition: 'receta', generic: true },
  { name: 'Ambroxol jarabe', dci: 'Ambroxol', concentration: '15 mg/5 ml', form: 'Jarabe', baseUnit: 'frasco', laboratory: 'Hersil', category: 'Respiratorio', price: 1200, condition: 'libre', generic: true },
  { name: 'Dextrometorfano jarabe', dci: 'Dextrometorfano', concentration: '15 mg/5 ml', form: 'Jarabe', baseUnit: 'frasco', laboratory: 'Medifarma', category: 'Respiratorio', price: 1400, condition: 'libre', generic: true },
  { name: 'Sales de rehidratación oral', dci: 'Sales de rehidratación oral', concentration: '20.5 g', form: 'Polvo', baseUnit: 'sobre', laboratory: 'Portugal', category: 'Digestivo y alergias', price: 180, condition: 'libre', generic: true, tax: 'exonerado' },
  { name: 'Clorfenamina', dci: 'Clorfenamina', concentration: '4 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'IQFarma', category: 'Digestivo y alergias', price: 25, condition: 'libre', generic: true },
  { name: 'Famotidina', dci: 'Famotidina', concentration: '20 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Genfar', category: 'Digestivo y alergias', price: 65, condition: 'libre', generic: true },
  { name: 'Ácido fólico', dci: 'Ácido fólico', concentration: '1 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Portugal', category: 'Vitaminas y cuidado', price: 25, condition: 'libre', generic: true },
  { name: 'Sulfato ferroso', dci: 'Sulfato ferroso', concentration: '300 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Medifarma', category: 'Vitaminas y cuidado', price: 30, condition: 'libre', generic: true },
  { name: 'Vitamina C', dci: 'Ácido ascórbico', concentration: '500 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Bayer', category: 'Vitaminas y cuidado', price: 140, condition: 'libre', generic: false },
  { name: 'Alcohol 70°', dci: 'Etanol', concentration: '70 %', form: 'Solución', baseUnit: 'frasco', laboratory: 'Portugal', category: 'Vitaminas y cuidado', price: 650, condition: 'libre', generic: true },
  { name: 'Gasa estéril', dci: 'Gasa', concentration: '10 x 10 cm', form: 'Apósito', baseUnit: 'sobre', laboratory: 'Hersil', category: 'Vitaminas y cuidado', price: 150, condition: 'libre', generic: true, tax: 'inafecto' },
  { name: 'Metronidazol', dci: 'Metronidazol', concentration: '500 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Genfar', category: 'Antiinfecciosos', price: 60, condition: 'receta', generic: true },
  { name: 'Ciprofloxacino', dci: 'Ciprofloxacino', concentration: '500 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'IQFarma', category: 'Antiinfecciosos', price: 100, condition: 'receta', generic: true },
  { name: 'Clonazepam', dci: 'Clonazepam', concentration: '2 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Teva', category: 'Controlados', price: 90, condition: 'controlado', generic: true },
  { name: 'Alprazolam', dci: 'Alprazolam', concentration: '0.5 mg', form: 'Tableta', baseUnit: 'tableta', laboratory: 'Farmindustria', category: 'Controlados', price: 80, condition: 'controlado', generic: true }
]
