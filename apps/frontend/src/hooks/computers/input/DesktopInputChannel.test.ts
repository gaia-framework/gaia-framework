import { afterEach, expect, it, vi } from 'vitest';
import { DesktopInputChannel, skippedWheelSuccessor } from './DesktopInputChannel';

vi.mock('../../../utils/websocketUtils', () => ({ getWebSocketRouteUrl: () => 'wss://gaia.example/session' }));

class Socket {
  static OPEN = 1;
  static latest: Socket;
  readyState = 1;
  send = vi.fn();
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;

  constructor(readonly url: URL) { Socket.latest = this; }

  reply(value: object) { this.onmessage?.({ data: JSON.stringify(value) }); }

  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const view = { viewId: 'view', parentRunId: 'run', generation: 3 };
const body = {
  ...view, operationId: 'operation', expectedRevision: 7,
  input: { action: 'gui_type' as const, payload: { text: 'a' } }
};

it('binds the takeover before sending and correlates the original acknowledgement', async () => {
  vi.stubGlobal('WebSocket', Socket);
  const channel = new DesktopInputChannel('workspace', view, 2);
  const ws = Socket.latest;
  const signal = new AbortController().signal;
  try {
    expect(channel.input(body, signal)).toBeUndefined();
    ws.onopen?.();
    expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({ type: 'bind', workspaceId: 'workspace', view, epoch: 2 });
    ws.reply({ type: 'desktop.ready' });
    const result = channel.input(body, signal);
    const message = JSON.parse(ws.send.mock.calls[1][0]);
    expect(message.body.operationId).toBe(body.operationId);
    const command = { commandId: 'receipt', action: 'gui_type', success: true, controlRevision: 9 };
    ws.reply({ type: 'desktop.result', id: message.id, result: command });
    await expect(result).resolves.toEqual(command);
  } finally { channel.close(); }
});

it('keeps an unacknowledged input uncertain across a replacement connection without resending it', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const channel = new DesktopInputChannel('workspace', view, 2);
  try {
    const first = Socket.latest;
    first.onopen?.();
    first.reply({ type: 'desktop.ready' });
    const result = channel.input(body, new AbortController().signal);
    first.onclose?.({ code: 1006 });
    await expect(result).rejects.toThrow('original receipt');
    await vi.advanceTimersByTimeAsync(1000);
    const second = Socket.latest;
    expect(second).not.toBe(first);
    second.onopen?.();
    second.reply({ type: 'desktop.ready' });
    expect(second.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(second.send.mock.calls[0][0]).type).toBe('bind');
  } finally { channel.close(); }
});

it('preserves a socket slot for new input while earlier gestures still have outstanding progress', async () => {
  vi.stubGlobal('WebSocket', Socket);
  const channel = new DesktopInputChannel('workspace', view, 2);
  const ws = Socket.latest;
  const signal = new AbortController().signal;
  try {
    ws.onopen?.();
    ws.reply({ type: 'desktop.ready' });
    const samples = [1, 2, 3].map(sequence => channel.drag({ operationId: 'first', sequence }, signal));
    await expect(channel.drag({ operationId: 'second', sequence: 1 }, signal)).resolves.toEqual({ accepted: false });
    expect(ws.send).toHaveBeenCalledTimes(4);
    const input = channel.input(body, signal);
    const messages = ws.send.mock.calls.slice(1).map(([frame]) => JSON.parse(frame));
    expect(messages.map(message => message.type)).toEqual(['drag', 'drag', 'drag', 'input']);
    for (const { id } of messages.slice(0, 3)) ws.reply({ type: 'desktop.result', id, result: { accepted: true } });
    ws.reply({ type: 'desktop.result', id: messages[3].id, result: { action: 'gui_type', commandId: 'original', success: true } });
    await Promise.all([...samples, input]);
    const next = channel.drag({ operationId: 'second', sequence: 2 }, signal);
    const { id } = JSON.parse(ws.send.mock.calls.at(-1)![0]);
    ws.reply({ type: 'desktop.result', id, result: { accepted: true } });
    await expect(next).resolves.toEqual({ accepted: true });
  } finally { channel.close(); }
});

it('links exactly one key to its own outstanding wheel only on a capable socket', async () => {
  vi.stubGlobal('WebSocket', Socket);
  const channel = new DesktopInputChannel('workspace', view, 2);
  const ws = Socket.latest, signal = new AbortController().signal;
  const key = { action: 'gui_type' as const, payload: { text: 'a' } };
  const wheel = { ...body, input: { action: 'gui_scroll' as const, payload: { x: 4, y: 5, scroll_x: 0, scroll_y: 50 } } };
  const message = (index: number) => JSON.parse(ws.send.mock.calls[index][0]);
  try {
    ws.onopen?.();
    ws.reply({ type: 'desktop.ready' });
    const legacy = channel.input(wheel, signal);
    expect(channel.afterWheel(wheel.operationId, 'key', key, signal)).toBeUndefined();
    ws.reply({ type: 'desktop.result', id: message(1).id, result: { commandId: 'first', success: true, action: 'gui_scroll' } });
    await legacy;
    ws.reply({ type: 'desktop.ready', wheelSuccessor: true });
    const original = channel.input({ ...wheel, operationId: 'second' }, signal);
    expect(channel.afterWheel('other', 'key', key, signal)).toBeUndefined();
    const next = channel.afterWheel('second', 'key', key, signal);
    expect(message(3)).toMatchObject({ type: 'afterWheel', body: { afterOperationId: 'second', operationId: 'key', input: key } });
    expect(message(3).body).not.toHaveProperty('expectedRevision');
    expect(channel.afterWheel('second', 'another-key', key, signal)).toBeUndefined();
    ws.reply({ type: 'desktop.result', id: message(3).id, skipped: true });
    await expect(next).resolves.toBe(skippedWheelSuccessor);
    ws.reply({ type: 'desktop.result', id: message(2).id, result: { commandId: 'second', success: false, action: 'gui_scroll' } });
    await original;
    expect(ws.send).toHaveBeenCalledTimes(4);
  } finally { channel.close(); }
});
