import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** Pruebas contra el proyecto de Supabase de PRUEBAS (npm run test:cloud). Se omiten sin credenciales locales. */
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@': resolve(import.meta.dirname, 'src/renderer')
    }
  },
  test: {
    include: ['tests/cloud/**/*.cloud.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 300_000
  }
})
