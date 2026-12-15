import { radianceKit } from './tools/radiance.mjs'
import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  plugins: [radianceKit()],
  build: { target: 'es2022', chunkSizeWarningLimit: 950 },
})
