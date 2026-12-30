import type { CodeClient, DebugState, ShellOutput } from '@gaia-framework/code-preview-client';

export type Viewport = { width: number; height: number };
export const desktop = { width: 1280, height: 720 };

// The guest's dimensions are CSS pixels, independent of the host display scale
// and of any compression or downsampling applied to a returned JPEG.
export function fitViewport(width: number, height: number): Viewport {
  const scale = Math.min(1, 4096 / width, 4096 / height, Math.sqrt(8388608 / (width * height)));
  return {
    width: Math.max(160, Math.floor(width * scale)),
    height: Math.max(160, Math.floor(height * scale)),
  };
}

export function viewportOf(debug?: DebugState): Viewport {
  return debug?.viewportWidth && debug.viewportHeight
    ? { width: debug.viewportWidth, height: debug.viewportHeight }
    : desktop;
}

export function dimensionsMatch(a?: Viewport, b?: Viewport) {
  return a?.width === b?.width && a?.height === b?.height;
}

export function idleHint(seconds?: number) {
  if (!seconds) return 'Session duration depends on the host.';
  const duration = seconds % 60 ? seconds + 's' : seconds / 60 + ' min';
  return 'Ends after ' + duration + ' of inactivity.';
}

export function renewalDelay(seconds?: number) {
  return seconds && seconds > 0 ? Math.min(60000, seconds * 500) : undefined;
}

export const keys = [
  'Tab',
  'Shift+Tab',
  'Enter',
  'Escape',
  'Space',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Home',
  'End',
] as const;

type Point = { x: number; y: number };

export type BrowserInput =
  | ({ operation: 'resize' } & Viewport)
  | { operation: 'text'; text: string }
  | { operation: 'key'; key: (typeof keys)[number] }
  | { operation: 'back' | 'forward' | 'reload' }
  | ({ operation: 'scroll'; deltaX: number; deltaY: number } & Point);

type Command =
  | { action: 'capture' | 'stop' | 'continue' | 'read' }
  | ({ action: 'click' } & Point)
  | ({ action: 'browserInput' } & BrowserInput);

export function point(
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  x: number,
  y: number,
  viewport: Viewport = desktop,
) {
  const u = (x - rect.left) / rect.width;
  const v = (y - rect.top) / rect.height;
  if (u >= 0 && u < 1 && v >= 0 && v < 1) {
    return { x: Math.floor(u * viewport.width), y: Math.floor(v * viewport.height) };
  }
}

export function printable(text: string) {
  return text.length > 0 && text.length <= 1024 && !/[\p{Cc}\p{Cs}]/u.test(text);
}

export function delta(pixels: number) {
  return Math.max(-1200, Math.min(1200, Math.round(pixels)));
}

export function active(shell?: ShellOutput) {
  const debug = shell?.debug;
  return debug && !['error', 'ended'].includes(debug.state) ? debug : undefined;
}

export function supportsInput(shell?: ShellOutput) {
  const debug = active(shell);
  return (
    debug?.runtime === 'browser' &&
    debug.browserInput !== false &&
    !!shell?.adapters?.some(
      (adapter) => adapter.id === 'browser' && adapter.features.includes('browserInput'),
    )
  );
}

export function resizable(shell?: ShellOutput) {
  const debug = active(shell);
  return (
    supportsInput(shell) &&
    !!debug?.viewportWidth &&
    !!debug.viewportHeight &&
    !!shell?.adapters?.some((a) => a.id === 'browser' && a.features.includes('browserViewport'))
  );
}

export type BrowserView = {
  shell?: ShellOutput;
  pending?: 'open' | 'start' | 'stop' | 'refresh' | 'input' | 'close' | 'resize' | 'sync';
  error?: string;
};

// The last image may predate a click, a changed viewport or a navigation.
// Preserve the lease and its sequence without making an old image actionable.
export function withoutFrame(shell: ShellOutput): ShellOutput {
  if (shell.debug?.runtime !== 'browser') return shell;
  return { ...shell, debug: { ...shell.debug, screenshot: undefined, page: undefined } };
}

export function expired(error: unknown) {
  return (error as { status?: number } | undefined)?.status === 409;
}

function repeats(previous: Command | undefined, next: Command) {
  if (previous?.action === 'click' && next.action === 'click')
    return previous.x === next.x && previous.y === next.y;
  if (previous?.action !== 'browserInput' || next.action !== 'browserInput') return false;
  if (next.operation === 'key')
    return previous.operation === 'key' && previous.key === 'Enter' && next.key === 'Enter';
  return ['reload', 'back', 'forward'].includes(next.operation) && previous.operation === next.operation;
}

// Coalesce bursts without reordering clicks, key presses or changes in scroll target.
function enqueue(queue: Command[], command: Command) {
  const prev = queue.at(-1);
  if (prev?.action === 'browserInput' && command.action === 'browserInput') {
    if (prev.operation === 'text' && command.operation === 'text' && printable(prev.text + command.text)) {
      prev.text += command.text;
      return;
    }
    if (
      prev.operation === 'scroll' &&
      command.operation === 'scroll' &&
      prev.x === command.x &&
      prev.y === command.y
    ) {
      prev.deltaX = delta(prev.deltaX + command.deltaX);
      prev.deltaY = delta(prev.deltaY + command.deltaY);
      if (!prev.deltaX && !prev.deltaY) queue.pop();
      return;
    }
  }
  queue.push(command);
}

// One outstanding request per shell. A capture also consumes a sequence number.
// Never retry input after an uncertain response, even when the next read succeeds.
export class BrowserSession {
  private readonly api: Pick<CodeClient, 'shell'>;
  private readonly task: string;
  private notify?: (view: BrowserView) => void;
  private readonly queue: Command[] = [];
  private readonly lifetime = new AbortController();
  private view: BrowserView = {};
  private inFlight?: Command;

  constructor(api: Pick<CodeClient, 'shell'>, task: string, notify: (view: BrowserView) => void) {
    this.api = api;
    this.task = task;
    this.notify = notify;
  }

  dispose() {
    this.lifetime.abort();
    this.queue.length = 0;
    this.inFlight = undefined;
    this.view = {};
    this.notify = undefined;
  }

  private get closed() {
    return this.lifetime.signal.aborted;
  }

  private update(view: BrowserView) {
    if (!this.closed) {
      this.view = view;
      this.notify?.(view);
    }
  }

  // Synchronize with the same lease before capturing. A lost response can
  // hide a change in sequence number, even for a frame request.
  private async check(
    shell: ShellOutput,
    { interruption, requested }: { interruption?: string; requested?: 'stop' | 'close' } = {},
  ) {
    if (this.closed) return;
    const snapshot = withoutFrame(shell);
    this.update({ shell: snapshot, pending: 'sync' });
    try {
      const result = await this.api.shell(this.task, { op: 'read', id: shell.id }, this.lifetime.signal);
      if (this.closed) return;
      if (requested) {
        const closing = this.applyRequest(shell, result, requested);
        if (closing) await closing;
        return;
      }
      if (interruption) {
        this.update({ shell: withoutFrame(result), error: interruption });
      } else if (result.debug?.runtime === 'browser' && result.debug.state === 'running') {
        this.update({ shell: withoutFrame(result) });
        this.send({ action: 'capture' });
      } else this.update({ shell: result });
    } catch (error) {
      if (expired(error)) {
        this.update({ error: 'This snapshot ended. Run the app to open a new one.' });
        return;
      }
      this.update({
        shell: snapshot,
        error: requested
          ? 'Could not verify the session. Nothing was stopped. Check your connection and try again.'
          : (interruption ?? 'Connection interrupted. Check the session before trying again.'),
      });
    }
  }

  private applyRequest(shell: ShellOutput, result: ShellOutput, requested: 'stop' | 'close') {
    // An explicit stop must work even when taking a screenshot fails.
    // Never target another lease or a different app opened from Terminal.
    if (result.id !== shell.id || result.revision !== shell.revision) {
      this.update({ error: 'The snapshot changed. Open or resume it to check its status.' });
      return;
    }
    const current = active(result);
    if (result.sequence !== shell.sequence) {
      this.update({
        shell: withoutFrame(result),
        error: 'The session changed. Check its status before continuing.',
      });
    } else if (requested === 'stop' && !current) {
      this.update({ shell: withoutFrame(result) });
    } else if (
      requested === 'stop' &&
      current?.runtime === 'browser' &&
      current.path === shell.debug?.path
    ) {
      this.update({ shell: withoutFrame(result) });
      this.send({ action: 'stop' });
    } else if (requested === 'close' && result.debugOnly && !current) {
      this.update({ shell: result });
      return this.endPreview();
    } else {
      this.update({
        shell: withoutFrame(result),
        error: 'The active app changed. Check the session before continuing.',
      });
    }
  }

  async refresh() {
    const { shell, pending } = this.view;
    if (shell && !pending) await this.check(shell);
  }

  resume() {
    if (active(this.view.shell)?.runtime === 'browser' && !this.view.error) void this.refresh();
  }

  async connect(
    version: number,
    options: { revision?: string; path?: string; lease?: string; viewport?: Viewport } = {},
  ) {
    if (this.closed || this.view.pending) return;
    const { revision, path, lease, viewport } = options;
    this.update({ shell: lease ? this.view.shell : undefined, pending: path ? 'start' : 'open' });
    let shell = lease ? this.view.shell : undefined;
    try {
      shell = await this.api.shell(
        this.task,
        lease ? { op: 'read', id: lease } : { op: 'open', version, debugOnly: true },
        lease ? this.lifetime.signal : undefined,
      );
      if (this.closed) return;
      const browser = shell.adapters?.find((adapter) => adapter.id === 'browser');
      if (path && !active(shell) && shell.dap && browser && revision === shell.revision) {
        shell = await this.api.shell(this.task, {
          op: 'debug',
          id: shell.id,
          sequence: shell.sequence,
          action: 'start',
          runtime: 'browser',
          mode: 'run',
          ...(browser.features.includes('browserViewport') ? viewport : undefined),
          path,
          lines: [],
        });
      }
      // A fresh capture is queued synchronously so a stop can supersede pending input.
      const stopping = this.connected(shell);
      if (stopping) await stopping;
    } catch (error) {
      const checking = this.connectionFailed(error, shell, lease, path);
      if (checking) await checking;
    }
  }

  private connected(shell: ShellOutput) {
    if (this.queue[0]?.action === 'stop' && active(shell)?.runtime === 'browser') {
      this.update({ shell, pending: 'stop' });
      return this.drain();
    }
    this.queue.length = 0;
    if (active(shell)?.runtime === 'browser' && shell.debug?.state === 'running') {
      // A resumed lease may contain a capture from before the pane closed.
      this.update({ shell: withoutFrame(shell) });
      this.send({ action: 'capture' });
    } else this.update({ shell });
  }

  private connectionFailed(error: unknown, shell?: ShellOutput, lease?: string, path?: string) {
    this.queue.length = 0;
    if (expired(error) && lease) {
      this.update({ error: 'This snapshot ended. Run the app to open a new one.' });
    } else if (shell) {
      return this.check(shell, {
        interruption: path
          ? 'Launch unconfirmed. Check the running app before starting again.'
          : 'Could not confirm the page state.',
      });
    } else if (!lease && (error as { status?: number } | undefined)?.status === 422) {
      this.update({ error: 'This server cannot start a browser preview. Check the configured debugger images.' });
    } else {
      this.update({
        error: 'Could not confirm the browser connection. Open or resume the snapshot to check its status.',
      });
    }
  }

  async endPreview() {
    const { shell, pending } = this.view;
    if (this.closed || !shell?.debugOnly || pending || active(shell)) return;
    if (this.view.error) {
      await this.check(shell, { requested: 'close' });
      return;
    }
    this.update({ shell, pending: 'close' });
    try {
      await this.api.shell(this.task, { op: 'close', id: shell.id, sequence: shell.sequence });
      this.update({});
    } catch {
      await this.check(shell, {
        interruption: 'The preview session may still be open. Check its status before trying again.',
      });
    }
  }

  send(command: Command) {
    const { shell, pending, error } = this.view;
    const debug = active(shell);
    if (this.closed || debug?.runtime !== 'browser' || pending === 'stop' || pending === 'sync') return false;
    if (error) {
      if (!shell || pending) return false;
      return this.retryRead(shell, command);
    }
    if (command.action === 'stop') this.queue.length = 0;
    else if (!this.canQueue(command, debug)) return false;
    enqueue(this.queue, command);
    if (!pending) void this.drain();
    else if (command.action === 'stop') this.update({ shell, pending: 'stop' });
    return true;
  }

  private retryRead(shell: ShellOutput, command: Command) {
    if (command.action === 'stop') void this.check(shell, { requested: 'stop' });
    else if (command.action === 'capture') void this.refresh();
    else return false;
    return true;
  }

  private canQueue(command: Command, debug: DebugState) {
    const { shell, pending } = this.view;
    if (repeats(this.queue.at(-1) ?? this.inFlight, command)) return false;
    if (command.action === 'read') return !pending;
    if (command.action === 'continue') return debug.state === 'paused';
    if (debug.state !== 'running') return false;
    if (command.action === 'capture') return !pending;
    if (command.action === 'click') return pending !== 'resize';
    if (command.action !== 'browserInput' || !supportsInput(shell)) return false;
    if (command.operation === 'resize') return !pending && resizable(shell);
    return command.operation !== 'scroll' || pending !== 'resize';
  }

  private async drain() {
    let shell = this.view.shell;
    if (!shell) return;
    while (!this.closed && this.queue.length) {
      const command = this.queue.shift()!;
      const pending = operationStatus(command);
      this.inFlight = command;
      this.update({ shell, pending });
      try {
        shell = await this.api.shell(
          this.task,
          command.action === 'read'
            ? { op: 'read', id: shell.id }
            : {
                op: 'debug',
                id: shell.id,
                sequence: shell.sequence,
                ...command,
              },
          // Reads and frame refreshes may stop with the pane. Issued gestures
          // and lifecycle commands must finish, even when the user switches tabs.
          command.action === 'read' || command.action === 'capture' ? this.lifetime.signal : undefined,
        );
        this.reconcileQueue(shell);
      } catch {
        this.queue.length = 0;
        if (this.closed) return;
        await this.check(shell, {
          interruption:
            pending === 'refresh' || pending === 'resize'
              ? 'The page could not be refreshed. Check the current view to continue.'
              : 'Action unconfirmed. It may have taken effect. Refresh the view before continuing.',
        });
        return;
      } finally {
        this.inFlight = undefined;
      }
    }
    this.update({ shell });
  }

  private reconcileQueue(shell: ShellOutput) {
    const current = active(shell);
    if (current?.runtime !== 'browser' || current.state !== 'running') {
      if (!current || this.queue[0]?.action !== 'stop') this.queue.length = 0;
    }
  }
}

function operationStatus(command: Command) {
  if (command.action === 'capture' || command.action === 'read') return 'refresh';
  if (command.action === 'stop') return 'stop';
  if (command.action === 'browserInput' && command.operation === 'resize') return 'resize';
  return 'input';
}
