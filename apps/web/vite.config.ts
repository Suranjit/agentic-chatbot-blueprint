import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The dev server proxies the API, so the browser talks to one origin. On the emulator lane it
 * also proxies Cognito, because the browser does not trust the emulator's per-run certificate
 * (Node does, through NODE_EXTRA_CA_CERTS). On AWS the browser calls Cognito directly.
 */
const api = process.env.API_URL ?? 'http://127.0.0.1:8080';
const cognito = process.env.COGNITO_PROXY_TARGET;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    proxy: {
      '/v1': { target: api },
      '/healthz': { target: api },
      ...(cognito
        ? {
            '/cognito': {
              target: cognito,
              changeOrigin: true,
              secure: true,
              rewrite: (p: string) => p.replace(/^\/cognito/, ''),
            },
          }
        : {}),
    },
  },
});
