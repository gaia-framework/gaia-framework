import type { WorkspaceGuiCommand, WorkspaceGuiInput, WorkspaceGuiInputRequest, WorkspaceGuiView } from '@gaia-framework/browser-sdk';
import { getWebSocketRouteUrl } from '../../../utils/websocketUtils';

type Reply = { result?: unknown; error?: string; skipped?: boolean };
type Pending = (reply?: Reply) => void;
export const skippedWheelSuccessor = Symbol('skippedWheelSuccessor');
export type DesktopKeyInput = Extract<WorkspaceGuiInput, { action: 'gui_type' | 'gui_keypress' }>;
function commandResult(value: unknown, action: WorkspaceGuiInput['action']): WorkspaceGuiCommand {
  const result = value as Partial<WorkspaceGuiCommand> | undefined;
  if (!result || result.action !== action || typeof result.commandId !== 'string' || typeof result.success !== 'boolean')
    throw new Error('Unconfirmed desktop input');
  return result as WorkspaceGuiCommand;
}

/** HTTP is available until the authenticated socket confirms the same takeover. Once sent,
 * an uncertain operation can only use the existing receipt recovery path. */
export class DesktopInputChannel {
  private socket?: WebSocket;
  private ready = false;
  private supportsWheelSuccessor = false;
  private wheel?: string;
  private disposed = false;
  private retryMs = 1000;
  private reconnect?: ReturnType<typeof setTimeout>;
  private pendingDragSamples = 0;
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly workspaceId: string, private readonly view: WorkspaceGuiView, private readonly epoch: number) {
    this.connect();
  }

  input(body: WorkspaceGuiInputRequest, signal: AbortSignal): Promise<WorkspaceGuiCommand> | undefined {
    const reply = this.request('input', { operationId: body.operationId, expectedRevision: body.expectedRevision, input: body.input }, signal);
    this.wheel = reply && body.input.action === 'gui_scroll' && this.supportsWheelSuccessor ? body.operationId : undefined;
    return reply?.then(value => commandResult(value, body.input.action)).finally(() => {
      if (this.wheel === body.operationId) this.wheel = undefined;
    });
  }

  afterWheel(afterOperationId: string, operationId: string, input: DesktopKeyInput, signal: AbortSignal) {
    if (this.wheel !== afterOperationId || !this.supportsWheelSuccessor || signal.aborted) return;
    const reply = this.request('afterWheel', { afterOperationId, operationId, input }, signal);
    if (!reply) return;
    this.wheel = undefined;
    return reply.then((value): WorkspaceGuiCommand | typeof skippedWheelSuccessor =>
      value === skippedWheelSuccessor ? value : commandResult(value, input.action));
  }

  drag(body: object, signal: AbortSignal): Promise<{ accepted: boolean }> | undefined {
    // A late progress reply can outlive its gesture. Keep one of the four socket slots
    // available for the next ordered input, even when two gestures overlap here.
    if (this.pendingDragSamples >= 3) return Promise.resolve({ accepted: false });
    const reply = this.request('drag', body, signal);
    if (!reply) return;
    this.pendingDragSamples++;

    return reply.then(result => ({ accepted: (result as { accepted?: boolean })?.accepted === true }))
      .finally(() => { this.pendingDragSamples--; });
  }

  private connect(): void {
    let ws: WebSocket;
    try {
      const url = new URL(getWebSocketRouteUrl('session'));
      url.searchParams.set('desktopInput', '1');
      ws = new WebSocket(url);
    } catch { return; }
    this.socket = ws;
    let supported = false;
    const deadline = setTimeout(() => ws.close(), 7000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'bind', workspaceId: this.workspaceId, view: this.view, epoch: this.epoch }));
    ws.onmessage = event => {
      if (this.disposed || ws !== this.socket || typeof event.data !== 'string') return;
      try {
        const reply = JSON.parse(event.data);
        if (reply.type === 'desktop.ready') {
          clearTimeout(deadline);
          this.ready = supported = true;
          this.supportsWheelSuccessor = reply.wheelSuccessor === true;
          this.retryMs = 1000;
        } else if (reply.type === 'desktop.result') this.pending.get(reply.id)?.(reply);
        else ws.close();
      } catch { ws.close(); }
    };
    ws.onclose = event => {
      clearTimeout(deadline);
      if (ws !== this.socket) return;
      this.ready = false;
      this.supportsWheelSuccessor = false;
      this.wheel = undefined;
      for (const complete of this.pending.values()) complete();
      if (!this.disposed && (supported || event.code === 1006 || event.code === 1012)) {
        this.reconnect = setTimeout(() => this.connect(), this.retryMs);
        this.retryMs = Math.min(30_000, this.retryMs * 2);
      }
    };
  }

  private request(type: string, body: object, signal: AbortSignal): Promise<unknown> | undefined {
    const ws = this.socket;
    if (!ws || !this.ready || ws.readyState !== WebSocket.OPEN) return;
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const abort = () => complete();
      const complete: Pending = reply => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.pending.delete(id);
        if (!reply || reply.error) reject(new Error('Desktop input requires its original receipt'));
        else if (reply.skipped === true && type === 'afterWheel' && reply.result === undefined) resolve(skippedWheelSuccessor);
        else resolve(reply.result);
      };
      const timer = setTimeout(abort, 16_000);
      this.pending.set(id, complete);
      signal.addEventListener('abort', abort, { once: true });
      try { ws.send(JSON.stringify({ type, id, body })); } catch { abort(); }
    });
  }

  close(): void {
    this.disposed = true;
    this.ready = false;
    clearTimeout(this.reconnect);
    for (const complete of this.pending.values()) complete();
    this.socket?.close();
  }
}
