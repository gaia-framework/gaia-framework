import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  const hmrHost = env.VITE_HMR_HOST;
  const hmrProtocol = env.VITE_HMR_PROTOCOL;
  const hmrClientPort = env.VITE_HMR_CLIENT_PORT ? Number(env.VITE_HMR_CLIENT_PORT) : undefined;
  const hmrPort = env.VITE_HMR_PORT ? Number(env.VITE_HMR_PORT) : undefined;
  const hmrPath = env.VITE_HMR_PATH;

  const hmr = hmrHost || hmrProtocol || hmrClientPort || hmrPort || hmrPath
    ? {
        ...(hmrHost ? { host: hmrHost } : {}),
        ...(hmrProtocol ? { protocol: hmrProtocol } : {}),
        ...(hmrClientPort ? { clientPort: hmrClientPort } : {}),
        ...(hmrPort ? { port: hmrPort } : {}),
        ...(hmrPath ? { path: hmrPath } : {}),
      }
    : undefined;

  return {
    plugins: [react()],

    // Optional: deploy under subpath via VITE_BASE (ex: /gaia/)
    base: env.VITE_BASE || "/",

    build: {
      // Android 8 can open native sign-in in a Chrome 101 custom tab.
      // Preserve viewport fallbacks and compatible media queries in the generated CSS.
      cssTarget: ["chrome101", "edge111", "firefox114", "safari16.4", "ios16.4"],
      // Keep CRA output directory name for Docker/NGINX scripts.
      outDir: "build",
      emptyOutDir: true,
      sourcemap: process.env.GENERATE_SOURCEMAP === "true",
    },

    server: {
      host: env.VITE_HOST || "localhost",
      port: Number(env.VITE_PORT || 3000),
      strictPort: true,
      allowedHosts: env.VITE_ALLOWED_HOSTS ? env.VITE_ALLOWED_HOSTS.split(',') : undefined,
      hmr,
    },

    preview: {
      host: env.VITE_HOST || "localhost",
      port: Number(env.VITE_PORT || 3000),
      strictPort: true,
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './src/setupTests.ts',
      alias: {
        'react-transition-group/TransitionGroupContext': 'react-transition-group/cjs/TransitionGroupContext.js',
      },
      server: {
        deps: {
          inline: [/@mui\/material/, /react-transition-group/],
        },
      },
    },
  };
});
