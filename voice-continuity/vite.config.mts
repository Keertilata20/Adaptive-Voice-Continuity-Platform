import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = 'http://127.0.0.1:3000';

export default defineConfig(() => ({
  root: fileURLToPath(new URL('./client', import.meta.url)),
  // The integrated React product runs at the Node/Vite root. The legacy
  // communication engine is loaded separately through /__avcp_legacy/.
  base: '/',
  plugins: [
    react(),
    {
      name: 'avcp-foundation-history-fallback',
      configureServer(server) {
        // Keep browser refresh/deep links inside the separate foundation app.
        server.middlewares.use((request, _response, next) => {
          const url = request.url && new URL(request.url, 'http://localhost');
          if (request.method === 'GET' && request.headers.accept?.includes('text/html') &&
              url?.pathname.startsWith('/foundation/') && !url.pathname.slice('/foundation/'.length).includes('.')) {
            request.url = '/foundation/index.html' + url.search;
          }
          next();
        });
      },
    },
  ],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      // Load the existing communication engine at the same dev origin so the
      // React service adapter can use a strict, same-origin message channel.
      '/__avcp_legacy': { target: backend, changeOrigin: true },
      // The existing signaling server accepts WebSocket upgrades on any path.
      // The legacy app continues to connect at '/', unchanged.
      '/__avcp_ws': { target: backend.replace('http:', 'ws:'), ws: true },
    },
  },
  build: {
    outDir: fileURLToPath(new URL('./client/dist', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: fileURLToPath(new URL('./client/foundation/index.html', import.meta.url)),
    },
  },
}));
