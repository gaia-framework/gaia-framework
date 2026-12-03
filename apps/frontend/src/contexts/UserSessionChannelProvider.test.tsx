import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserSessionChannelProvider } from './UserSessionChannelProvider';
import { UserSessionChannelContext } from './UserSessionChannelContext';

const websocketInstances: MockWebSocket[] = [];

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  public readyState = MockWebSocket.CONNECTING;
  public readonly sentMessages: string[] = [];
  public onopen: (() => void) | null = null;
  public onmessage: ((event: { data: string }) => void) | null = null;
  public onerror: ((error: unknown) => void) | null = null;
  public onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(public readonly url: string) {
    websocketInstances.push(this);
  }

  send(message: string) {
    this.sentMessages.push(message);
  }

  close(code = 1000, reason = '') {
    this.readyState = MockWebSocket.CLOSING;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  message(payload: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

const authState = {
  accessToken: 'token-1',
  useCookies: false,
};

vi.mock('../hooks', async () => {
  const actual = await vi.importActual<typeof import('../hooks')>('../hooks');
  return {
    ...actual,
    useAuth: () => authState,
  };
});

const Probe = () => {
  const context = React.useContext(UserSessionChannelContext);

  if (!context) {
    throw new Error('UserSessionChannelContext unavailable');
  }

  const [messageCount, setMessageCount] = React.useState(0);

  React.useEffect(() => context.subscribe(() => {
    setMessageCount((current) => current + 1);
  }), [context]);

  return (
    <>
      <span data-testid="connection-state">{context.connectionState}</span>
      <span data-testid="connection-generation">{context.connectionGeneration}</span>
      <span data-testid="message-count">{messageCount}</span>
      <button onClick={() => context.sendMessage({ type: 'ping' })}>send</button>
    </>
  );
};

describe('UserSessionChannelProvider', () => {
  beforeEach(() => {
    websocketInstances.length = 0;
    authState.accessToken = '';
    authState.useCookies = true;
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  it('opens a shared session websocket and publishes parsed messages', async () => {
    render(
      <UserSessionChannelProvider>
        <Probe />
      </UserSessionChannelProvider>,
    );

    expect(websocketInstances).toHaveLength(1);
    expect(websocketInstances[0].url).toContain('/session');
    expect(websocketInstances[0].url).not.toContain('token=');

    act(() => {
      websocketInstances[0].open();
    });

    await waitFor(() => expect(screen.getByTestId('connection-state')).toHaveTextContent('open'));
    expect(screen.getByTestId('connection-generation')).toHaveTextContent('1');

    act(() => {
      screen.getByText('send').click();
      websocketInstances[0].message({ type: 'session.connected', payload: { connectionId: 'connection-1' } });
    });

    expect(websocketInstances[0].sentMessages).toHaveLength(1);
    expect(JSON.parse(websocketInstances[0].sentMessages[0]).type).toBe('ping');
    await waitFor(() => expect(screen.getByTestId('message-count')).toHaveTextContent('1'));
  });

  it('does not open an ordinary browser session websocket for legacy bearer state', () => {
    authState.accessToken = 'legacy-token';
    authState.useCookies = false;

    render(
      <UserSessionChannelProvider>
        <Probe />
      </UserSessionChannelProvider>,
    );

    expect(websocketInstances).toHaveLength(0);
  });

  it('does not keep a stale connecting socket alive across a StrictMode remount', async () => {
    const rendered = render(
      <React.StrictMode>
        <UserSessionChannelProvider>
          <Probe />
        </UserSessionChannelProvider>
      </React.StrictMode>,
    );

    await waitFor(() => expect(websocketInstances.length).toBeGreaterThanOrEqual(2));

    const firstSocket = websocketInstances[0];
    const secondSocket = websocketInstances.at(-1);

    expect(firstSocket).not.toBe(secondSocket);
    expect(firstSocket.readyState).toBe(MockWebSocket.CLOSED);

    act(() => {
      firstSocket.open();
      secondSocket?.open();
    });

    await waitFor(() => expect(screen.getByTestId('connection-state')).toHaveTextContent('open'));
    rendered.unmount();
  });

  it('does not reconnect after an unauthorized websocket close', () => {
    vi.useFakeTimers();

    try {
      render(
        <UserSessionChannelProvider>
          <Probe />
        </UserSessionChannelProvider>,
      );

      act(() => {
        websocketInstances[0].open();
        websocketInstances[0].close(1008, 'Unauthorized: Invalid token');
        vi.advanceTimersByTime(6_000);
      });

      expect(websocketInstances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
