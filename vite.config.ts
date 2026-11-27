import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Served from a sub-path on the portfolio site (alexrokosz.com/pawpath/): PAWPATH_BASE=/pawpath/
  base: process.env.PAWPATH_BASE ?? '/',
  plugins: [react()],
  // MapLibre 6 spawns its worker relative to its own module URL; Vite's dep
  // pre-bundling moves the module and breaks that, so serve it untouched.
  optimizeDeps: { exclude: ['maplibre-gl'] },
})
