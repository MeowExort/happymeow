import { defineConfig } from 'vite';

// Спрайты кота общие с приложением: берём их из его папки public (там лежит cat/).
// При разработке запросы к /api уходят на локальный сервер.
const api = { '/api': process.env.API_PROXY ?? 'http://localhost:8080' };

export default defineConfig({
  publicDir: '../desktop/public',
  server: { port: 4321, proxy: api },
  preview: { port: 4321, proxy: api },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
