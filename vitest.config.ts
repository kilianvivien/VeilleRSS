import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import { readFileSync } from 'node:fs'

/** Miroir du `define` de vite.config.ts : les composants qui affichent la
 *  version doivent pouvoir être rendus sous test. */
const APP_VERSION = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')
).version as string

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    // Les tests exercent le build web ; les modules de bureau simulent l'IPC.
    __DESKTOP__: JSON.stringify(false),
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
})
