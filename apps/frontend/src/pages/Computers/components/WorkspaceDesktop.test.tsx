import { useRef, useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, WorkspaceGuiClient, type WorkspaceGuiInput, type WorkspaceGuiState } from '@gaia-framework/browser-sdk';
import { useWorkspaceDesktop, type WorkspaceDesktopClient } from '../../../hooks/computers/useWorkspaceDesktop';
import { useDesktopSurface } from '../../../hooks/computers/input/useDesktopSurface';
import * as desktopVideo from '../../../hooks/computers/video/useDesktopVideo';
import * as desktopVideoSupport from '../../../hooks/computers/video/desktopVideoSupport';
import { WorkspaceDesktop } from './WorkspaceDesktop';

const binding = { workspaceId: 'workspace', parentRunId: 'parent', generation: 3 };
function authority(revision = 1, mine = false, pending = false): WorkspaceGuiState {
  return {
    ...binding, control: {
      revision, epoch: 2,
      controller: mine ? { kind: 'human', currentView: true } : { kind: 'run' },
      pendingInput: pending ? { commandId: 'a'.repeat(64), action: 'gui_type' } : null
    }
  };
}

function fixture() {
  const client = {
    workspace: vi.fn<WorkspaceDesktopClient['workspace']>().mockResolvedValue({
      id: 'workspace', status: 'running', durable: true,
      gui: true, generation: 3, parentRunId: 'parent'
    }),
    inspect: vi.fn<WorkspaceDesktopClient['inspect']>().mockResolvedValue(authority()),
    control: vi.fn<WorkspaceDesktopClient['control']>().mockImplementation(async (_id, body) => authority(body.expectedRevision! + 1, body.target === 'human')),
    input: vi.fn<WorkspaceDesktopClient['input']>().mockImplementation(async (_id, body) => ({ commandId: 'a'.repeat(64), action: body.input.action, success: true })),
    result: vi.fn<WorkspaceDesktopClient['result']>().mockResolvedValue({ commandId: 'a'.repeat(64), action: 'gui_type', success: true }),
    screenshot: vi.fn<WorkspaceDesktopClient['screenshot']>().mockResolvedValue({ image: 'cGl4ZWxz', mimeType: 'image/png' }),
  } satisfies WorkspaceDesktopClient;
  return client;
}

async function ready() { await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh desktop' })).toBeEnabled()); }

describe('ordered scroll and keyboard takeover', () => {
  type Message = { type: string; id: string; body: { operationId: string; afterOperationId?: string } };
  class TestSocket {
    static OPEN = 1;
    static latest?: TestSocket;
    readyState = 1;
    messages: Message[] = [];
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;

    constructor() { TestSocket.latest = this; }

    send(frame: string) { this.messages.push(JSON.parse(frame)); }

    reply(value: object) { this.onmessage?.({ data: JSON.stringify(value) }); }

    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1006 });
    }
  }
  const wheel = { action: 'gui_scroll' as const, payload: { x: 20, y: 20, scroll_x: 0, scroll_y: 50 } };
  const key = { action: 'gui_type' as const, payload: { text: 'a' } };
  async function connected() {
    vi.stubGlobal('WebSocket', TestSocket);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const client = fixture();
    Object.setPrototypeOf(client, WorkspaceGuiClient.prototype);
    client.inspect.mockResolvedValue(authority(7, true));
    const { result } = renderHook(() => useWorkspaceDesktop('workspace', client));
    await waitFor(() => expect(result.current.canInput && TestSocket.latest).toBeTruthy());
    const ws = TestSocket.latest!;
    ws.onopen?.();
    ws.reply({ type: 'desktop.ready', wheelSuccessor: true });
    const start = () => {
      const done = result.current.sendDirect(wheel);
      expect(result.current.offerAfterWheel(key)).toBe(true);
      expect(result.current.offerAfterWheel(key)).toBe(false);
      expect(ws.messages.map(message => message.type)).toEqual(['bind', 'input', 'afterWheel']);
      expect(ws.messages[2].body.afterOperationId).toBe(ws.messages[1].body.operationId);
      expect(ws.messages[2].body.operationId).not.toBe(ws.messages[1].body.operationId);
      return done;
    };

    return { client, result, ws, start };
  }
  afterEach(() => {
    TestSocket.latest = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the key before the wheel reply and waits for both terminal receipts before handback', async () => {
    const { client, result, ws, start } = await connected();
    const done = start();
    const handback = result.current.returnControl();
    expect(result.current.offerAfterWheel(key)).toBe(false);
    ws.reply({ type: 'desktop.result', id: ws.messages[2].id, result: { commandId: 'key', action: 'gui_type', success: true, controlRevision: 11 } });
    expect(client.control).not.toHaveBeenCalled();
    ws.reply({ type: 'desktop.result', id: ws.messages[1].id, result: { commandId: 'wheel', action: 'gui_scroll', success: true, controlRevision: 9 } });
    await act(async () => {
      expect(await done).toBe(true);
      await handback;
    });
    expect(client.control.mock.calls[0][1]).toMatchObject({ target: 'run', expectedRevision: 11 });
    expect(client.input).not.toHaveBeenCalled();
    expect(client.result).not.toHaveBeenCalled();
  });

  it('recovers both original IDs and payloads when both socket acknowledgements are lost', async () => {
    const { client, result, ws, start } = await connected();
    client.result.mockImplementation(async (_id, body) => {
      if (body.source !== 'operation') throw new Error('Unexpected pending recovery');
      return { commandId: body.operationId, action: body.input.action, success: true };
    });
    const done = start();
    ws.close();
    await act(async () => { expect(await done).toBe(true); });
    expect(client.result.mock.calls.map(call => call[1])).toEqual([wheel, key].map((input, index) =>
      expect.objectContaining({ source: 'operation', epoch: 2, operationId: ws.messages[index + 1].body.operationId, input })));
    expect(client.result.mock.calls[0][1].viewId).toBe(client.result.mock.calls[1][1].viewId);
    expect(result.current.canInput).toBe(true);
    expect(client.input).not.toHaveBeenCalled();
    expect(ws.messages).toHaveLength(3);
  });

  it('fences an uncertain key by the confirmed wheel revision and never sends an ordinary input on reconnect', async () => {
    const { client, result, ws, start } = await connected();
    const done = start();
    ws.reply({ type: 'desktop.result', id: ws.messages[1].id, result: { commandId: 'wheel', action: 'gui_scroll', success: true, controlRevision: 9 } });
    ws.reply({ type: 'desktop.result', id: ws.messages[2].id, error: 'desktop_input_unconfirmed' });
    client.result.mockRejectedValueOnce(new Error('Unavailable'));
    await act(async () => { expect(await done).toBe(false); });
    expect(result.current.canInput).toBe(false);
    client.result.mockResolvedValueOnce({ commandId: 'key', action: 'gui_type', success: true });
    await act(async () => { await result.current.recover(); });
    expect(client.result.mock.calls.at(-1)![1]).toMatchObject({
      source: 'operation', operationId: ws.messages[2].body.operationId,
      input: key, admissionRevision: 9, cancelIfUndelivered: true
    });
    expect(result.current.canInput).toBe(true);
    expect(client.input).not.toHaveBeenCalled();
    expect(ws.messages).toHaveLength(3);
  });

  it.each(['same controller', 'pending command', 'changed epoch', 'another view'] as const)(
    'rechecks a missing key receipt against %s when both original acknowledgements are lost', async condition => {
      const { client, result, ws, start } = await connected();
      client.result.mockResolvedValueOnce({ commandId: 'wheel', action: 'gui_scroll', success: true })
        .mockRejectedValueOnce(new Error('Temporarily unavailable'));
      const done = start();
      ws.close();
      await act(async () => { expect(await done).toBe(false); });
      const fresh = authority(9, condition !== 'another view', condition === 'pending command');
      if (condition === 'changed epoch') fresh.control!.epoch = 3;
      client.inspect.mockResolvedValue(fresh);
      client.result.mockResolvedValueOnce({ commandId: 'key', action: 'gui_type', success: false });
      await act(async () => { await result.current.recover(); });
      const request = client.result.mock.calls.at(-1)![1];
      expect(request).toMatchObject({ source: 'operation', input: key, operationId: ws.messages[2].body.operationId, epoch: 2 });
      expect(request.source === 'operation' && request.admissionRevision).toBe(condition === 'same controller' ? 9 : undefined);
      expect(client.input).not.toHaveBeenCalled();
      expect(ws.messages).toHaveLength(3);
    });

  it('stops the queue after the server confirms the successor was skipped', async () => {
    const { client, result, ws, start } = await connected();
    const done = start();
    ws.reply({ type: 'desktop.result', id: ws.messages[2].id, skipped: true });
    ws.reply({ type: 'desktop.result', id: ws.messages[1].id, result: { commandId: 'wheel', action: 'gui_scroll', success: true, controlRevision: 9 } });
    await act(async () => { expect(await done).toBe(false); });
    expect(result.current.notice).toContain('key following the scroll was skipped');
    expect(result.current.canInput).toBe(true);
    expect(client.result).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
    expect(ws.messages).toHaveLength(3);
  });

  it.each([false, true])('never reissues a finished native press on pointerup (moved=%s)', async moved => {
    const send = vi.fn(async (_input: WorkspaceGuiInput) => false);

    function Surface() {
      const surface = useDesktopSurface(true, 'owned', send, (_el, x, y) => ({ x, y }),
        { move() { }, cancel() { } }, true, async () => false, true);
      return <button ref={surface.screen} onPointerDown={surface.down} onPointerMove={surface.move}
        onPointerUp={surface.up} onClick={event => surface.click(event, { x: 0, y: 0 })}>Owned screen</button>;
    }

    vi.useFakeTimers();
    try {
      render(<Surface />);
      const target = screen.getByRole('button', { name: 'Owned screen' });
      target.setPointerCapture = vi.fn();
      const press = { pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: 20 };
      fireEvent.pointerDown(target, press);
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(send).toHaveBeenCalledTimes(1);

      const release = { ...press, clientX: moved ? 60 : 20 };
      if (moved) fireEvent.pointerMove(target, { ...release, buttons: 1 });
      fireEvent.pointerUp(target, release);
      fireEvent.click(target, { detail: 1, clientX: release.clientX, clientY: release.clientY });
      await act(() => vi.advanceTimersByTimeAsync(300));

      expect(send.mock.calls.map(([input]) => input.action)).toEqual(['gui_drag']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['blur', 'intervening click'] as const)('prevents a key from jumping over %s', async reason => {
    const sent = vi.fn<(input: WorkspaceGuiInput) => void>();
    const successor = vi.fn(() => true);
    let release!: () => void;
    const waitingWheel = new Promise<void>(resolve => { release = resolve; });
    function Surface() {
      const surface = useDesktopSurface(true, 'owned', async input => {
        sent(input);
        if (input.action === 'gui_scroll') await waitingWheel;
        return true;
      }, () => ({ x: 10, y: 10 }), { move() { }, cancel() { } }, false, async () => false, false, false, successor);
      return <button ref={surface.screen} onBlur={surface.clear} onKeyDown={surface.keyDown}
        onClick={event => surface.click(event, { x: 10, y: 10 })}>Owned screen</button>;
    }
    render(<Surface />);
    const target = screen.getByRole('button', { name: 'Owned screen' });
    target.focus();
    fireEvent.wheel(target, { deltaY: 40 });
    if (reason === 'blur') {
      target.blur();
      target.focus();
    }
    else fireEvent.click(target, { detail: 0 });
    fireEvent.keyDown(target, { key: 'a' });
    expect(successor).not.toHaveBeenCalled();
    expect(sent.mock.calls.map(([input]) => input.action)).toEqual(['gui_scroll']);
    await act(async () => { release(); });
    expect(sent.mock.calls.map(([input]) => input.action)).toEqual(reason === 'blur'
      ? ['gui_scroll', 'gui_type'] : ['gui_scroll', 'gui_click', 'gui_type']);
  });
});

describe('authenticated workspace desktop', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('refreshes an authorized screenshot when the selected live provider is unavailable', async () => {
    const client = fixture();
    vi.spyOn(desktopVideoSupport, 'canOpenDesktopVideo').mockReturnValue(true);
    vi.spyOn(desktopVideo, 'useDesktopVideo').mockImplementation(function useUnavailableVideo() {
      return {
        canvas: useRef<HTMLCanvasElement>(null), displayedFps: undefined, embeddedCursor: false, supported: true,
        frameRate: 30, setFrameRate: vi.fn(), paused: false, setPaused: vi.fn(), state: 'unavailable', visible: true, retry: vi.fn()
      };
    });
    render(<WorkspaceDesktop workspaceId="workspace" client={client} previewOnOpen />);
    await ready();
    expect(client.screenshot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await screen.findByRole('img', { name: 'Latest workspace desktop screenshot' });
    expect(client.screenshot).toHaveBeenCalledTimes(1);
    expect(client.inspect).toHaveBeenCalledTimes(2);
    expect(client.control).not.toHaveBeenCalled();
  });

  it('maps live hover to guest pixels only for the current controlling view, without a click', async () => {
    const client = fixture();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.spyOn(desktopVideo, 'useDesktopVideo').mockImplementation(function useLiveTestVideo() {
      return {
        canvas: useRef<HTMLCanvasElement>(null), displayedFps: 30, embeddedCursor: true, supported: true,
        frameRate: 30, setFrameRate: vi.fn(), paused: false, setPaused: vi.fn(), state: 'live', visible: true, retry: vi.fn()
      };
    });
    render(<WorkspaceDesktop workspaceId="workspace" client={client} onExpandedChange={() => { }} />);
    await ready();
    const canvas = screen.getByLabelText('Workspace desktop live view');
    expect(canvas).not.toHaveAttribute('data-embedded-cursor');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 640, 400));
    const move = () => fireEvent.pointerMove(canvas, { pointerType: 'mouse', buttons: 0, clientX: 110, clientY: 220 });
    move();
    expect(client.input).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
    await screen.findByText('You control this desktop.');
    expect(canvas).toHaveAttribute('data-embedded-cursor');
    client.inspect.mockResolvedValue(authority(3, true));
    move();
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(1));
    expect(client.input.mock.calls[0][1]).toMatchObject({
      generation: 3, parentRunId: 'parent',
      input: { action: 'gui_move', payload: { x: 200, y: 400 } }
    });
    await ready();
    expect(screen.queryByText('Input completed.')).not.toBeInTheDocument();
  });

  it('delivers only the final hover after a click receipt and cancels it on pointer leave', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.spyOn(desktopVideo, 'useDesktopVideo').mockImplementation(function useLiveTestVideo() {
      return {
        canvas: useRef<HTMLCanvasElement>(null), displayedFps: 30, embeddedCursor: false, supported: true,
        frameRate: 30, setFrameRate: vi.fn(), paused: false, setPaused: vi.fn(), state: 'live', visible: true, retry: vi.fn()
      };
    });
    render(<WorkspaceDesktop workspaceId="workspace" client={client} onExpandedChange={() => { }} />);
    await ready();
    const canvas = screen.getByLabelText('Workspace desktop live view');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 640, 400));
    const surface = screen.getByRole('button', { name: /Click desktop/ });
    for (const leave of [false, true]) {
      let finish!: () => void;
      client.input.mockClear();
      client.input.mockImplementationOnce((_id, body) => new Promise(resolve => {
        finish = () => resolve({ commandId: 'a'.repeat(64), action: body.input.action, success: true });
      }));
      fireEvent.click(surface, { detail: 0 });
      for (const clientX of [80, 110]) fireEvent.pointerMove(canvas, { pointerType: 'mouse', buttons: 0, clientX, clientY: 220 });
      if (leave) fireEvent.pointerLeave(surface);
      expect(client.input).toHaveBeenCalledTimes(1);
      await act(async () => { finish(); });
      if (!leave) await waitFor(() => expect(client.input.mock.calls[1]?.[1].input).toEqual({ action: 'gui_move', payload: { x: 200, y: 400 } }));
      else {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(client.input).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('recovers only the original direct input when the browser comes online', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    const { result } = renderHook(() => useWorkspaceDesktop('workspace', client));
    await waitFor(() => expect(result.current.canInput).toBe(true));
    client.input.mockRejectedValueOnce(new Error('offline'));
    client.result.mockRejectedValueOnce(new Error('offline'));
    client.inspect.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await result.current.sendDirect({ action: 'gui_scroll', payload: { x: 10, y: 20, scroll_x: 0, scroll_y: 50 } });
    });
    expect(result.current.canInput).toBe(false);
    const original = client.input.mock.calls[0][1];
    client.result.mockResolvedValueOnce({ commandId: 'a'.repeat(64), action: 'gui_scroll', success: false });
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(result.current.canInput).toBe(true));
    expect(client.result.mock.calls.at(-1)![1]).toMatchObject({
      source: 'operation', operationId: original.operationId,
      admissionRevision: original.expectedRevision, cancelIfUndelivered: true
    });
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.control).not.toHaveBeenCalled();
  });

  it('honors a handback requested while a wheel is settling and drops later queued input', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    let finish!: () => void;
    client.input.mockImplementationOnce((_id, body) => new Promise(resolve => {
      finish = () => resolve({ commandId: 'a'.repeat(64), action: body.input.action, success: true, controlRevision: 6 });
    }));
    const { result } = renderHook(() => useWorkspaceDesktop('workspace', client));
    await waitFor(() => expect(result.current.canInput).toBe(true));
    await act(async () => {
      const wheel = result.current.sendDirect({ action: 'gui_scroll', payload: { x: 20, y: 30, scroll_x: 0, scroll_y: 50 } });
      const handback = result.current.returnControl();
      expect(await result.current.sendDirect({ action: 'gui_type', payload: { text: 'later' } })).toBe(false);
      expect(client.control).not.toHaveBeenCalled();
      finish();
      await Promise.all([wheel, handback]);
    });
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.control.mock.calls[0][1]).toMatchObject({ target: 'run', expectedRevision: 6 });
  });

  it('orders native keyboard input behind a click and uses the confirmed revision for the shortcut', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    client.input.mockImplementation(async (_id, body) => ({
      commandId: 'a'.repeat(64), action: body.input.action,
      success: true, controlRevision: body.expectedRevision + 2
    }));
    vi.spyOn(desktopVideo, 'useDesktopVideo').mockImplementation(function useLiveTestVideo() {
      return {
        canvas: useRef<HTMLCanvasElement>(null), displayedFps: 30, embeddedCursor: false, supported: true,
        frameRate: 30, setFrameRate: vi.fn(), paused: false, setPaused: vi.fn(), state: 'live', visible: true, retry: vi.fn()
      };
    });
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    const button = screen.getByRole('button', { name: /Click desktop/ });
    vi.spyOn(screen.getByLabelText('Workspace desktop live view'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 400));
    fireEvent.click(button, { detail: 1, clientX: 100, clientY: 50 });
    fireEvent.keyDown(button, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(button, { key: 'Z', shiftKey: true });
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(3));
    expect(client.input.mock.calls.map(([, b]) => [b.expectedRevision, b.input])).toEqual([
      [4, { action: 'gui_click', payload: { x: 200, y: 100, button: 1 } }],
      [6, { action: 'gui_keypress', payload: { keys: ['ctrl', 'a'] } }],
      [8, { action: 'gui_type', payload: { text: 'Z' } }],
    ]);
    expect(client.inspect).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Recover original result')).not.toBeInTheDocument();
    fireEvent.click(button, { detail: 1, clientX: 100, clientY: 50 });
    button.setPointerCapture = vi.fn();
    const pointer = { isPrimary: true, pointerId: 2, button: 0, pointerType: 'mouse', clientX: 100.8, clientY: 50.8 };
    fireEvent.pointerDown(button, pointer);
    fireEvent.pointerUp(button, pointer);
    fireEvent.click(button, { detail: 2, clientX: 100, clientY: 50 });
    await waitFor(() => expect(client.input.mock.calls.at(-1)?.[1].input.action).toBe('gui_double_click'));
    expect(client.input).toHaveBeenCalledTimes(4);
    const canvas = screen.getByLabelText('Workspace desktop live view');
    const stationary = () => fireEvent.pointerMove(canvas, { ...pointer, buttons: 0 });
    stationary();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 45)); });
    expect(client.input).toHaveBeenCalledTimes(4);
    fireEvent.pointerLeave(button);
    stationary();
    await waitFor(() => expect(client.input.mock.calls[4]?.[1].input).toEqual({ action: 'gui_move', payload: { x: 201, y: 101 } }));
  });

  it.each(['none', 'key', 'hover', 'hoverGesture'])('keeps both native clicks in order after %s', async (prior) => {
    const queued = prior === 'key' || prior === 'hover';
    const basic = fixture();
    basic.inspect.mockResolvedValue(authority(4, true));
    let finish!: () => void;
    let releasePrior!: () => void;
    basic.input.mockImplementation(async (_id, body) => {
      if (body.input.action === 'gui_drag') await new Promise<void>(resolve => { finish = resolve; });
      if (body.input.action === 'gui_move' || (body.input.action === 'gui_type' && body.input.payload.text === 'x')) {
        await new Promise<void>(resolve => { releasePrior = resolve; });
      }
      return { commandId: 'a'.repeat(64), action: body.input.action, success: true, controlRevision: body.expectedRevision + 2 };
    });
    const client = {
      ...basic, performance: vi.fn().mockResolvedValue({ hoverGesture: prior === 'hoverGesture', orderedPointer: true, interactiveDrag: true, supports60: true, usage: null }),
      dragSample: vi.fn<NonNullable<WorkspaceDesktopClient['dragSample']>>().mockImplementation(async (_id, body) => {
        if (body.release) finish();
        return { accepted: true };
      })
    };
    vi.spyOn(desktopVideo, 'useDesktopVideo').mockImplementation(function useLiveTestVideo() {
      return {
        canvas: useRef<HTMLCanvasElement>(null), displayedFps: 30, embeddedCursor: false, supported: true, frameRate: 30,
        setFrameRate: vi.fn(), paused: false, setPaused: vi.fn(), state: 'live', visible: true, retry: vi.fn()
      };
    });
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    // The signed guest capabilities must reach the rendered surface before native edges are exercised.
    await screen.findByRole('option', { name: '60 fps' });
    const surface = screen.getByRole('button', { name: /Click desktop/ });
    vi.spyOn(screen.getByLabelText('Workspace desktop live view'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 400));
    surface.setPointerCapture = vi.fn();
    const pointer = { pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, clientX: 100, clientY: 50 };
    if (queued || prior === 'hoverGesture') {
      if (prior !== 'key') fireEvent.pointerMove(surface, { ...pointer, buttons: 0 });
      else fireEvent.keyDown(surface, { key: 'x' });
      await waitFor(() => expect(client.input).toHaveBeenCalledTimes(1));
    }
    for (const detail of [1, 2]) {
      fireEvent.pointerDown(surface, pointer);
      fireEvent.pointerUp(surface, pointer);
      fireEvent.click(surface, { ...pointer, detail });
    }
    fireEvent.keyDown(surface, { key: 'z' });
    if (queued) await act(async () => { releasePrior(); });
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(queued ? 3 : 2));
    const actions = client.input.mock.calls.map(([, b]) => b.input);
    expect(actions.map(input => input.action)).toEqual(queued ? [prior === 'hover' ? 'gui_move' : 'gui_type', 'gui_drag', 'gui_type'] : ['gui_drag', 'gui_type']);
    if (queued) expect(actions[1].payload).toMatchObject({ buttonEdges: Array.from({ length: 4 }, () => ({ x: 200, y: 100 })) });
    expect(client.dragSample.mock.calls.at(-1)?.[1]).toMatchObject({
      release: true,
      buttonEdges: Array.from({ length: 4 }, () => ({ x: 200, y: 100 }))
    });
  });

  it('orders an intentional click behind a hover and keeps the original receipt on disconnect', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    const { result } = renderHook(() => useWorkspaceDesktop('workspace', client));
    await waitFor(() => expect(result.current.canInput).toBe(true));
    for (const disconnect of [false, true]) {
      let finish!: () => void;
      client.input.mockImplementationOnce((_id, body) => new Promise((resolve, reject) => {
        finish = () => disconnect ? reject(new Error('disconnected')) : resolve({ commandId: 'a'.repeat(64), action: body.input.action, success: true });
      }));
      client.input.mockClear();
      const moving = result.current.movePointer({ x: 3, y: 6 });
      expect(result.current.canInput).toBe(true);
      let clicking!: Promise<void>;
      act(() => { clicking = result.current.send({ action: 'gui_click', payload: { x: 9, y: 10, button: 1 } }); });
      expect(client.input).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish();
        await moving;
        await clicking;
      });
      expect(client.input.mock.calls.map(call => call[1].input.action)).toEqual(disconnect ? ['gui_move'] : ['gui_move', 'gui_click']);
      expect(result.current.needsRecovery).toBe(disconnect);
      expect(result.current.busy).toBe(false);
    }
  });

  it('shows aggregate performance only after the active workspace view is verified', async () => {
    const sample = {
      observedAt: Date.now(), cpuMillis: 750, cpuLimitMillis: 2000,
      memoryBytes: 256 * 2 ** 20, memoryLimitBytes: 1024 * 2 ** 20
    };
    const client = { ...fixture(), performance: vi.fn().mockResolvedValue({ supports60: true, usage: sample }) };
    const view = render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    fireEvent.click(await screen.findByText('Performance'));
    expect(await screen.findByText('0.75 of 2 vCPUs')).toBeInTheDocument();
    expect(screen.getByText('256 of 1024 MiB')).toBeInTheDocument();
    expect(client.performance).toHaveBeenCalledWith('workspace', expect.objectContaining({ generation: 3, parentRunId: 'parent' }), expect.anything());
    const replacement = { ...fixture(), performance: vi.fn().mockImplementation(() => new Promise(() => { })) };
    view.rerender(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={replacement} />);
    await ready();
    await screen.findByText('Performance');
    expect(replacement.performance).toHaveBeenCalled();
    expect(screen.queryByText('0.75 of 2 vCPUs')).not.toBeInTheDocument();
    expect(screen.getAllByText('Awaiting guest sample')).toHaveLength(2);

    view.unmount();
    client.performance.mockClear();
    render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="another-run" client={client} />);
    await ready();
    expect(client.performance).not.toHaveBeenCalled();
    expect(screen.queryByText('Performance')).not.toBeInTheDocument();
  });

  it('pins a chat desktop to its original Run on initial read and every frame refresh', async () => {
    const client = fixture();
    const rendered = render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    await ready();
    client.workspace.mockResolvedValue({ id: 'workspace', status: 'running', gui: true, durable: true, generation: 4, parentRunId: 'different-run' });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await ready();
    expect(screen.getByText(/does not currently provide an active desktop/)).toBeInTheDocument();
    expect(client.inspect).toHaveBeenCalledTimes(1);
    expect(client.screenshot).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    rendered.unmount();
    render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    await ready();
    expect(client.inspect).toHaveBeenCalledTimes(1);
  });

  it('refreshes stale control without replaying a takeover request', async () => {
    const client = fixture();
    client.control.mockRejectedValueOnce(new ApiClientError('Conflict', { status: 409, code: 'workspace_gui_control_conflict' }));
    render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
    expect(await screen.findByText('Desktop control changed. Review its current state and choose again.')).toBeInTheDocument();
    expect(client.control).toHaveBeenCalledTimes(1);
    expect(client.inspect).toHaveBeenCalledTimes(2);
  });

  it('rejects an authority response for a different workspace before publishing a frame', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue({ ...authority(), workspaceId: 'foreign' });
    render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    await ready();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    expect(client.screenshot).not.toHaveBeenCalled();
  });

  it('watches serial current frames for at most 60 seconds without claiming or sending input', async () => {
    const client = fixture();
    render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    await ready();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.queryByRole('button', { name: 'Pause updates' })).not.toBeInTheDocument();
    expect(client.screenshot.mock.calls.length).toBeGreaterThan(1);
    expect(client.screenshot.mock.calls.length).toBeLessThanOrEqual(30);
    const count = client.screenshot.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(client.screenshot).toHaveBeenCalledTimes(count);
    expect(client.workspace).toHaveBeenCalledTimes(count + 1);
    for (const [, body] of client.screenshot.mock.calls) expect(body).toMatchObject({ parentRunId: 'parent', generation: 3 });
    expect(client.control).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
    expect(client.result).not.toHaveBeenCalled();
  });

  it('starts watching on open, skips hidden frames, and clears the preview when the generation changes', async () => {
    const client = fixture();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} previewOnOpen />);
    await screen.findByRole('img');
    await ready();
    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeEnabled();
    vi.useFakeTimers();
    // Restart the window under the controlled clock.
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(client.screenshot).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(client.screenshot).toHaveBeenCalledTimes(2);
    client.workspace.mockResolvedValue({ ...binding, id: 'workspace', gui: true, durable: true, status: 'running', generation: 4 });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(client.screenshot).toHaveBeenCalledTimes(2);
    expect(client.control).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
  });

  it('lets takeover interrupt a slow frame and discards its late screenshot', async () => {
    const client = fixture();
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.useFakeTimers();
    let finish!: (value: { image: string; mimeType: 'image/png' }) => void;
    client.screenshot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    const signal = client.screenshot.mock.calls[0][2]!.signal!;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take control' })); });
    expect(signal.aborted).toBe(true);
    expect(client.control).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ image: 'late', mimeType: 'image/png' }); });
    expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,cGl4ZWxz');
    expect(screen.getByText('You have desktop control.')).toBeInTheDocument();
  });

  it('aborts watching on close and discards a late frame without affecting admitted input', async () => {
    const client = fixture();
    let finish!: (value: { image: string; mimeType: 'image/png' }) => void;
    client.screenshot.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const rendered = render(<WorkspaceDesktop workspaceId="workspace" expectedParentRunId="parent" client={client} />);
    await ready();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(client.screenshot).toHaveBeenCalledTimes(1);
    const signal = client.screenshot.mock.calls[0][2]!.signal!;
    rendered.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish({ image: 'late', mimeType: 'image/png' });
      await vi.advanceTimersByTimeAsync(70_000);
    });
    expect(client.screenshot).toHaveBeenCalledTimes(1);
    expect(client.input).not.toHaveBeenCalled();
    expect(client.control).not.toHaveBeenCalled();
  });

  it('keeps unsupported machine GUI unavailable and never claims or dispatches to enable it', async () => {
    const client = fixture();
    client.workspace.mockResolvedValue({ id: 'workspace', status: 'running', gui: false, durable: true, generation: 3, parentRunId: 'parent' });
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    expect(screen.getByText(/does not currently provide an active desktop/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    expect(client.inspect).not.toHaveBeenCalled();
    expect(client.control).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
  });

  it('requires explicit takeover, recovers an unknown original operation without resending, then returns current revision control', async () => {
    const client = fixture();
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
    await waitFor(() => expect(screen.getByLabelText('Text to type')).toBeEnabled());
    client.inspect.mockResolvedValue(authority(4, true));
    client.input.mockRejectedValueOnce(new ApiClientError('unknown', { status: 409, code: 'workspace_gui_input_unresolved' }));
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'reviewed text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText(/original input is still unresolved/);
    expect(screen.getByRole('button', { name: 'Return control to Run' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    const original = client.input.mock.calls[0][1];
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText('Original input completed. No input was resent.');
    expect(client.result).toHaveBeenCalledWith('workspace', {
      viewId: original.viewId, generation: 3, parentRunId: 'parent',
      source: 'operation', epoch: 2, admissionRevision: original.expectedRevision, operationId: original.operationId, input: original.input, cancelIfUndelivered: true
    }, expect.anything());
    expect(client.input).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Return control to Run' }));
    await screen.findByText('Desktop control returned to the Run.');
    expect(client.control.mock.calls.at(-1)?.[1]).toMatchObject({ target: 'run', expectedRevision: 4 });
  });

  it('bounds non-BMP text by the server UTF-16 limit before sending and accepts the exact boundary', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    const text = screen.getByLabelText('Text to type');
    expect(text).toHaveAttribute('maxlength', '10000');
    fireEvent.change(text, { target: { value: '\u{1f642}'.repeat(5001) } });
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    expect(screen.getByText(/some symbols count as two/)).toBeInTheDocument();
    fireEvent.submit(text.closest('form')!);
    expect(client.input).not.toHaveBeenCalled();

    const boundary = '\u{1f642}'.repeat(5000);
    fireEvent.change(text, { target: { value: boundary } });
    expect(screen.getByRole('button', { name: 'Type text' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText('Input completed.');
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.input.mock.calls[0][1].input).toEqual({ action: 'gui_type', payload: { text: boundary } });
  });

  it('discards only a proven pre-admission schema refusal and allows corrected input after refresh', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    client.input.mockRejectedValueOnce(new ApiClientError('invalid', { status: 400, code: 'workspace_gui_request_invalid' }));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'rejected input' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText('Desktop access was not confirmed. Refresh to reconnect.');
    expect(screen.queryByRole('button', { name: 'Recover original result' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    const rejected = client.input.mock.calls[0][1];
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await ready();
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'corrected input' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText('Input completed.');
    expect(client.input).toHaveBeenCalledTimes(2);
    expect(client.input.mock.calls[1][1].operationId).not.toBe(rejected.operationId);
    expect(client.result).not.toHaveBeenCalled();
    expect(client.control).not.toHaveBeenCalled();
  });

  it.each([
    new Error('workspace_gui_request_invalid'),
    new ApiClientError('invalid', { status: 400, code: 'different_error' }),
    new ApiClientError('invalid', { status: 503, code: 'workspace_gui_request_invalid' }),
  ])('retains the exact input for recovery when no pre-admission refusal is proven: %s', async error => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    client.input.mockRejectedValueOnce(error);
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'retained input' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText(/The last input is unconfirmed/);
    const original = client.input.mock.calls[0][1];
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText('Original input completed. No input was resent.');
    expect(client.result.mock.calls[0][1]).toMatchObject({
      source: 'operation', operationId: original.operationId,
      epoch: 2, viewId: original.viewId, input: original.input
    });
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.control).not.toHaveBeenCalled();
  });

  it('keeps notifications and recovery actions after the screen while control remains paused', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    const desktop = screen.getByRole('figure');
    const handoff = screen.getByRole('button', { name: 'Return control to Run' });
    const recovery = screen.getByRole('button', { name: 'Recover original result' });
    const notice = screen.getByText('Input is paused until GAIA confirms the last action.');
    expect(handoff.compareDocumentPosition(desktop)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(desktop.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(desktop.compareDocumentPosition(recovery)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(handoff).toBeDisabled();
    expect(recovery).toBeEnabled();
    expect(client.input).not.toHaveBeenCalled();
  });

  it('recovers a retained pending input after a fresh view without an implicit takeover or replacement action', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(8, false, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    client.result.mockRejectedValueOnce(new ApiClientError('unknown', { status: 409, code: 'workspace_gui_input_unresolved' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText(/original input is still unresolved/);
    expect(screen.getByRole('button', { name: 'Recover original result' })).toBeEnabled();
    client.inspect.mockResolvedValue(authority(9, false));
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText('Original input completed. No input was resent.');
    expect(client.result.mock.calls[0][1]).toMatchObject({ source: 'pending', expectedRevision: 8, generation: 3, parentRunId: 'parent' });
    expect(client.result).toHaveBeenCalledTimes(2);
    expect(client.input).not.toHaveBeenCalled();
    expect(client.control).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
  });

  it('rechecks control when a preview receipt is unresolved after reconnect', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, false));
    client.screenshot.mockRejectedValueOnce(new ApiClientError('preview unavailable', {
      status: 409, code: 'workspace_gui_input_unresolved'
    }));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await screen.findByText('Preview unavailable. Control refreshed.');
    expect(screen.getByRole('button', { name: 'Take control' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Recover original result' })).toBeNull();
    expect(client.input).not.toHaveBeenCalled();
    expect(client.screenshot).toHaveBeenCalledTimes(1);
  });

  it('maps a scaled screenshot click to the original desktop pixels under current human control', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    const image = await screen.findByRole('img', { name: 'Latest workspace desktop screenshot' });
    Object.defineProperties(image, { naturalWidth: { value: 1600 }, naturalHeight: { value: 900 } });
    fireEvent.load(image);
    expect(image.closest('figure')).toHaveStyle({ '--desktop-frame-ratio': String(1600 / 900) });
    vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({
      left: 10, top: 20, width: 800, height: 450,
      right: 810, bottom: 470, x: 10, y: 20, toJSON: () => ({})
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Click desktop;/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Click desktop;/ }), { detail: 1, clientX: 1, clientY: 120 });
    expect(client.input).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Click desktop;/ }), { detail: 1, clientX: 210, clientY: 120 });
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(1));
    expect(client.input.mock.calls[0][1]).toMatchObject({
      expectedRevision: 4,
      input: { action: 'gui_click', payload: { x: 400, y: 200, button: 1 } }
    });
  });

  it('expands the observed screen without claiming control or sending a click', async () => {
    const client = fixture();
    function Viewer() {
      const [expanded, setExpanded] = useState(false);
      return <WorkspaceDesktop workspaceId="workspace" client={client} expanded={expanded} onExpandedChange={setExpanded} />;
    }
    render(<Viewer />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Show desktop preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Expand desktop preview' }));
    expect(screen.getByRole('button', { name: 'Exit expanded view' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Exit expanded view' }));
    expect(screen.getByRole('button', { name: 'Expand desktop' })).toHaveAttribute('aria-pressed', 'false');
    expect(client.control).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
    expect(client.screenshot).toHaveBeenCalledTimes(1);
  });

  it('recovers the stored pending receipt in the same view after session replacement without resending or taking control', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    client.input.mockRejectedValueOnce(new ApiClientError('revoked after admission', { status: 401, code: 'workspace_gui_session_inactive' }));
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'original session input' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText(/human session could not be verified/);
    const original = client.input.mock.calls[0][1];
    expect(screen.getByRole('button', { name: 'Recover original result' })).toBeDisabled();
    // The replacement session sees the old session's unchanged pending controller.
    client.inspect.mockResolvedValue(authority(5, false, true));
    client.result.mockRejectedValueOnce(new ApiClientError('different session operation identity', { status: 409, code: 'workspace_gui_input_unresolved' }))
      .mockRejectedValueOnce(new ApiClientError('original receipt still unknown', { status: 409, code: 'workspace_gui_input_unresolved' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText(/original input is still unresolved/);
    expect(client.result.mock.calls[0][1]).toMatchObject({
      source: 'operation', operationId: original.operationId,
      epoch: 2, viewId: original.viewId, input: original.input
    });
    expect(screen.getByRole('button', { name: 'Recover workspace pending result' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Recover workspace pending result' }));
    await screen.findByText(/original input is still unresolved/);
    expect(client.result.mock.calls[1][1]).toEqual({
      source: 'pending', expectedRevision: 5, cancelIfUndelivered: true,
      viewId: original.viewId, generation: 3, parentRunId: 'parent'
    });
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    // An unresolved receipt preserves the verified view and can be checked again in place.
    client.inspect.mockResolvedValue(authority(6, false));
    fireEvent.click(screen.getByRole('button', { name: 'Recover workspace pending result' }));
    await screen.findByText('Workspace pending input completed. No input was resent.');
    expect(client.result.mock.calls[2][1]).toEqual(client.result.mock.calls[1][1]);
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.control).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));
    await screen.findByText('You have desktop control.');
    expect(client.control).toHaveBeenCalledTimes(1);
    expect(client.control.mock.calls[0][1]).toMatchObject({ expectedRevision: 6, target: 'human', viewId: original.viewId });
  });

  it.each(['command', 'action'] as const)('keeps the original operation recoverable when a pending response has a different %s', async mismatch => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    client.input.mockRejectedValueOnce(new ApiClientError('unknown', { status: 409, code: 'workspace_gui_input_unresolved' }));
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'retained original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText(/original input is still unresolved/);
    const original = client.input.mock.calls[0][1];
    client.inspect.mockResolvedValue(authority(5, false, true));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await ready();
    client.result.mockResolvedValueOnce({
      commandId: (mismatch === 'command' ? 'b' : 'a').repeat(64),
      action: mismatch === 'action' ? 'gui_click' : 'gui_type', success: true
    });
    const inspections = client.inspect.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Recover workspace pending result' }));
    await screen.findByText(/The last input is unconfirmed/);
    expect(client.inspect).toHaveBeenCalledTimes(inspections);
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    client.inspect.mockResolvedValue(authority(6, false));
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText('Original input completed. No input was resent.');
    expect(client.result.mock.calls[1][1]).toMatchObject({
      source: 'operation', operationId: original.operationId,
      epoch: 2, viewId: original.viewId, input: original.input
    });
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.control).not.toHaveBeenCalled();
  });

  it('retains local recovery when waiting for authority after a pending receipt is aborted', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    client.input.mockRejectedValueOnce(new ApiClientError('unknown', { status: 409, code: 'workspace_gui_input_unresolved' }));
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await screen.findByText(/original input is still unresolved/);
    const original = client.input.mock.calls[0][1];
    client.inspect.mockResolvedValue(authority(5, false, true));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await ready();
    client.inspect.mockImplementationOnce((_id, _view, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true });
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Recover workspace pending result' }));
    await waitFor(() => expect(client.result).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(4));
    fireEvent.click(screen.getByRole('button', { name: 'Stop waiting' }));
    await screen.findByText('Stopped waiting. Recover the original result before sending another input.');
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    client.inspect.mockResolvedValue(authority(6, false));
    fireEvent.click(screen.getByRole('button', { name: 'Recover original result' }));
    await screen.findByText('Original input completed. No input was resent.');
    expect(client.result.mock.calls[1][1]).toMatchObject({
      source: 'operation', operationId: original.operationId,
      viewId: original.viewId, epoch: 2, input: original.input
    });
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.control).not.toHaveBeenCalled();
  });

  it('clears the screenshot and cached control when the human session is refused', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await screen.findByRole('img');
    await ready();
    client.inspect.mockRejectedValueOnce(new ApiClientError('revoked', { status: 401, code: 'workspace_gui_session_inactive' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh desktop' }));
    await screen.findByText(/human session could not be verified/);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
  });

  it('sends explicit pointer movement and a bounded drag with the refreshed admission revision', async () => {
    const client = fixture();
    client.inspect.mockResolvedValueOnce(authority(4, true)).mockResolvedValue(authority(5, true));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.change(screen.getByLabelText('Pointer X'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Pointer Y'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move pointer' }));
    await screen.findByText('Input completed.');
    await ready();
    fireEvent.click(screen.getByText('Drag from the selected pointer coordinates'));
    fireEvent.change(screen.getByLabelText('Drag destination X'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Drag destination Y'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Drag to point' }));
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(2));
    expect(client.input.mock.calls[0][1]).toMatchObject({ expectedRevision: 4, input: { action: 'gui_move', payload: { x: 10, y: 20 } } });
    expect(client.input.mock.calls[1][1]).toMatchObject({
      expectedRevision: 5,
      input: { action: 'gui_drag', payload: { path: [{ x: 10, y: 20 }, { x: 90, y: 100 }] } }
    });
  });

  it('aborts an in-flight input when unmounted and ignores its late reply without further delivery', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    let finish!: (result: Awaited<ReturnType<WorkspaceDesktopClient['input']>>) => void;
    client.input.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const rendered = render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(1));
    const signal = client.input.mock.calls[0][2]!.signal!;
    rendered.unmount();
    expect(signal.aborted).toBe(true);
    const inspections = client.inspect.mock.calls.length;
    await act(async () => { finish({ commandId: 'a'.repeat(64), action: 'gui_type', success: true }); });
    expect(client.inspect).toHaveBeenCalledTimes(inspections);
    expect(client.screenshot).not.toHaveBeenCalled();
    expect(client.input).toHaveBeenCalledTimes(1);
  });

  it('stops waiting without claiming execution cancellation or allowing a replacement input', async () => {
    const client = fixture();
    client.inspect.mockResolvedValue(authority(4, true));
    client.input.mockImplementationOnce((_id, _body, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true });
    }));
    render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop waiting' }));
    await screen.findByText('Stopped waiting. Recover the original result before sending another input.');
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    expect(client.input).toHaveBeenCalledTimes(1);
    expect(client.result).not.toHaveBeenCalled();
  });

  it('does not let an old workspace reply clear another workspace request or submit stale observations', async () => {
    const client = fixture();
    client.workspace.mockImplementation(async id => ({ id, status: 'running', durable: true, gui: true, generation: 3, parentRunId: 'parent' }));
    client.inspect.mockImplementation(async id => ({ ...authority(4, true), workspaceId: id }));
    let finishOld!: (result: Awaited<ReturnType<WorkspaceDesktopClient['input']>>) => void;
    let finishNew!: (result: Awaited<ReturnType<WorkspaceDesktopClient['input']>>) => void;
    client.input.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
    const rendered = render(<WorkspaceDesktop workspaceId="workspace" client={client} />);
    await ready();
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'first workspace' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(1));
    const oldSignal = client.input.mock.calls[0][2]!.signal!;
    rendered.rerender(<WorkspaceDesktop workspaceId="another-workspace" client={client} />);
    await ready();
    expect(oldSignal.aborted).toBe(true);
    fireEvent.change(screen.getByLabelText('Text to type'), { target: { value: 'second workspace' } });
    fireEvent.click(screen.getByRole('button', { name: 'Type text' }));
    await waitFor(() => expect(client.input).toHaveBeenCalledTimes(2));
    await act(async () => { finishOld({ commandId: 'a'.repeat(64), action: 'gui_type', success: true }); });
    expect(screen.getByRole('button', { name: 'Type text' })).toBeDisabled();
    expect(client.screenshot).not.toHaveBeenCalled();
    await act(async () => { finishNew({ commandId: 'b'.repeat(64), action: 'gui_type', success: true }); });
    await screen.findByText('Input completed.');
    expect(client.screenshot).toHaveBeenCalledTimes(1);
    expect(client.screenshot.mock.calls[0][0]).toBe('another-workspace');
  });
});
