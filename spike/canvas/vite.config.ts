import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: { port: 4317, strictPort: true },
  preview: { port: 4317, strictPort: true },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
})
