import assert from "node:assert/strict";
import test from "node:test";

import { guiScreenshot } from "../actions/gui.js";
import { HeadlessDisplayBackend } from "./backends.js";
import { detectDisplayBackend } from "./resolver.js";

function probe(found: string[]) {
  const available = new Set(found);
  return async (command: string) => available.has(command);
}

test("display resolver chooses Windows for win32", async () => {
  const detection = await detectDisplayBackend({
    platform: "win32",
    env: {},
    commandExists: probe(["powershell", "nircmd"]),
  });

  assert.equal(detection.backend.name, "windows");
  assert.equal(detection.backend.supportedActions.includes("gui_screenshot"), true);
  assert.equal(detection.backend.supportedActions.includes("gui_click"), true);
});

test("display resolver prefers Wayland when Wayland and DISPLAY are both present", async () => {
  const detection = await detectDisplayBackend({
    platform: "linux",
    env: {
      XDG_SESSION_TYPE: "wayland",
      WAYLAND_DISPLAY: "wayland-1",
      DISPLAY: ":0",
    },
    commandExists: probe(["grim", "wlr-randr"]),
  });

  assert.equal(detection.backend.name, "wayland");
  assert.equal(detection.backend.supportedActions.includes("gui_screenshot"), true);
  assert.equal(detection.backend.supportedActions.includes("gui_display_info"), true);
  assert.equal(detection.backend.supportedActions.includes("gui_click"), false);
});

test("display resolver advertises Wayland pointer actions only when ydotool input is enabled", async () => {
  const detection = await detectDisplayBackend({
    platform: "linux",
    env: {
      XDG_SESSION_TYPE: "wayland",
      WAYLAND_DISPLAY: "wayland-1",
      GAIA_ENABLE_YDOTOOL_INPUT: "true",
    },
    commandExists: probe(["grim", "wlr-randr", "ydotool"]),
  });

  assert.equal(detection.backend.name, "wayland");
  assert.equal(detection.backend.supportedActions.includes("gui_click"), true);
  assert.equal(detection.backend.supportedActions.includes("local_agent_mouse_click"), true);
});

test("display resolver uses explicit X11 override", async () => {
  const detection = await detectDisplayBackend({
    platform: "linux",
    env: {
      GAIA_DISPLAY_BACKEND: "x11",
      DISPLAY: ":99",
      XDG_SESSION_TYPE: "wayland",
      WAYLAND_DISPLAY: "wayland-1",
    },
    commandExists: probe(["xdotool", "xrandr", "xdpyinfo", "import", "grim"]),
  });

  assert.equal(detection.backend.name, "x11");
  assert.equal(detection.backend.supportedActions.includes("gui_click"), true);
  assert.equal(detection.backend.supportedActions.includes("gui_screenshot"), true);
  assert.equal(detection.backend.supportedActions.includes("local_agent_type_text"), true);
  assert.equal(detection.backend.supportedActions.includes("local_agent_keypress"), true);
});

test("display resolver chooses headless with no display session", async () => {
  const detection = await detectDisplayBackend({
    platform: "linux",
    env: {},
    commandExists: probe(["grim", "xdotool", "import"]),
  });

  assert.equal(detection.backend.name, "headless");
  assert.deepEqual(detection.backend.supportedActions, []);
});

test("display resolver falls back from Wayland to X11 when Wayland has no tools", async () => {
  const detection = await detectDisplayBackend({
    platform: "linux",
    env: {
      XDG_SESSION_TYPE: "wayland",
      WAYLAND_DISPLAY: "wayland-1",
      DISPLAY: ":0",
    },
    commandExists: probe(["xdotool", "xrandr", "import"]),
  });

  assert.equal(detection.backend.name, "x11");
  assert.equal(detection.reason, "session:wayland-xwayland-fallback");
});

test("display resolver does not advertise X11 GUI actions without layout tooling", async () => {
  const detection = await detectDisplayBackend({
    platform: "linux",
    env: {
      DISPLAY: ":0",
      XDG_SESSION_TYPE: "x11",
    },
    commandExists: probe(["import", "xdotool"]),
  });

  assert.equal(detection.backend.name, "x11");
  assert.equal(detection.backend.supportedActions.includes("gui_screenshot"), false);
  assert.equal(detection.backend.supportedActions.includes("gui_display_info"), false);
  assert.equal(detection.backend.supportedActions.includes("gui_click"), false);
  assert.equal(detection.backend.supportedActions.includes("gui_wait"), true);
});

test("unsupported display backend actions return clean failure responses", async () => {
  const responses: any[] = [];
  await guiScreenshot({}, {
    messageId: "headless-shot",
    action: "gui_screenshot",
    env: {
      rootDir: "/tmp",
      permissions: { gui: true },
      displayBackend: new HeadlessDisplayBackend(),
    },
    sendResp: response => responses.push(response),
  });

  assert.equal(responses.length, 1);
  assert.equal(responses[0].success, false);
  assert.match(responses[0].error, /not supported by headless display backend/);
});
