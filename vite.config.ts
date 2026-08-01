import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // MapLibre 6 spawns its worker relative to its own module URL; Vite's dep
  // pre-bundling moves the module and breaks that, so serve it untouched.
  optimizeDeps: { exclude: ['maplibre-gl'] },
})
