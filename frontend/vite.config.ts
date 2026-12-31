import tailwind from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const target = process.env.API_URL ?? 'http://127.0.0.1:8000'
const api = {
  // Host stays unchanged so that the backend's same-origin check works.
  '/api/ws': { target: target.replace('http', 'ws'), ws: true, rewrite: (p: string) => p.replace(/^\/api/, '') },
  '/api': { target, rewrite: (p: string) => p.replace(/^\/api/, '') },
}

export default defineConfig({
  plugins: [react(), tailwind()],
  server: { port: 5173, proxy: api },
  preview: { port: 4173, proxy: api, allowedHosts: ['.ts.net'] }, // names of the owner's own Tailscale network; the server itself listens on this machine only
  build: { chunkSizeWarningLimit: 1100, assetsInlineLimit: 0 }, // the content policy allows no data: fonts,
})
