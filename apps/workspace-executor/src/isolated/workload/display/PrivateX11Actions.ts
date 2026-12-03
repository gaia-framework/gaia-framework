import { setTimeout as delay } from 'node:timers/promises';
import type { ActionContext, ActionHandler } from '@gaia-framework/action-executor-core';
import { PRIVATE_DISPLAY, PRIVATE_GUI_ACTIONS, privateGuiCommand, type PrivateGuiCommand } from './PrivateGuiPayload.js';
import { PrivateGuiExitUnconfirmedError, PrivateGuiProcesses, type PrivateDisplayProcess } from './PrivateGuiProcesses.js';
export type { PrivateDisplayProcess } from './PrivateGuiProcesses.js';

import { OrderedPointerGesture } from './OrderedPointerGesture.js';

const maximumPngBytes = 4 * 1024 * 1024;
const display = { id: 'display-1', deviceName: 'screen', primary: true, bounds: PRIVATE_DISPLAY.bounds };

/** No resolver, shell, host display, debug port or secondary transport fallback. */
export class PrivateX11Actions {
  private gesture?: OrderedPointerGesture;
  private held?: { id: string; sequence: number; x: number; y: number; release: boolean; updated: number };
  private active = false;
  private failed = false;

  constructor(private readonly unavailable: () => void, private readonly processes: PrivateDisplayProcess = new PrivateGuiProcesses()) { }

  handlers(): Record<string, ActionHandler> {
    const actions: Record<string, ActionHandler> = Object.fromEntries(PRIVATE_GUI_ACTIONS.map(action => [action, (payload: unknown, context: ActionContext) => this.handle(action, payload, context)]));
    return {
      ...actions, gui_drag_progress: async (value, context) => {
        const sample = value as { dragId?: unknown; sequence?: number; x?: number; y?: number; release?: unknown; buttonEdges?: unknown } | undefined;
        const drag = this.held;
        const valid = !!(context.env.permissions?.gui && sample
          && Number.isSafeInteger(sample.sequence) && sample.sequence! > 0
          && Number.isInteger(sample.x) && sample.x! >= 0 && sample.x! < PRIVATE_DISPLAY.width
          && Number.isInteger(sample.y) && sample.y! >= 0 && sample.y! < PRIVATE_DISPLAY.height && typeof sample.release === 'boolean');
        const accepted = valid && sample && this.gesture && sample.dragId === this.gesture.id
          ? this.gesture.sample(sample.sequence!, { x: sample.x!, y: sample.y! }, sample.release === true, sample.buttonEdges)
          : !!(valid && drag && !drag.release && sample?.dragId === drag.id && sample.buttonEdges === undefined && sample.sequence! > drag.sequence);
        if (accepted && drag && sample) Object.assign(drag, {
          sequence: sample.sequence, x: sample.x, y: sample.y,
          release: sample.release, updated: performance.now()
        });
        context.sendResp({ id: context.messageId, action: 'gui_drag_progress', success: true, payload: { accepted } });
      }
    };
  }

  private async handle(action: string, value: unknown, context: ActionContext): Promise<void> {
    let acquired = false;
    try {
      if (context.env.permissions?.gui !== true) throw new Error('Private GUI permission required');
      const command = privateGuiCommand(action, value);
      context.env.abortSignal?.throwIfAborted();
      if (this.failed) throw new Error('Private display is unavailable');
      if (this.active) throw new Error('Private display is busy');
      this.active = acquired = true;
      const deadline = AbortSignal.timeout(15_000);
      const signal = context.env.abortSignal ? AbortSignal.any([context.env.abortSignal, deadline]) : deadline;
      const payload = await this.perform(command, signal, context.messageId);
      signal.throwIfAborted();
      if (payload === 'drag-expired') {
        context.sendResp({ id: context.messageId, action, success: false, error: 'Drag released after its contact deadline' });
      } else context.sendResp({ id: context.messageId, action, success: true, payload });
    } catch (error) {
      this.failAction(error, acquired, action, context);
    } finally { if (acquired) this.active = false; }
  }

  private failAction(error: unknown, acquired: boolean, action: string, context: ActionContext): void {
    // A killed input process may have pressed a key/button. Drain the workload rather than reuse uncertain display state.
    if (acquired && !this.failed) {
      this.failed = true;
      this.unavailable();
    }
    // Do not throw through ActionExecutorCore: it would turn uncertainty into a terminal response.
    // Returning without a result makes WorkloadActionServer close the request with its claim unresolved.
    if (error instanceof PrivateGuiExitUnconfirmedError) return;
    const cancelled = context.env.abortSignal?.aborted === true;
    context.sendResp({
      id: context.messageId, action, success: false,
      error: cancelled ? 'Private GUI action cancelled' : safeError(error), ...(cancelled ? { payload: { cancelled: true } } : {})
    });
  }

  private async perform(command: PrivateGuiCommand, signal: AbortSignal, id: string): Promise<unknown> {
    const { action, payload } = command;
    signal.throwIfAborted();
    if (action === 'gui_screenshot') return this.screenshot(signal);
    if (action === 'gui_display_info') return { ...PRIVATE_DISPLAY, displays: [display], virtualScreen: PRIVATE_DISPLAY.bounds, exitCode: 0 };
    if (action === 'gui_wait') {
      const ms = Number(payload.ms ?? 1000);
      await delay(ms, undefined, { signal });
      return { waitedMs: ms };
    }
    if (action === 'gui_drag') {
      if (Array.isArray(payload.buttonEdges)) {
        this.gesture = new OrderedPointerGesture(id, payload.buttonEdges as Array<{ x: number; y: number }>,
          (payload.path as Array<{ x: number; y: number }>)[0]);
        try { return await this.gesture.run((args, abort) => this.xdotool(args, abort), signal) ? { exitCode: 0 } : 'drag-expired'; }
        finally { this.gesture = undefined; }
      }
      const completed = await this.drag(payload.path as Array<{ x: number; y: number }>, signal, payload.interactive === true ? id : undefined);
      return completed ? { exitCode: 0 } : 'drag-expired';
    }
    if (action === 'gui_scroll') {
      await this.scroll(payload, signal);
      return { exitCode: 0 };
    }
    await this.xdotool(inputArguments(action, payload), signal);

    return { exitCode: 0 };
  }

  private async drag(points: Array<{ x: number; y: number }>, signal: AbortSignal, id?: string): Promise<boolean> {
    // A progress packet cannot initiate input. Only this exact journaled operation owns the press.
    // Disconnects expire at the guest even if the browser and both APIs disappear.
    const drag = id ? { id, sequence: 0, ...points[1], release: false, updated: performance.now() } : undefined;
    await this.xdotool(['mousemove', String(points[0].x), String(points[0].y)], signal);
    // Even cancellation after mousedown may have effects. Always release before a terminal response.
    let precedingChildClosed = true;
    this.held = drag;
    let finished = !drag;
    try {
      await this.xdotool(['mousedown', '1'], signal);
      for (const point of points.slice(1)) await this.xdotool(['mousemove', String(point.x), String(point.y)], signal);
      if (drag) {
        let applied = 0;
        const expires = performance.now() + 12_000;
        while (performance.now() < expires && performance.now() - drag.updated < 1600) {
          const { sequence, x, y, release } = drag;
          if (sequence !== applied) {
            await this.xdotool(['mousemove', String(x), String(y)], signal);
            applied = sequence;
          }
          if (release) {
            finished = true;
            break;
          }
          await delay(12, undefined, { signal });
        }
      }
    } catch (error) {
      precedingChildClosed = !(error instanceof PrivateGuiExitUnconfirmedError);
      throw error;
    } finally {
      this.held = undefined;
      if (precedingChildClosed) await this.xdotool(['mouseup', '1'], AbortSignal.timeout(1000));
    }

    return finished;
  }

  private async scroll(payload: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const buttons: string[] = [];
    for (const [axis, positive, negative] of [['scroll_y', 5, 4], ['scroll_x', 7, 6]] as const) {
      const amount = Number(payload[axis] ?? 0);
      const clicks = Math.abs(Math.round(amount / 50));
      for (let i = 0; i < clicks; i++) buttons.push(String(amount > 0 ? positive : negative));
    }

    const args = ['mousemove', String(payload.x), String(payload.y)];
    for (const [index, button] of buttons.entries()) {
      // xdotool sleeps after each click, including the last. Pace successive notches
      // and let the ordered command settle as soon as the final release is sent.
      args.push('click', '--delay', index === buttons.length - 1 ? '0' : '100', button);
    }
    await this.xdotool(args, signal);
  }

  private async screenshot(signal: AbortSignal): Promise<unknown> {
    const bytes = await this.processes.execute('/usr/bin/import', ['-window', 'root', '-depth', '8', 'png:-'], signal);
    if (!boundedPng(bytes)) throw new Error('Private screenshot is invalid');
    const image = bytes.toString('base64');
    return {
      exitCode: 0, image, screenshots: [{
        displayId: display.id, primary: true, bounds: PRIVATE_DISPLAY.bounds,
        width: PRIVATE_DISPLAY.width, height: PRIVATE_DISPLAY.height, image
      }], displays: [display], virtualScreen: PRIVATE_DISPLAY.bounds
    };
  }

  private async xdotool(args: string[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await this.processes.execute('/usr/bin/xdotool', args, signal);
  }
}

function inputArguments(action: string, payload: Record<string, unknown>): string[] {
  if (action === 'gui_type') return ['type', '--clearmodifiers', '--delay', '1', '--', String(payload.text)];
  if (action === 'gui_keypress') return ['key', '--clearmodifiers', (payload.keys as string[]).join('+')];
  const args = ['mousemove', String(payload.x), String(payload.y)];
  if (action === 'gui_click') args.push('click', '--delay', '0', String(payload.button ?? 1));
  if (action === 'gui_double_click') args.push('click', '--repeat', '2', '1');
  return args;
}

// Header validation bounds transport data; real pixel decoding belongs to native acceptance.
function boundedPng(bytes: Buffer): boolean {
  return bytes.length >= 33 && bytes.length <= maximumPngBytes && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) === PRIVATE_DISPLAY.width && bytes.readUInt32BE(20) === PRIVATE_DISPLAY.height;
}

function safeError(error: unknown): string {
  return error instanceof Error && ['Private GUI permission required', 'Invalid private GUI payload', 'Private display is busy',
    'Private screenshot is invalid', 'Private display is unavailable'].includes(error.message) ? error.message : 'Private GUI action failed';
}
