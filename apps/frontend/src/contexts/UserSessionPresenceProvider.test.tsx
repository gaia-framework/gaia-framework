import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserSessionPresenceProvider } from './UserSessionPresenceProvider';

const authState = {
  accessToken: 'token-1',
  useCookies: false,
};

const conversationState = {
  activeConversationId: 'conversation-1' as string | null,
};

const channelState = {
  connectionState: 'closed' as 'closed' | 'connecting' | 'open',
  connectionGeneration: 0,
  listener: null as null | ((message: any) => void | Promise<void>),
};

const sendMessageMock = vi.fn();

vi.mock('../hooks', async () => {
  const actual = await vi.importActual<typeof import('../hooks')>('../hooks');
  return {
    ...actual,
    useAuth: () => authState,
    useUserSessionChannel: () => ({
      connectionState: channelState.connectionState,
      connectionGeneration: channelState.connectionGeneration,
      sendMessage: sendMessageMock,
      subscribe: (listener: (message: any) => void | Promise<void>) => {
        channelState.listener = listener;
        return () => {
          channelState.listener = null;
        };
      },
    }),
  };
});

vi.mock('../hooks/useConversation', () => ({
  useConversation: () => conversationState,
}));

describe('UserSessionPresenceProvider', () => {
  beforeEach(() => {
    authState.accessToken = 'token-1';
    authState.useCookies = false;
    conversationState.activeConversationId = 'conversation-1';
    channelState.connectionState = 'closed';
    channelState.connectionGeneration = 0;
    channelState.listener = null;
    sendMessageMock.mockReset();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  it('sends a presence hello snapshot when the shared session channel opens', async () => {
    const rendered = render(
      <UserSessionPresenceProvider>
        <div>child</div>
      </UserSessionPresenceProvider>,
    );

    channelState.connectionState = 'open';
    channelState.connectionGeneration = 1;
    rendered.rerender(
      <UserSessionPresenceProvider>
        <div>child</div>
      </UserSessionPresenceProvider>,
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    const helloMessage = sendMessageMock.mock.calls[0][0];
    expect(helloMessage.type).toBe('presence.hello');
    expect(helloMessage.payload.activeConversationId).toBe('conversation-1');
    expect(helloMessage.payload.platform).toBe('web');
  });

  it('sends a best-effort downgrade update when the document becomes hidden', async () => {
    channelState.connectionState = 'open';
    channelState.connectionGeneration = 1;

    render(
      <UserSessionPresenceProvider>
        <div>child</div>
      </UserSessionPresenceProvider>,
    );

    sendMessageMock.mockClear();

    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    const updateMessage = sendMessageMock.mock.calls.at(-1)?.[0];
    expect(updateMessage.type).toBe('presence.update');
    expect(updateMessage.payload.visibilityState).toBe('hidden');
    expect(updateMessage.payload.appState).toBe('background');
  });

  it('forces an immediate presence update when the active conversation changes', async () => {
    channelState.connectionState = 'open';
    channelState.connectionGeneration = 1;

    const rendered = render(
      <UserSessionPresenceProvider>
        <div>child</div>
      </UserSessionPresenceProvider>,
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    sendMessageMock.mockClear();

    conversationState.activeConversationId = 'conversation-2';
    rendered.rerender(
      <UserSessionPresenceProvider>
        <div>child</div>
      </UserSessionPresenceProvider>,
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    const updateMessage = sendMessageMock.mock.calls.at(-1)?.[0];
    expect(updateMessage.type).toBe('presence.update');
    expect(updateMessage.payload.activeConversationId).toBe('conversation-2');
  });
});