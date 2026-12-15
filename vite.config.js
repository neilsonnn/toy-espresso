import { radianceKit } from './tools/radiance.mjs'
import { cyclesLights } from './tools/cycles-lights.mjs'
import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  plugins: [cyclesLights(), radianceKit()],
  optimizeDeps: {
    include: ['three', 'three/webgpu', 'three/tsl', 'three-mesh-bvh', 'three-mesh-bvh/webgpu'],
    exclude: ['three-gpu-pathtracer', 'three-gpu-pathtracer/webgpu'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 950,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/libs/lil-gui.module.min.js')) return 'settings'
          if (id.includes('/node_modules/three/')) return 'three'
          if (id.includes('/node_modules/')) return 'effects'
        },
      },
    },
  },
})
