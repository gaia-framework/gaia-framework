import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { ActionContext } from "../types.js";
import { runCommand, runExecutable, shellQuote, windowsPowerShellCommand } from "./command.js";
import { normalizeDisplayLayout, resolveDisplayPoint } from "./layout.js";
import { parseXrandrMonitors } from "./xrandr.js";
import {
  DISPLAY_INFO_ACTIONS,
  DISPLAY_KEYBOARD_ACTIONS,
  DISPLAY_POINTER_ACTIONS,
  DISPLAY_SCREENSHOT_ACTIONS,
  DISPLAY_WAIT_ACTIONS,
  DisplayBackend,
  DisplayBackendName,
  DisplayLayout,
} from "./types.js";

type ToolSet = Record<string, boolean | undefined>;

abstract class BaseDisplayBackend implements DisplayBackend {
  abstract name: DisplayBackendName;
  abstract supportedActions: string[];
  diagnostics?: Record<string, boolean | string | undefined>;

  protected unsupported(action: string): never {
    throw new Error(`Display action ${action} is not supported by ${this.name} display backend`);
  }

  abstract getDisplayLayout(context: ActionContext): Promise<DisplayLayout>;

  click(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_click");
  }

  typeText(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_type");
  }

  screenshot(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_screenshot");
  }

  displayInfo(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_display_info");
  }

  doubleClick(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_double_click");
  }

  drag(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_drag");
  }

  move(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_move");
  }

  keypress(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_keypress");
  }

  async wait(payload: any): Promise<unknown> {
    const ms = typeof payload?.ms === "number" ? payload.ms : 1000;
    await new Promise(resolve => setTimeout(resolve, ms));
    return { waitedMs: ms };
  }

  scroll(_: any, __: ActionContext): Promise<unknown> {
    this.unsupported("gui_scroll");
  }
}

export class HeadlessDisplayBackend extends BaseDisplayBackend {
  name: DisplayBackendName = "headless";
  supportedActions: string[] = [];

  async getDisplayLayout(): Promise<DisplayLayout> {
    throw new Error("No graphical display backend is available for this process");
  }
}

export class WindowsDisplayBackend extends BaseDisplayBackend {
  name: DisplayBackendName = "windows";
  supportedActions: string[];
  diagnostics: ToolSet;

  constructor(tools: ToolSet = { nircmd: true, powershell: true }) {
    super();
    this.diagnostics = tools;
    this.supportedActions = [
      ...(tools.powershell ? DISPLAY_INFO_ACTIONS : []),
      ...(tools.nircmd ? [
        ...DISPLAY_SCREENSHOT_ACTIONS,
        ...DISPLAY_POINTER_ACTIONS,
        ...DISPLAY_KEYBOARD_ACTIONS,
      ] : []),
      ...(tools.powershell || tools.nircmd ? DISPLAY_WAIT_ACTIONS : []),
    ];
  }

  async getDisplayLayout(): Promise<DisplayLayout> {
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$screens = [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { [pscustomobject]@{ deviceName=$_.DeviceName; primary=$_.Primary; x=$_.Bounds.X; y=$_.Bounds.Y; width=$_.Bounds.Width; height=$_.Bounds.Height } }",
      "$virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen",
      "[pscustomobject]@{ displays=$screens; virtualScreen=[pscustomobject]@{ x=$virtual.X; y=$virtual.Y; width=$virtual.Width; height=$virtual.Height } } | ConvertTo-Json -Compress -Depth 5",
    ].join("; ");
    const result = await runCommand(windowsPowerShellCommand(script));
    if (result.error) {
      throw result.error;
    }
    return normalizeDisplayLayout(JSON.parse(result.stdout));
  }

  async click(payload: any, context: ActionContext): Promise<unknown> {
    const { button = 1 } = payload;
    const point = await resolveDisplayPoint(payload, () => this.getDisplayLayout());
    const btnMap: Record<number, string> = { 1: "left", 2: "right", 3: "middle" };
    const cursor = await runNircmd(["setcursor", String(point.x), String(point.y)]);
    if (cursor.error) throw cursor.error;
    const result = await runNircmd(["sendmouse", btnMap[button] || "left", "click"]);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, x: point.x, y: point.y };
  }

  async typeText(payload: any): Promise<unknown> {
    const result = await runNircmd(["sendkeypress", String(payload?.text ?? "")]);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async screenshot(payload: any): Promise<unknown> {
    return takeScreenshot(payload, () => this.getDisplayLayout(), (screenshotPath, display) => (
      display
        ? runNircmd([
            "savescreenshot",
            screenshotPath,
            String(display.bounds.x),
            String(display.bounds.y),
            String(display.bounds.width),
            String(display.bounds.height),
          ])
        : runNircmd(["savescreenshotfull", screenshotPath])
    ), os.tmpdir());
  }

  async displayInfo(_: any, context: ActionContext): Promise<unknown> {
    const layout = await this.getDisplayLayout();
    return displayInfoPayload(layout);
  }

  async doubleClick(payload: any): Promise<unknown> {
    const cursor = await runNircmd(["setcursor", String(Number(payload?.x)), String(Number(payload?.y))]);
    if (cursor.error) throw cursor.error;
    const result = await runNircmd(["sendmouse", "left", "dblclick"]);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async drag(payload: any): Promise<unknown> {
    const path = normalizeDragPath(payload);
    const start = path[0];
    const cursor = await runNircmd(["setcursor", String(start.x), String(start.y)]);
    if (cursor.error) throw cursor.error;
    const down = await runNircmd(["sendmouse", "left", "down"]);
    if (down.error) throw down.error;
    for (let i = 1; i < path.length; i++) {
      const move = await runNircmd(["setcursor", String(path[i].x), String(path[i].y)]);
      if (move.error) throw move.error;
    }
    const result = await runNircmd(["sendmouse", "left", "up"]);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async move(payload: any, context: ActionContext): Promise<unknown> {
    const point = await resolveDisplayPoint(payload, () => this.getDisplayLayout());
    const result = await runNircmd(["setcursor", String(point.x), String(point.y)]);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, x: point.x, y: point.y };
  }

  async keypress(payload: any): Promise<unknown> {
    const keys = normalizeKeys(payload);
    const result = await runNircmd(["sendkeypress", ...keys]);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async scroll(payload: any): Promise<unknown> {
    const { x, y, scroll_y = 0 } = payload;
    const cursor = await runNircmd(["setcursor", String(Number(x)), String(Number(y))]);
    if (cursor.error) throw cursor.error;
    if (scroll_y) {
      const result = await runNircmd(["sendmouse", "wheel", scroll_y > 0 ? "down" : "up", String(Math.abs(Math.round(scroll_y / 50)))]);
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    }
    return { stdout: cursor.stdout, stderr: cursor.stderr, exitCode: cursor.exitCode };
  }
}

export class X11DisplayBackend extends BaseDisplayBackend {
  name: DisplayBackendName = "x11";
  supportedActions: string[];
  diagnostics: ToolSet;

  constructor(tools: ToolSet = { xdotool: true, xrandr: true, xdpyinfo: true, import: true }) {
    super();
    this.diagnostics = tools;
    const hasLayoutTool = tools.xrandr || tools.xdpyinfo;
    this.supportedActions = [
      ...(hasLayoutTool ? DISPLAY_INFO_ACTIONS : []),
      ...(tools.import && hasLayoutTool ? DISPLAY_SCREENSHOT_ACTIONS : []),
      ...(tools.xdotool && hasLayoutTool ? [...DISPLAY_POINTER_ACTIONS, ...DISPLAY_KEYBOARD_ACTIONS] : []),
      ...(tools.xrandr || tools.xdpyinfo || tools.import || tools.xdotool ? DISPLAY_WAIT_ACTIONS : []),
    ];
  }

  async getDisplayLayout(): Promise<DisplayLayout> {
    if (this.diagnostics.xrandr) {
      const result = await runCommand("xrandr --listmonitors");
      const displays = parseXrandrMonitors(result.stdout);
      if (!result.error && displays.length > 0) {
        return normalizeDisplayLayout({ displays });
      }
    }

    if (!this.diagnostics.xdpyinfo) {
      throw new Error("X11 display layout requires xrandr or xdpyinfo");
    }

    const dimensions = await runCommand("xdpyinfo | grep dimensions");
    const match = dimensions.stdout.match(/dimensions:\s*(\d+)x(\d+)/);
    if (dimensions.error || !match) {
      throw dimensions.error ?? new Error(`Unable to determine display dimensions from command output: ${dimensions.stdout || dimensions.stderr || "(empty output)"}`);
    }

    return normalizeDisplayLayout({
      displays: [{ deviceName: "root", primary: true, x: 0, y: 0, width: Number(match[1]), height: Number(match[2]) }],
      virtualScreen: { x: 0, y: 0, width: Number(match[1]), height: Number(match[2]) },
    });
  }

  async click(payload: any, context: ActionContext): Promise<unknown> {
    const { button = 1 } = payload;
    const point = await resolveDisplayPoint(payload, () => this.getDisplayLayout());
    const result = await runCommand(`xdotool mousemove ${point.x} ${point.y} click ${Number(button)}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, x: point.x, y: point.y };
  }

  async typeText(payload: any): Promise<unknown> {
    const result = await runCommand(`xdotool type --delay 100 ${shellQuote(String(payload?.text ?? ""))}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async screenshot(payload: any): Promise<unknown> {
    return takeScreenshot(payload, () => this.getDisplayLayout(), (path, display) => (
      display
        ? `import -window root -crop ${display.bounds.width}x${display.bounds.height}+${display.bounds.x}+${display.bounds.y} ${shellQuote(path)}`
        : `import -window root ${shellQuote(path)}`
    ), "/tmp");
  }

  async displayInfo(_: any, context: ActionContext): Promise<unknown> {
    const layout = await this.getDisplayLayout();
    return displayInfoPayload(layout);
  }

  async doubleClick(payload: any): Promise<unknown> {
    const result = await runCommand(`xdotool mousemove ${Number(payload?.x)} ${Number(payload?.y)} click --repeat 2 1`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async drag(payload: any): Promise<unknown> {
    const path = normalizeDragPath(payload);
    const start = path[0];
    const down = await runCommand(`xdotool mousemove ${start.x} ${start.y} mousedown 1`);
    if (down.error) throw down.error;
    for (let i = 1; i < path.length; i++) {
      await runCommand(`xdotool mousemove ${path[i].x} ${path[i].y}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const up = await runCommand("xdotool mouseup 1");
    return { stdout: up.stdout, stderr: up.stderr, exitCode: up.exitCode };
  }

  async move(payload: any, context: ActionContext): Promise<unknown> {
    const point = await resolveDisplayPoint(payload, () => this.getDisplayLayout());
    const result = await runCommand(`xdotool mousemove ${point.x} ${point.y}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, x: point.x, y: point.y };
  }

  async keypress(payload: any): Promise<unknown> {
    const keys = normalizeKeys(payload);
    const result = await runCommand(`xdotool key ${shellQuote(keys.join("+"))}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async scroll(payload: any): Promise<unknown> {
    const { x, y, scroll_x = 0, scroll_y = 0 } = payload;
    const move = await runCommand(`xdotool mousemove ${Number(x)} ${Number(y)}`);
    if (move.error) throw move.error;
    await scrollXdotool(scroll_y, 4, 5);
    await scrollXdotool(scroll_x, 6, 7);
    return { exitCode: 0 };
  }
}

export class WaylandDisplayBackend extends BaseDisplayBackend {
  name: DisplayBackendName = "wayland";
  supportedActions: string[];
  diagnostics: ToolSet;
  private readonly enablePointerInput: boolean;

  constructor(tools: ToolSet = {}, options: { enablePointerInput?: boolean } = {}) {
    super();
    this.diagnostics = tools;
    this.enablePointerInput = options.enablePointerInput === true;
    const inputActions = tools.ydotool && this.enablePointerInput
      ? [
          "gui_click",
          "gui_double_click",
          "gui_move",
          "local_agent_mouse_click",
          "local_agent_mouse_move",
        ]
      : [];
    this.supportedActions = [
      ...(tools.wlrRandr ? DISPLAY_INFO_ACTIONS : []),
      ...(tools.grim ? DISPLAY_SCREENSHOT_ACTIONS : []),
      ...(tools.wtype ? ["gui_type", "gui_keypress"] : []),
      ...inputActions,
      ...(tools.wlrRandr || tools.grim || tools.wtype || inputActions.length ? DISPLAY_WAIT_ACTIONS : []),
    ];
  }

  async getDisplayLayout(): Promise<DisplayLayout> {
    const result = await runCommand("wlr-randr");
    if (result.error) {
      throw result.error;
    }

    const displays = parseWlrRandr(result.stdout);
    if (!displays.length) {
      throw new Error("Unable to determine Wayland display layout from wlr-randr output");
    }

    return normalizeDisplayLayout({ displays });
  }

  async screenshot(payload: any): Promise<unknown> {
    return takeScreenshot(payload, () => this.getDisplayLayout(), (path, display) => (
      display
        ? `grim -g ${shellQuote(`${display.bounds.x},${display.bounds.y} ${display.bounds.width}x${display.bounds.height}`)} ${shellQuote(path)}`
        : `grim ${shellQuote(path)}`
    ), "/tmp");
  }

  async displayInfo(_: any, context: ActionContext): Promise<unknown> {
    const layout = await this.getDisplayLayout();
    return displayInfoPayload(layout);
  }

  async typeText(payload: any): Promise<unknown> {
    const result = await runCommand(`wtype ${shellQuote(String(payload?.text ?? ""))}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async keypress(payload: any): Promise<unknown> {
    const keys = normalizeKeys(payload);
    const result = await runCommand(keys.map(key => `wtype -k ${shellQuote(key)}`).join(" && "));
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
  }

  async move(payload: any): Promise<unknown> {
    this.assertYdotoolEnabled();
    const result = await runCommand(`ydotool mousemove -a ${Number(payload?.x)} ${Number(payload?.y)}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, x: Number(payload?.x), y: Number(payload?.y) };
  }

  async click(payload: any): Promise<unknown> {
    this.assertYdotoolEnabled();
    const { button = 1 } = payload;
    const code = Number(button) === 3 ? "0xC1" : Number(button) === 2 ? "0xC2" : "0xC0";
    if (Number.isFinite(Number(payload?.x)) && Number.isFinite(Number(payload?.y))) {
      const move = await this.move(payload);
      if ((move as { exitCode?: number }).exitCode) {
        return move;
      }
    }
    const result = await runCommand(`ydotool click ${code}`);
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, x: Number(payload?.x), y: Number(payload?.y) };
  }

  async doubleClick(payload: any, context: ActionContext): Promise<unknown> {
    await this.move(payload);
    await this.click(payload);
    await this.click(payload);
    return { exitCode: 0 };
  }

  async scroll(): Promise<unknown> {
    this.assertYdotoolEnabled();
    throw new Error("Wayland scroll is not implemented for ydotool yet");
  }

  async drag(): Promise<unknown> {
    this.assertYdotoolEnabled();
    throw new Error("Wayland drag is not implemented for ydotool yet");
  }

  private assertYdotoolEnabled(): void {
    if (!this.enablePointerInput) {
      throw new Error("Wayland pointer input requires GAIA_ENABLE_YDOTOOL_INPUT=true and ydotool/uinput permissions");
    }
  }
}

function parseWlrRandr(stdout: string) {
  const displays: Array<{ id: string; deviceName: string; primary: boolean; x: number; y: number; width: number; height: number }> = [];
  let currentName: string | undefined;
  let position = { x: 0, y: 0 };
  let mode: { width: number; height: number } | undefined;

  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!line.startsWith(" ")) {
      if (currentName && mode) {
        displays.push({ id: `display-${displays.length + 1}`, deviceName: currentName, primary: displays.length === 0, x: position.x, y: position.y, width: mode.width, height: mode.height });
      }
      currentName = trimmed.split(" ")[0];
      position = { x: 0, y: 0 };
      mode = undefined;
      continue;
    }

    const modeMatch = trimmed.match(/^(\d+)x(\d+)\s+px.*current/);
    if (modeMatch) {
      mode = { width: Number(modeMatch[1]), height: Number(modeMatch[2]) };
    }

    const positionMatch = trimmed.match(/^Position:\s+(-?\d+),(-?\d+)/);
    if (positionMatch) {
      position = { x: Number(positionMatch[1]), y: Number(positionMatch[2]) };
    }
  }

  if (currentName && mode) {
    displays.push({ id: `display-${displays.length + 1}`, deviceName: currentName, primary: displays.length === 0, x: position.x, y: position.y, width: mode.width, height: mode.height });
  }

  return displays;
}

function normalizeKeys(payload: any): string[] {
  const keys = payload?.keys;
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new Error("No keys provided");
  }
  return keys.map(key => String(key));
}

function normalizeDragPath(payload: any): Array<{ x: number; y: number }> {
  const path = payload?.path;
  if (!Array.isArray(path) || path.length < 2) {
    throw new Error("Invalid drag path");
  }
  return path.map(point => ({ x: Number(point.x), y: Number(point.y) }));
}

async function scrollXdotool(amount: number, upBtn: number, downBtn: number): Promise<void> {
  if (!amount) return;
  const btn = amount > 0 ? downBtn : upBtn;
  const clicks = Math.abs(Math.round(amount / 50));
  for (let i = 0; i < clicks; i++) {
    await runCommand(`xdotool click ${btn}`);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

async function takeScreenshot(
  payload: any,
  getDisplayLayout: () => Promise<DisplayLayout>,
  commandFor: (path: string, display?: { id: string; deviceName?: string; primary: boolean; bounds: { x: number; y: number; width: number; height: number } }) => string | Promise<{ stdout: string; stderr: string; exitCode: number; error?: Error }>,
  tempDir: string,
): Promise<unknown> {
  const layout = await getDisplayLayout();
  const mode = payload?.mode ?? (payload?.displayId ? "display" : "all_displays");
  const requestedDisplays = mode === "all_displays"
    ? layout.displays
    : layout.displays.filter((display) => (
        payload?.displayId
          ? display.id === payload.displayId || display.deviceName === payload.displayId
          : display.primary
      ));
  const displays = requestedDisplays.length > 0 ? requestedDisplays : layout.displays.slice(0, 1);
  const screenshots = [];
  let stdout = "";
  let stderr = "";

  if (mode === "virtual") {
    const screenshotPath = joinTempPath(tempDir, `screenshot_${randomUUID()}_virtual.png`);
    const result = await runScreenshotCommand(commandFor(screenshotPath));
    stdout += result.stdout;
    stderr += result.stderr;
    if (result.error) throw result.error;
    const img = await fs.readFile(screenshotPath);
    await fs.unlink(screenshotPath).catch(() => {});
    screenshots.push({
      displayId: "virtual",
      primary: false,
      bounds: layout.virtualScreen,
      width: layout.virtualScreen.width,
      height: layout.virtualScreen.height,
      image: img.toString("base64"),
    });
  } else {
    for (const display of displays) {
      const screenshotPath = joinTempPath(tempDir, `screenshot_${randomUUID()}.png`);
      const result = await runScreenshotCommand(commandFor(screenshotPath, display));
      stdout += result.stdout;
      stderr += result.stderr;
      if (result.error) throw result.error;
      const img = await fs.readFile(screenshotPath);
      await fs.unlink(screenshotPath).catch(() => {});
      screenshots.push({
        displayId: display.id,
        deviceName: display.deviceName,
        primary: display.primary,
        bounds: display.bounds,
        width: display.bounds.width,
        height: display.bounds.height,
        image: img.toString("base64"),
      });
    }
  }

  return {
    stdout,
    stderr,
    exitCode: 0,
    image: screenshots[0]?.image ?? null,
    screenshots,
    displays: layout.displays,
    virtualScreen: layout.virtualScreen,
  };
}

function runNircmd(args: string[]) {
  return runExecutable("nircmd", args);
}

function joinTempPath(tempDir: string, filename: string): string {
  return path.join(tempDir, filename);
}

async function runScreenshotCommand(
  command: string | Promise<{ stdout: string; stderr: string; exitCode: number; error?: Error }>,
) {
  if (typeof command === "string") {
    return runCommand(command);
  }

  return command;
}

function displayInfoPayload(layout: DisplayLayout): unknown {
  const primary = layout.displays.find((display) => display.primary) ?? layout.displays[0];
  return {
    width: primary?.bounds.width ?? layout.virtualScreen.width,
    height: primary?.bounds.height ?? layout.virtualScreen.height,
    displays: layout.displays,
    virtualScreen: layout.virtualScreen,
    stdout: JSON.stringify(layout),
    stderr: "",
    exitCode: 0,
  };
}
