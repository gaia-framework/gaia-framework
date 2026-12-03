import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebSocket } from './useWebSocket';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  binaryType: BinaryType = 'blob';
  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  sentPayloads: unknown[] = [];

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(payload: unknown) {
    this.sentPayloads.push(payload);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSING;
  }
}

function Harness({ onClose }: { onClose: (reason: string) => void }) {
  const websocket = useWebSocket({
    backendUrl: 'ws://localhost:3001/realtime',
    platform: 'openai',
    conversationId: 'conversation-1',
    onOpen: vi.fn(),
    onClose,
    onTextMessage: vi.fn(),
    onBinaryMessage: vi.fn(),
    onError: vi.fn(),
  });

  return (
    <>
      <button type="button" onClick={websocket.connect}>Connect</button>
      <button type="button" onClick={websocket.close}>Close</button>
    </>
  );
}

describe('useWebSocket', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ignores a stale close event from a previous realtime socket after reconnect', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    fireEvent.click(screen.getByText('Connect'));
    const firstSocket = FakeWebSocket.instances[0];
    expect(new URL(firstSocket.url).searchParams.has('token')).toBe(false);
    firstSocket.readyState = FakeWebSocket.OPEN;

    fireEvent.click(screen.getByText('Close'));
    fireEvent.click(screen.getByText('Connect'));
    const secondSocket = FakeWebSocket.instances[1];

    firstSocket.onclose?.({
      code: 1000,
      reason: 'Client disconnecting',
      wasClean: true,
    } as CloseEvent);

    expect(onClose).not.toHaveBeenCalled();

    secondSocket.onclose?.({
      code: 1000,
      reason: 'Second session ended',
      wasClean: true,
    } as CloseEvent);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith('Second session ended');
  });
});
