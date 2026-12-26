import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    alias: {
      // The DOM entry uses document.createElement, unavailable in a parser worker.
      'decode-named-character-reference': fileURLToPath(
        import.meta.resolve('decode-named-character-reference'),
      ),
    },
  },
  // Visiting a document for the first time must not reload a tab with unsaved edits.
  optimizeDeps: {
    include: [
      'hast-util-to-jsx-runtime',
      'remark-gfm',
      'remark-parse',
      'remark-rehype',
      'unified',
      'parse5',
      'diff',
    ],
  },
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
