import { requireCode, field } from '../../../modules/code/domain/Session.js';

export type BrowserKind = 'workspace' | 'private' | 'chrome' | 'computer';

export interface Target {
  id: string;
  kind: BrowserKind;
  label: string;
  origins?: string[];
  hint?: string;
}

export interface Size {
  width: number;
  height: number;
}

export interface Frame extends Size {
  address: string;
  jpeg?: string;
  page?: string;
  elements?: { role: string; name: string; x: number; y: number }[];
  tabs?: { id: string; title: string; active: boolean }[];
}

export interface Command {
  op: string;
  address?: string;
  tabId?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  text?: string;
  key?: string;
}

export interface BrowserDriver {
  readonly actions: readonly string[];
  readonly returnBy?: number;
  readonly workspaceRevision?: string;
  control?(actor: 'human' | 'agent'): void;
  perform(command: Command): Promise<Frame>;
  close(): Promise<void>;
}

export const pageActions = ['click', 'scroll', 'key', 'text', 'back', 'forward', 'reload', 'resize'];
export const tabActions = ['navigate', 'newTab', 'closeTab', 'selectTab'];

const keys = new Set([
  'Enter',
  'Tab',
  'Shift+Tab',
  'Escape',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Space',
]);

export function integer(value: unknown, min: number, max: number) {
  requireCode(
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max,
    'Value is outside the available range.',
  );
  return value;
}

export function size(input: Partial<Size>): Size {
  const width = integer(input.width ?? 1024, 160, 4096);
  const height = integer(input.height ?? 720, 160, 4096);
  const scale = Math.min(1, Math.sqrt(8388608 / (width * height)));
  return { width: Math.floor(width * scale), height: Math.floor(height * scale) };
}

export function website(address: unknown, origins?: string[]) {
  const raw = field(address, 2048);
  requireCode(URL.canParse(raw), 'Enter a complete approved URL.');
  const url = new URL(raw);
  requireCode(
    url.protocol === 'https:' && !url.username && !url.password && origins?.includes(url.origin),
    'Choose an approved website.',
    403,
  );
  return url.href;
}

// Construct a fresh packet. Never pass a caller's protocol fields into the driver.
export function command(input: Command, frame: Size, target: Target): Command {
  const op = field(input.op, 24);
  switch (op) {
    case 'click':
    case 'scroll': {
      const x = integer(input.x, 0, frame.width - 1);
      const y = integer(input.y, 0, frame.height - 1);
      if (op === 'click') return { op, x, y };
      return {
        op,
        x,
        y,
        deltaX: integer(input.deltaX ?? 0, -1200, 1200),
        deltaY: integer(input.deltaY, -1200, 1200),
      };
    }
    case 'text':
      requireCode(
        typeof input.text === 'string' &&
          input.text.length &&
          input.text.length <= 1024 &&
          !/[\p{Cc}\p{Cs}]/u.test(input.text),
        'Use up to 1,024 printable characters.',
      );
      return { op, text: input.text };
    case 'key':
      requireCode(input.key && keys.has(input.key), 'Unsupported key.');
      return { op, key: input.key };
    case 'resize':
      return { op, ...size(input) };
    case 'navigate':
    case 'newTab':
      return { op, address: website(input.address, target.origins) };
    case 'selectTab':
    case 'closeTab':
      return { op, tabId: field(input.tabId, 80) };
    default:
      requireCode(['read', 'back', 'forward', 'reload'].includes(op), 'Unsupported browser command.');
      return { op };
  }
}
