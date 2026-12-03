const width = 1280, height = 800;
export const PRIVATE_DISPLAY = { width, height, bounds: { x: 0, y: 0, width, height } };
export const PRIVATE_GUI_ACTIONS = ['gui_click', 'gui_double_click', 'gui_move', 'gui_drag', 'gui_scroll',
  'gui_type', 'gui_keypress', 'gui_wait', 'gui_screenshot', 'gui_display_info'] as const;

export type PrivateGuiCommand = { action: string; payload: Record<string, unknown> };

const validators: Record<string, (payload: Record<string, unknown>) => void> = {
  gui_click: payload => {
    keys(payload, ['x', 'y', 'button', 'displayId']);
    point(payload);
    display(payload);
    optionalInteger(payload.button, 1, 3);
  },
  gui_move: pointer, gui_double_click: pointer,
  gui_drag: payload => {
    keys(payload, ['path', 'interactive', 'buttonEdges']);
    drag(payload.path);
    if (payload.buttonEdges !== undefined) {
      requireValue(payload.interactive === true);
      validateButtonEdges(payload.buttonEdges);
    }
    requireValue(payload.interactive === undefined || (payload.interactive === true && (payload.path as unknown[]).length === 2));
  },
  gui_scroll: payload => {
    keys(payload, ['x', 'y', 'scroll_x', 'scroll_y']);
    point(payload);
    optionalInteger(payload.scroll_x, -100, 100);
    optionalInteger(payload.scroll_y, -100, 100);
  },
  gui_type: payload => {
    keys(payload, ['text']);
    requireValue(typeof payload.text === 'string' && payload.text.length <= 10_000
      && !payload.text.includes('\0'));
  },
  gui_keypress: payload => {
    keys(payload, ['keys']);
    keyChord(payload.keys);
  },
  gui_wait: payload => {
    keys(payload, ['ms']);
    integer(payload.ms ?? 1000, 0, 5000);
  },
  gui_screenshot: payload => {
    keys(payload, ['mode', 'displayId']);
    display(payload);
    const { mode } = payload;
    requireValue(mode === undefined || mode === 'display' || mode === 'all_displays' || mode === 'virtual');
  },
  gui_display_info: payload => keys(payload, []),
};

/** This adapter intentionally accepts only its single fixed, workload-owned X11 display. */
export function privateGuiCommand(action: string, value: unknown): PrivateGuiCommand {
  const payload = record(value ?? {});
  const validate = Object.hasOwn(validators, action) ? validators[action] : undefined;
  if (!validate) throw new Error('Unsupported private GUI action');
  validate(payload);
  return { action, payload: structuredClone(payload) };
}

function pointer(payload: Record<string, unknown>): void {
  keys(payload, ['x', 'y', 'displayId']);
  point(payload);
  display(payload);
}

export function validateButtonEdges(value: unknown): asserts value is Array<{ x: number; y: number }> {
  requireValue(Array.isArray(value) && value.length <= 16);
  for (const edge of value as unknown[]) {
    const item = record(edge);
    keys(item, ['x', 'y']);
    point(item);
  }
}

function drag(value: unknown): void {
  requireValue(Array.isArray(value) && value.length >= 2 && value.length <= 256);
  for (const candidate of value as unknown[]) {
    const item = record(candidate);
    keys(item, ['x', 'y']);
    point(item);
  }
}

function keyChord(value: unknown): void {
  requireValue(Array.isArray(value) && value.length > 0 && value.length <= 16);
  for (const key of value as unknown[]) requireValue(typeof key === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(key));
}

function point(value: Record<string, unknown>): void {
  integer(value.x, 0, width - 1);
  integer(value.y, 0, height - 1);
}

function display(value: Record<string, unknown>): void {
  requireValue(value.displayId === undefined || value.displayId === 'display-1' || value.displayId === 'screen');
}

function record(value: unknown): Record<string, unknown> {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function keys(value: Record<string, unknown>, allowed: string[]): void { requireValue(Object.keys(value).every(key => allowed.includes(key))); }

function integer(value: unknown, min: number, max: number): void { requireValue(Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max); }

function optionalInteger(value: unknown, min: number, max: number): void {
  if (value !== undefined) integer(value, min, max);
}

function requireValue(condition: boolean): void { if (!condition) throw new Error('Invalid private GUI payload'); }
