import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In development the rehearsal server runs on 8787 and Vite proxies /api to
// it. The hosted build calls the API on Render (VITE_LOCKSTEP_API).
export default defineConfig({
  plugins: [react()],
  base: '/',
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true } } },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, sourcemap: false },
  optimizeDeps: { exclude: ['libpg-query'] },
  test: { environment: 'jsdom' },
})
