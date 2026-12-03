import { ActionContext } from "../types.js";

export type DisplayBackendName = "windows" | "x11" | "wayland" | "headless";

export type DisplayBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DisplayInfo = {
  id: string;
  deviceName?: string;
  primary: boolean;
  bounds: DisplayBounds;
};

export type DisplayLayout = {
  displays: DisplayInfo[];
  virtualScreen: DisplayBounds;
};

export type DisplayCommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  error?: Error;
};

export const DISPLAY_SCREENSHOT_ACTIONS = [
  "gui_screenshot",
  "local_agent_take_screenshot",
] as const;

export const DISPLAY_INFO_ACTIONS = [
  "gui_display_info",
  "local_agent_get_display_info",
] as const;

export const DISPLAY_POINTER_ACTIONS = [
  "gui_click",
  "gui_double_click",
  "gui_drag",
  "gui_move",
  "gui_scroll",
  "local_agent_mouse_click",
  "local_agent_mouse_move",
] as const;

export const DISPLAY_KEYBOARD_ACTIONS = [
  "gui_type",
  "gui_keypress",
  "local_agent_type_text",
  "local_agent_keypress",
] as const;

export const DISPLAY_WAIT_ACTIONS = [
  "gui_wait",
] as const;

export const DISPLAY_GUI_ACTIONS = [
  ...DISPLAY_SCREENSHOT_ACTIONS,
  ...DISPLAY_INFO_ACTIONS,
  ...DISPLAY_POINTER_ACTIONS,
  ...DISPLAY_KEYBOARD_ACTIONS,
  ...DISPLAY_WAIT_ACTIONS,
] as const;

export type DisplayGuiAction = typeof DISPLAY_GUI_ACTIONS[number];

export interface DisplayBackend {
  name: DisplayBackendName;
  supportedActions: string[];
  diagnostics?: Record<string, boolean | string | undefined>;

  getDisplayLayout(context: ActionContext): Promise<DisplayLayout>;
  click(payload: any, context: ActionContext): Promise<unknown>;
  typeText(payload: any, context: ActionContext): Promise<unknown>;
  screenshot(payload: any, context: ActionContext): Promise<unknown>;
  displayInfo(payload: any, context: ActionContext): Promise<unknown>;
  doubleClick(payload: any, context: ActionContext): Promise<unknown>;
  drag(payload: any, context: ActionContext): Promise<unknown>;
  move(payload: any, context: ActionContext): Promise<unknown>;
  keypress(payload: any, context: ActionContext): Promise<unknown>;
  wait(payload: any, context: ActionContext): Promise<unknown>;
  scroll(payload: any, context: ActionContext): Promise<unknown>;
}

export interface DisplayBackendDetection {
  backend: DisplayBackend;
  reason: string;
}
