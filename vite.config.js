import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  server: {
    port: 5173, strictPort: true, host: '127.0.0.1',
    // the workspace can be a network mount; ignore the harness' scratch directory
    watch: { ignored: ['**/.archon/**', '**/shots/**'] },
  },
  preview: { port: 4173, strictPort: true, host: '127.0.0.1' },
});
