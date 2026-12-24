import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

function hotReloadSettings(env: Record<string, string>) {
  const hmrHost = env.VITE_HMR_HOST;
  const hmrProtocol = env.VITE_HMR_PROTOCOL;
  const hmrClientPort = env.VITE_HMR_CLIENT_PORT ? Number(env.VITE_HMR_CLIENT_PORT) : undefined;
  const hmrPort = env.VITE_HMR_PORT ? Number(env.VITE_HMR_PORT) : undefined;
  const hmrPath = env.VITE_HMR_PATH;

  return hmrHost || hmrProtocol || hmrClientPort || hmrPort || hmrPath
    ? {
        ...(hmrHost ? { host: hmrHost } : {}),
        ...(hmrProtocol ? { protocol: hmrProtocol } : {}),
        ...(hmrClientPort ? { clientPort: hmrClientPort } : {}),
        ...(hmrPort ? { port: hmrPort } : {}),
        ...(hmrPath ? { path: hmrPath } : {}),
      }
    : undefined;
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [react(), {
      name: "assistant-code-boundary",
      apply: "build",
      // Inspect every resolved module, including dependencies of lazy routes.
      moduleParsed({ id }) {
        const path = id.replaceAll("\\", "/");
        if (/\/(?:apps\/code-frontend|node_modules\/(?:@monaco-editor|monaco-editor|@codemirror|codemirror|@xterm|xterm|node-pty|@vscode|dockview(?:-react)?|v86))(?:\/|$)/.test(path)) {
          this.error("Keep developer workspace dependencies in the standalone GAIA Code app. Found " + id);
        }
      },
    }],
    // Vite watches workspace sources in development. Release builds consume the published package entry points.
    ...(command === 'serve' && mode !== 'test' ? {
      resolve: { alias: [
        { find: /^@gaia-framework\/browser-sdk$/, replacement: fileURLToPath(new URL('../../packages/browser-sdk/src/index.ts', import.meta.url)) },
        { find: /^@gaia-framework\/core-sdk$/, replacement: fileURLToPath(new URL('../../packages/core-sdk/src/index.ts', import.meta.url)) },
      ] },
      optimizeDeps: { exclude: ['@gaia-framework/browser-sdk', '@gaia-framework/core-sdk'] },
    } : {}),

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
      // Local previews can keep cookie sessions and the API on the same origin.
      proxy: env.GAIA_DEV_API_PROXY_TARGET ? {
        [env.VITE_API_BASE_PATH || '/api/v1']: { target: env.GAIA_DEV_API_PROXY_TARGET, ws: true },
        '^/(session|live|realtime)(?:[/?]|$)': { target: env.GAIA_DEV_API_PROXY_TARGET, ws: true },
      } : undefined,
      hmr: hotReloadSettings(env),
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
