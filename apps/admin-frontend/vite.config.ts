import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const port = Number(env.VITE_PORT || env.PORT || 3002);

  return {
    plugins: [react()],

    // Optional: deploy under subpath via VITE_BASE (ex: /gaia/)
    base: env.VITE_BASE || "/",

    build: {
      // Keep CRA output directory name for Docker/NGINX scripts.
      outDir: "build",
      emptyOutDir: true,
      sourcemap: process.env.GENERATE_SOURCEMAP === "true",
    },

    server: {
      host: env.VITE_HOST || "localhost",
      port,
      strictPort: true,
      open: true,
      allowedHosts: env.VITE_ALLOWED_HOSTS ? env.VITE_ALLOWED_HOSTS.split(',') : undefined,
    },

    preview: {
      host: env.VITE_HOST || "localhost",
      port,
      strictPort: true,
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './src/setupTests.ts',
      alias: {
        'react-transition-group/TransitionGroupContext':
          'react-transition-group/cjs/TransitionGroupContext.js',
      },
      server: {
        deps: {
          inline: [/@mui\/material\//, /react-transition-group/],
        },
      },
    },
  };
});
