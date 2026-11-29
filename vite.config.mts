import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 3000,
    strictPort: true,
    watch: { ignored: ['**/electron/**', '**/dist-electron/**', '**/src-tauri/**', '**/release/**'] },
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'ncis-ams-production-csp',
      apply: 'build',
      // Vite development injects scripts and styles for hot updates.
      transformIndexHtml: () => [{
        tag: 'meta',
        attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src ${mode === 'tauri' ? 'http://ipc.localhost ipc:' : "'none'"}; object-src 'none'; base-uri 'none'; form-action 'none'`,
        },
        injectTo: 'head-prepend',
      }],
    },
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
}))
