import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '/api/v1/code/': {
        target: process.env.GAIA_CODE_UPSTREAM || 'http://127.0.0.1:3001',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (request) => {
            request.removeHeader('cookie');
            request.removeHeader('origin');
          });
        },
      },
    },
  },
});
