import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: { popup: 'src/popup/index.html', background: 'src/background/index.ts' },
      output: { entryFileNames: 'assets/[name].js' },
    },
  },
})
