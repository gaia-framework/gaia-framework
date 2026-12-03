import { commandExists, CommandProbe } from "./command.js";
import {
  HeadlessDisplayBackend,
  WaylandDisplayBackend,
  WindowsDisplayBackend,
  X11DisplayBackend,
} from "./backends.js";
import { DisplayBackend, DisplayBackendDetection, DisplayBackendName } from "./types.js";

export type DisplayBackendOverride = DisplayBackendName | "auto";

export interface ResolveDisplayBackendOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  commandExists?: CommandProbe;
}

export async function resolveDisplayBackend(options: ResolveDisplayBackendOptions = {}): Promise<DisplayBackend> {
  return (await detectDisplayBackend(options)).backend;
}

export async function detectDisplayBackend(options: ResolveDisplayBackendOptions = {}): Promise<DisplayBackendDetection> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const probe = options.commandExists ?? ((command: string) => commandExists(command, platform));
  const override = normalizeOverride(env.GAIA_DISPLAY_BACKEND);

  if (override && override !== "auto") {
    return {
      backend: await createForcedBackend(override, probe, env),
      reason: `forced:${override}`,
    };
  }

  if (platform === "win32") {
    return {
      backend: await createWindowsBackend(probe),
      reason: "platform:win32",
    };
  }

  if (platform !== "linux") {
    return {
      backend: new HeadlessDisplayBackend(),
      reason: `platform:${platform}`,
    };
  }

  const isWayland = env.XDG_SESSION_TYPE === "wayland" || Boolean(env.WAYLAND_DISPLAY);
  const isX11 = env.XDG_SESSION_TYPE === "x11" || Boolean(env.DISPLAY);

  if (isWayland) {
    const backend = await createWaylandBackend(probe, env);
    if (backend.supportedActions.length > 0) {
      return { backend, reason: "session:wayland" };
    }

    if (env.DISPLAY) {
      const x11 = await createX11Backend(probe);
      if (x11.supportedActions.length > 0) {
        return { backend: x11, reason: "session:wayland-xwayland-fallback" };
      }
    }

    return { backend, reason: "session:wayland-no-tools" };
  }

  if (isX11) {
    return {
      backend: await createX11Backend(probe),
      reason: "session:x11",
    };
  }

  return {
    backend: new HeadlessDisplayBackend(),
    reason: "session:headless",
  };
}

async function createForcedBackend(name: DisplayBackendName, probe: CommandProbe, env: NodeJS.ProcessEnv): Promise<DisplayBackend> {
  if (name === "windows") return createWindowsBackend(probe);
  if (name === "x11") return createX11Backend(probe);
  if (name === "wayland") return createWaylandBackend(probe, env);
  return new HeadlessDisplayBackend();
}

async function createWindowsBackend(probe: CommandProbe): Promise<WindowsDisplayBackend> {
  return new WindowsDisplayBackend({
    nircmd: await probe("nircmd"),
    powershell: await probe("powershell"),
  });
}

async function createX11Backend(probe: CommandProbe): Promise<X11DisplayBackend> {
  return new X11DisplayBackend({
    xdotool: await probe("xdotool"),
    xrandr: await probe("xrandr"),
    xdpyinfo: await probe("xdpyinfo"),
    import: await probe("import"),
  });
}

async function createWaylandBackend(probe: CommandProbe, env: NodeJS.ProcessEnv): Promise<WaylandDisplayBackend> {
  return new WaylandDisplayBackend({
    grim: await probe("grim"),
    wlrRandr: await probe("wlr-randr"),
    wtype: await probe("wtype"),
    ydotool: await probe("ydotool"),
  }, {
    enablePointerInput: env.GAIA_ENABLE_YDOTOOL_INPUT === "true",
  });
}

function normalizeOverride(value?: string): DisplayBackendOverride | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["auto", "windows", "x11", "wayland", "headless"].includes(normalized)) {
    return normalized as DisplayBackendOverride;
  }
  return undefined;
}
