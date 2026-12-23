import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { validate as isUuid } from 'uuid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationContext } from './ConversationContext';
import { ConversationProvider } from './ConversationProvider';

const getConversations = vi.fn();
const markConversationRead = vi.fn();
const getConversationById = vi.fn();
const createConversation = vi.fn();
const deleteConversation = vi.fn();
const setPin = vi.fn();
const subscribeMock = vi.fn();
const setHydrationCursorMock = vi.fn();

let userEventHandler: ((event: any) => void | Promise<void>) | null = null;

const conversationServiceMock = {
  getConversations,
  getConversationById,
  markConversationRead,
  createConversation,
  deleteConversation,
  setPin,
};

vi.mock('../hooks/useServices', () => ({
  useServices: () => ({
    conversationService: conversationServiceMock,
  }),
}));

vi.mock('../hooks', () => ({
  useAuth: () => ({
    accessToken: 'token',
    useCookies: false,
  }),
  useUserEvents: () => ({
    subscribe: (handler: (event: any) => void | Promise<void>) => {
      userEventHandler = handler;
      subscribeMock(handler);

      return () => {
        userEventHandler = null;
      };
    },
    setHydrationCursor: setHydrationCursorMock,
  }),
}));

const Probe = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const context = React.useContext(ConversationContext);

  if (!context) {
    throw new Error('ConversationContext unavailable');
  }

  const conversation = context.conversations.find((item) => item.id === 'conversation-1');

  return (
    <>
      <button
        onClick={() => context.markConversationActivity('conversation-1', 'assistant_message', new Date('2026-04-13T03:52:19.000Z'), 2)}
      >
        complete-background-message
      </button>
      <button onClick={() => void context.addConversation('Created locally', 'openai/gpt-5.5')}>
        add-conversation
      </button>
      <button onClick={() => void context.addConversation('Created locally', 'openai/gpt-5.5', undefined, undefined, { activate: false })}>
        add-without-activation
      </button>
      <div data-testid="active-conversation">{context.activeConversationId ?? ''}</div>
      <div data-testid="loaded-conversation">{context.currentConversation?.id ?? ''}</div>
      {context.retryConversationLoad && <button onClick={context.retryConversationLoad}>retry-load</button>}
      <div data-testid="path">{location.pathname}</div>
      <div data-testid="location-key">{location.key}</div>
      <button onClick={context.startNewChat}>new-chat</button>
      <button onClick={() => navigate(-1)}>back</button>
      <button onClick={() => void context.markConversationRead('conversation-1', 1)}>
        mark-read-with-stale-sequence
      </button>
      <div data-testid="conversation-count">{context.conversations.length}</div>
      <div data-testid="has-unread">{conversation?.hasUnread ? 'true' : 'false'}</div>
      <div data-testid="latest-sequence">{conversation?.latestMessageSequence ?? 'missing'}</div>
      <div data-testid="last-read-sequence">{conversation?.lastReadMessageSequence ?? 'missing'}</div>
    </>
  );
};

describe('ConversationProvider', () => {
  it.each([null, undefined])('applies delegation=%s to the selected conversation and saved summary', async delegation => {
    const snapshots: Array<React.ContextType<typeof ConversationContext>> = [];
    const SettingsProbe = () => {
      const context = React.useContext(ConversationContext)!;

      snapshots.push(context);

      return <button onClick={() => context.updateConversation('conversation-1', 'Chat', 'test/model', undefined, delegation)}>Save setting</button>;
    };
    const conversation = { id: 'conversation-1', title: 'Chat', model: 'test/model', assistantId: 'assistant', delegation: { enabled: false } };

    getConversationById.mockResolvedValue(conversation);
    getConversations.mockResolvedValue({ conversations: [conversation] });
    render(<MemoryRouter initialEntries={['/conversations/conversation-1']}><ConversationProvider><SettingsProbe /></ConversationProvider></MemoryRouter>);
    await waitFor(() => expect(snapshots.at(-1)?.currentConversation?.delegation).toEqual({ enabled: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Save setting' }));
    const current = snapshots.at(-1)!;

    if (delegation === null) {
      expect(current.currentConversation).not.toHaveProperty('delegation');
      expect(current.conversations[0]).not.toHaveProperty('delegation');
    } else {
      expect(current.currentConversation?.delegation).toEqual({ enabled: false });
      expect(current.conversations[0].delegation).toEqual({ enabled: false });
    }
  });

  it('applies a delayed settings save without replacing the newly selected conversation', async () => {
    let completeSave = () => {};
    const SettingsProbe = () => {
      const context = React.useContext(ConversationContext)!;
      const navigate = useNavigate();

      return <>
        <button onClick={() => {
          const update = context.updateConversation;
          completeSave = () => update('conversation-1', 'Updated title', 'test/model', 'Saved instructions', { enabled: true });
        }}>Begin save</button>
        <button onClick={() => navigate('/conversations/conversation-2')}>Select another chat</button>
        <p data-testid="selected">{context.currentConversation?.id}</p>
        <p data-testid="saved-title">{context.conversations.find(item => item.id === 'conversation-1')?.title}</p>
      </>;
    };

    getConversationById.mockImplementation(async (id: string) => ({ id, title: id, model: 'test/model' }));
    render(<MemoryRouter initialEntries={['/conversations/conversation-1']}>
      <ConversationProvider><SettingsProbe /></ConversationProvider>
    </MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('selected')).toHaveTextContent('conversation-1'));
    fireEvent.click(screen.getByRole('button', { name: 'Begin save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select another chat' }));
    await waitFor(() => expect(screen.getByTestId('selected')).toHaveTextContent('conversation-2'));

    act(() => completeSave());

    expect(screen.getByTestId('selected')).toHaveTextContent('conversation-2');
    expect(screen.getByTestId('saved-title')).toHaveTextContent('Updated title');
  });

  it('applies a delayed inheritance reset only to its saved conversation', async () => {
    let completeSave = () => {};
    const snapshots: Array<React.ContextType<typeof ConversationContext>> = [];
    const SettingsProbe = () => {
      const context = React.useContext(ConversationContext)!;

      snapshots.push(context);
      const navigate = useNavigate();

      return <>
        <button onClick={() => { completeSave = () => context.updateConversation('conversation-1', 'Chat', 'test/model', undefined, null); }}>Begin reset</button>
        <button onClick={() => navigate('/conversations/conversation-2')}>Select another chat</button>
      </>;
    };
    const conversations = ['conversation-1', 'conversation-2'].map(id => ({ id, title: id, model: 'test/model', delegation: { enabled: true } }));

    getConversationById.mockImplementation(async (id: string) => conversations.find(item => item.id === id));
    getConversations.mockResolvedValue({ conversations });
    render(<MemoryRouter initialEntries={['/conversations/conversation-1']}><ConversationProvider><SettingsProbe /></ConversationProvider></MemoryRouter>);
    await waitFor(() => expect(snapshots.at(-1)?.currentConversation?.id).toBe('conversation-1'));
    fireEvent.click(screen.getByRole('button', { name: 'Begin reset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select another chat' }));
    await waitFor(() => expect(snapshots.at(-1)?.currentConversation?.id).toBe('conversation-2'));
    act(() => completeSave());

    expect(snapshots.at(-1)?.currentConversation).toMatchObject({ id: 'conversation-2', delegation: { enabled: true } });
    expect(snapshots.at(-1)?.conversations.find(item => item.id === 'conversation-1')).not.toHaveProperty('delegation');
    expect(snapshots.at(-1)?.conversations.find(item => item.id === 'conversation-2')?.delegation).toEqual({ enabled: true });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    markConversationRead.mockResolvedValue({ lastReadMessageSequence: 1 });
    getConversationById.mockResolvedValue(undefined);
    createConversation.mockResolvedValue({
      id: 'conversation-2',
      title: 'Created locally',
      createdAt: '2026-04-13T03:53:00.000Z',
      lastActivityAt: '2026-04-13T03:53:00.000Z',
      lastActivityType: 'user_message',
      lastReadMessageSequence: 0,
      latestMessageSequence: 0,
      hasUnread: false,
      model: 'openai/gpt-5.5',
      userId: 'user-1',
    });
    userEventHandler = null;
    getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'conversation-1',
          title: 'Test conversation',
          createdAt: '2026-04-13T03:50:00.000Z',
          lastActivityAt: '2026-04-13T03:51:00.000Z',
          lastActivityType: 'user_message',
          lastReadMessageSequence: 1,
          latestMessageSequence: 1,
          hasUnread: false,
          model: 'openai/gpt-5.5',
          userId: 'user-1',
        },
      ],
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['randomUUID', 'getRandomValues'])('correlates concurrent creates with %s', async mode => {
    const randomUUID = vi.fn()
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000002');
    const getRandomValues = vi.fn()
      .mockReturnValueOnce(new Uint8Array(16).fill(1))
      .mockReturnValueOnce(new Uint8Array(16).fill(2));
    vi.stubGlobal('crypto', {
      randomUUID: mode === 'randomUUID' ? randomUUID : undefined,
      getRandomValues,
    });
    render(<MemoryRouter><ConversationProvider><Probe /></ConversationProvider></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('conversation-count').textContent).toBe('1'));

    const create = screen.getByText('add-without-activation');
    await act(async () => {
      fireEvent.click(create);
      fireEvent.click(create);
    });
    const ids = createConversation.mock.calls.map(call => call[4]);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(isUuid(id)).toBe(true);
    expect(ids[0]).not.toBe(ids[1]);
    expect(randomUUID).toHaveBeenCalledTimes(mode === 'randomUUID' ? 2 : 0);
    expect(getRandomValues).toHaveBeenCalledTimes(mode === 'getRandomValues' ? 2 : 0);
  });

  it('still creates the conversation without a mutation header when Web Crypto is unavailable', async () => {
    vi.stubGlobal('crypto', undefined);
    render(<MemoryRouter><ConversationProvider><Probe /></ConversationProvider></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('conversation-count').textContent).toBe('1'));
    fireEvent.click(screen.getByText('add-conversation'));
    await waitFor(() => expect(screen.getByTestId('active-conversation').textContent).toBe('conversation-2'));
    expect(createConversation.mock.calls[0][4]).toBeUndefined();
  });

  it.each([true, false])('creates a conversation with activate=%s', async (activate) => {
    render(<MemoryRouter><ConversationProvider><Probe /></ConversationProvider></MemoryRouter>);

    await waitFor(() => expect(screen.getByTestId('conversation-count').textContent).toBe('1'));

    fireEvent.click(screen.getByText(activate ? 'add-conversation' : 'add-without-activation'));
    await waitFor(() => {
      expect(screen.getByTestId('conversation-count').textContent).toBe('2');
      expect(screen.getByTestId('active-conversation').textContent).toBe(activate ? 'conversation-2' : '');
      expect(screen.getByTestId('path').textContent).toBe(activate ? '/conversations/conversation-2' : '/');
    });
  });

  it('publishes repeated New Chat navigation without adding duplicate root history entries', () => {
    render(<MemoryRouter initialEntries={['/conversations/previous', '/']} initialIndex={1}>
      <ConversationProvider><Probe /></ConversationProvider>
    </MemoryRouter>);
    const originalKey = screen.getByTestId('location-key').textContent;

    fireEvent.click(screen.getByText('new-chat'));

    expect(screen.getByTestId('location-key').textContent).not.toBe(originalKey);
    fireEvent.click(screen.getByText('new-chat'));
    fireEvent.click(screen.getByText('back'));

    expect(screen.getByTestId('path')).toHaveTextContent('/conversations/previous');
  });

  const buildProjection = (overrides: Record<string, unknown> = {}) => ({
    id: 'conversation-1',
    title: 'Test conversation',
    createdAt: '2026-04-13T03:50:00.000Z',
    lastActivityAt: '2026-04-13T03:51:00.000Z',
    lastActivityType: 'user_message',
    summaryVersion: 1,
    lastReadMessageSequence: 1,
    latestMessageSequence: 1,
    hasUnread: false,
    model: 'openai/gpt-5.5',
    userId: 'user-1',
    ...overrides,
  });

  it('allows retrying a route lookup that failed outside the conversation list', async () => {
    getConversations.mockResolvedValue({ conversations: [] });
    getConversationById.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(buildProjection());
    render(<MemoryRouter initialEntries={['/conversations/conversation-1']}>
      <ConversationProvider><Probe /></ConversationProvider>
    </MemoryRouter>);
    fireEvent.click(await screen.findByText('retry-load'));
    await waitFor(() => expect(screen.getByTestId('loaded-conversation')).toHaveTextContent('conversation-1'));
    expect(getConversationById).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('retry-load')).toBeNull();
  });

  it('accepts the latest activity when legacy summary versions cross a decimal boundary', async () => {
    getConversations.mockResolvedValue({ conversations: [buildProjection({ summaryVersion: '9' })] });
    render(<MemoryRouter><ConversationProvider><Probe /></ConversationProvider></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('latest-sequence')).toHaveTextContent('1'));
    await act(async () => {
      await userEventHandler?.({
        type: 'conversation.metadata.updated',
        payload: {
          conversationId: 'conversation-1', reason: 'activity',
          summary: buildProjection({ summaryVersion: '10', latestMessageSequence: 2, hasUnread: true }),
        },
      });
    });
    expect(screen.getByTestId('latest-sequence')).toHaveTextContent('2');
    expect(screen.getByTestId('has-unread')).toHaveTextContent('true');
  });

  it('leaves a failed page receipt unread so the viewer can retry the same sequence', async () => {
    const unread = buildProjection({ messagePagingSupported: true, hasUnread: true, lastReadMessageSequence: 0 });
    getConversations.mockResolvedValue({ conversations: [unread] });
    getConversationById.mockResolvedValue(unread);
    markConversationRead.mockRejectedValueOnce(new Error('Offline'));
    render(<MemoryRouter initialEntries={['/conversations/conversation-1']}>
      <ConversationProvider><Probe /></ConversationProvider>
    </MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('has-unread')).toHaveTextContent('true'));
    const read = screen.getByText('mark-read-with-stale-sequence');
    await act(async () => { fireEvent.click(read); });
    expect(screen.getByTestId('has-unread')).toHaveTextContent('true');
    expect(screen.getByTestId('last-read-sequence')).toHaveTextContent('0');
    fireEvent.click(read);
    await waitFor(() => expect(screen.getByTestId('has-unread')).toHaveTextContent('false'));
    expect(markConversationRead).toHaveBeenCalledTimes(2);
  });

  it('marks a background conversation unread when a later assistant message completes locally', async () => {
    render(
      <MemoryRouter>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('latest-sequence').textContent).toBe('1');
    });

    fireEvent.click(screen.getByText('complete-background-message'));

    await waitFor(() => {
      expect(screen.getByTestId('has-unread').textContent).toBe('true');
      expect(screen.getByTestId('latest-sequence').textContent).toBe('2');
    });
  });

  it('keeps a deleted chat out of the sidebar when delayed pin events and list responses arrive', async () => {
    const chat = { id: 'conversation-1', userId: 'user-1', title: 'Pinned chat', pinRevision: 1,
      pinnedAt: '2026-12-22T12:00:00Z', summaryVersion: 3, messagePagingSupported: true };
    let resolveList!: (response: { conversations: typeof chat[] }) => void;
    getConversations.mockReturnValueOnce(new Promise(resolve => { resolveList = resolve; }));
    render(<MemoryRouter><ConversationProvider><Probe /></ConversationProvider></MemoryRouter>);

    const latePin = {
      type: 'conversation.metadata.updated',
      payload: { conversationId: chat.id, reason: 'updated', summary: chat },
    };
    await act(async () => {
      await userEventHandler!({ type: 'conversation.deleted', payload: { conversationId: chat.id, reason: 'deleted' } });
      await userEventHandler!(latePin);
    });
    expect(screen.getByTestId('conversation-count')).toHaveTextContent('0');
    await act(async () => resolveList({ conversations: [chat] }));
    expect(screen.getByTestId('conversation-count')).toHaveTextContent('0');
  });

  it.each([2, 3, null])('preserves newer Fresh and pin events during hydration (snapshot version: %s)', async version => {
    const chat = { id: 'conversation-1', userId: 'user-1', title: 'Chat', pinRevision: 0,
      fresh: false, summaryVersion: 2, messagePagingSupported: true };
    const next = { ...chat, pinRevision: 1, pinnedAt: '2026-12-22T12:00:00Z', fresh: true, summaryVersion: 3 };
    const State = () => {
      const row = React.useContext(ConversationContext)!.conversations[0];
      return <div data-testid="summary">{[row?.summaryVersion, row?.fresh, row?.pinRevision].join('/')}</div>;
    };
    let resolveList!: (response: { conversations: typeof chat[] }) => void;
    getConversations.mockReturnValueOnce(new Promise(resolve => { resolveList = resolve; }));
    render(<MemoryRouter><ConversationProvider><State /></ConversationProvider></MemoryRouter>);
    await act(async () => {
      await userEventHandler!({ type: 'conversation.metadata.updated',
        payload: { conversationId: chat.id, reason: 'updated', summary: next } });
      resolveList({ conversations: version ? [{ ...chat, summaryVersion: version }] : [] });
    });
    expect(screen.getByTestId('summary')).toHaveTextContent('3/true/1');
  });

  it('withdraws cached navigation features on a full refresh from a legacy server', async () => {
    const chat = { id: 'conversation-1', title: 'Chat', summaryVersion: 3, userId: 'user-1' };
    const pinned = { ...chat, messagePagingSupported: true, pinRevision: 2, pinnedAt: '2026-12-22T12:00:00Z' };
    const State = () => {
      const { conversations, currentConversation } = React.useContext(ConversationContext)!;
      return <div data-testid="features">{[conversations[0], currentConversation].map(row =>
        [row?.pinRevision, row?.messagePagingSupported, !!row?.pinnedAt].join('/')).join(',')}</div>;
    };
    getConversationById.mockResolvedValue(pinned);
    getConversations.mockResolvedValueOnce({ conversations: [pinned] }).mockResolvedValueOnce({ conversations: [chat] });
    render(<MemoryRouter initialEntries={['/conversations/conversation-1']}>
      <ConversationProvider><State /></ConversationProvider>
    </MemoryRouter>);
    const features = screen.getByTestId('features');
    await waitFor(() => expect(features).toHaveTextContent('2/true/true,2/true/true'));
    const event = { type: 'conversation.metadata.updated', payload: { conversationId: chat.id, reason: 'updated' } };
    await act(async () => userEventHandler!({ ...event, payload: { ...event.payload, summary: chat } }));
    expect(features).toHaveTextContent('2/true/true,2/true/true');
    await act(async () => userEventHandler!(event));
    await waitFor(() => expect(features).toHaveTextContent('//false,//false'));
  });

  it('preserves Fresh and the selected team when a pin result arrives after changing chat settings', async () => {
    const chat = { id: 'conversation-1', title: 'Chat', summaryVersion: 3, fresh: false,
      userId: 'user-1', messagePagingSupported: true, pinRevision: 0 };
    const State = () => {
      const { conversations, setConversationPin, updateConversation } = React.useContext(ConversationContext)!;
      const row = conversations[0];
      return row && <button onClick={() => {
        void setConversationPin!(row);
        updateConversation(chat.id, 'Renamed', 'test/model', undefined, { enabled: true, mode: 'team', teamId: 'review' }, true);
      }}>{[row.title, row.fresh, row.pinRevision, row.delegation?.teamId ?? 'none'].join('/')}</button>;
    };
    getConversations.mockResolvedValueOnce({ conversations: [chat] });
    setPin.mockResolvedValueOnce({ ...chat, pinRevision: 1, pinnedAt: '2026-12-22T12:00:00Z' });
    render(<MemoryRouter><ConversationProvider><State /></ConversationProvider></MemoryRouter>);
    const button = await screen.findByText('Chat/false/0/none');
    await act(async () => { fireEvent.click(button); });
    expect(button).toHaveTextContent('Renamed/true/1/review');
  });

  it('does not restore pin controls when a pending pin finishes after rollback', async () => {
    const chat = { id: 'conversation-1', title: 'Chat', summaryVersion: 3, userId: 'user-1', messagePagingSupported: true };
    const pinned = { ...chat, pinRevision: 2, pinnedAt: '2026-12-22T12:00:00Z' };
    const State = () => {
      const { conversations, setConversationPin } = React.useContext(ConversationContext)!;
      const row = conversations[0];
      return row && <button onClick={() => void setConversationPin!(row)}>{row.pinRevision ?? 'disabled'}</button>;
    };
    let finish!: (row: typeof pinned) => void;
    setPin.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    getConversations.mockResolvedValueOnce({ conversations: [pinned] });
    render(<MemoryRouter><ConversationProvider><State /></ConversationProvider></MemoryRouter>);
    fireEvent.click(await screen.findByText('2'));
    await act(async () => userEventHandler!({ type: 'conversation.metadata.updated',
      payload: { conversationId: chat.id, reason: 'updated', summary: { ...chat, summaryVersion: 4 } } }));
    expect(screen.getByText('disabled')).toBeInTheDocument();
    await act(async () => finish({ ...pinned, pinRevision: 3, pinnedAt: '' }));
    expect(screen.getByRole('button')).toHaveTextContent('disabled');
  });

  it('applies projection updates from user events without refreshing conversations', async () => {
    render(
      <MemoryRouter>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(subscribeMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('latest-sequence').textContent).toBe('1');
    });

    await act(async () => {
      await userEventHandler?.({
        id: 'event-1',
        userId: 'user-1',
        sequence: 1,
        type: 'conversation.metadata.updated',
        payload: {
          conversationId: 'conversation-1',
          reason: 'activity',
          summary: buildProjection({
            lastActivityAt: '2026-04-13T03:52:19.000Z',
            lastActivityType: 'assistant_message',
            summaryVersion: 11,
            latestMessageSequence: 2,
            hasUnread: true,
          }),
        },
        createdAt: '2026-04-14T12:00:00.000Z',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('latest-sequence').textContent).toBe('2');
      expect(screen.getByTestId('has-unread').textContent).toBe('true');
    });

    expect(getConversations).toHaveBeenCalledTimes(1);
  });

  it('upserts a self-originated created conversation event without refetching or duplicating', async () => {
    render(
      <MemoryRouter>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('conversation-count').textContent).toBe('1');
    });

    fireEvent.click(screen.getByText('add-conversation'));

    await waitFor(() => {
      expect(screen.getByTestId('conversation-count').textContent).toBe('2');
    });

    const refreshCallsBeforeEvent = getConversations.mock.calls.length;

    await act(async () => {
      await userEventHandler?.({
        id: 'event-created-local',
        userId: 'user-1',
        sequence: 2,
        type: 'conversation.metadata.updated',
        payload: {
          conversationId: 'conversation-2',
          reason: 'created',
          summary: {
            id: 'conversation-2',
            title: 'Created locally',
            createdAt: '2026-04-13T03:53:00.000Z',
            lastActivityAt: '2026-04-13T03:53:00.000Z',
            lastActivityType: 'user_message',
            summaryVersion: 12,
            lastReadMessageSequence: 0,
            latestMessageSequence: 0,
            hasUnread: false,
            model: 'openai/gpt-5.5',
            userId: 'user-1',
          },
          origin: {
            originatorUserId: 'user-1',
            clientMutationId: 'mutation-local',
          },
        },
        createdAt: '2026-04-14T12:01:00.000Z',
      });
    });

    expect(getConversations).toHaveBeenCalledTimes(refreshCallsBeforeEvent);
    expect(screen.getByTestId('conversation-count').textContent).toBe('2');
  });

  it('upserts an externally created conversation event without refetching', async () => {
    render(
      <MemoryRouter>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('conversation-count').textContent).toBe('1');
    });

    await act(async () => {
      await userEventHandler?.({
        id: 'event-created-external',
        userId: 'user-1',
        sequence: 3,
        type: 'conversation.metadata.updated',
        payload: {
          conversationId: 'conversation-external',
          reason: 'created',
          summary: {
            id: 'conversation-external',
            title: 'Scheduled task conversation',
            createdAt: '2026-04-13T03:55:00.000Z',
            lastActivityAt: '2026-04-13T03:55:00.000Z',
            lastActivityType: 'scheduled_task_message',
            summaryVersion: 13,
            lastReadMessageSequence: 0,
            latestMessageSequence: 1,
            hasUnread: true,
            model: 'openai/gpt-5.5',
            userId: 'user-1',
          },
        },
        createdAt: '2026-04-14T12:02:00.000Z',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('conversation-count').textContent).toBe('2');
    });

    expect(getConversations).toHaveBeenCalledTimes(1);
  });

  it('clears unread state when marking a conversation read with a stale sequence', async () => {
    markConversationRead.mockResolvedValue({ lastReadMessageSequence: 2 });

    render(
      <MemoryRouter>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('latest-sequence').textContent).toBe('1');
    });

    fireEvent.click(screen.getByText('complete-background-message'));

    await waitFor(() => {
      expect(screen.getByTestId('has-unread').textContent).toBe('true');
      expect(screen.getByTestId('latest-sequence').textContent).toBe('2');
    });

    fireEvent.click(screen.getByText('mark-read-with-stale-sequence'));

    await waitFor(() => {
      expect(screen.getByTestId('has-unread').textContent).toBe('false');
      expect(screen.getByTestId('last-read-sequence').textContent).toBe('2');
    });
  });

  it('applies active-conversation read_state projections without refreshing', async () => {
    markConversationRead.mockResolvedValue({ lastReadMessageSequence: 2 });

    render(
      <MemoryRouter initialEntries={['/conversations/conversation-1']}>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    // List hydration can finish before route activation. Send subsequent activity only
    // after the active conversation has loaded and its initial read handling has run.
    await waitFor(() => {
      expect(screen.getByTestId('loaded-conversation').textContent).toBe('conversation-1');
      expect(screen.getByTestId('last-read-sequence').textContent).toBe('1');
    });

    expect(markConversationRead).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('complete-background-message'));

    await waitFor(() => {
      expect(screen.getByTestId('latest-sequence').textContent).toBe('2');
      expect(screen.getByTestId('has-unread').textContent).toBe('true');
    });

    expect(markConversationRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('mark-read-with-stale-sequence'));

    await waitFor(() => {
      expect(screen.getByTestId('last-read-sequence').textContent).toBe('2');
      expect(screen.getByTestId('has-unread').textContent).toBe('false');
    });

    const refreshCallsBeforeEvent = getConversations.mock.calls.length;

    await act(async () => {
      await userEventHandler?.({
        id: 'event-read-echo',
        userId: 'user-1',
        sequence: 4,
        type: 'conversation.metadata.updated',
        payload: {
          conversationId: 'conversation-1',
          reason: 'read_state',
          summary: buildProjection({
            summaryVersion: 14,
            lastActivityAt: '2026-04-14T12:03:00.000Z',
            lastActivityType: 'assistant_message',
            lastReadMessageSequence: 2,
            latestMessageSequence: 2,
            hasUnread: false,
          }),
        },
        createdAt: '2026-04-14T12:03:00.000Z',
      });
    });

    expect(getConversations).toHaveBeenCalledTimes(refreshCallsBeforeEvent);
  });

  it('marks an unread conversation read once when its route becomes active', async () => {
    markConversationRead.mockResolvedValue({ lastReadMessageSequence: 2 });
    getConversations.mockResolvedValue({
      conversations: [buildProjection({
        lastReadMessageSequence: 1,
        latestMessageSequence: 2,
        hasUnread: true,
      })],
      continuation: { userEvents: { cursor: 0 } },
    });

    render(
      <MemoryRouter initialEntries={['/conversations/conversation-1']}>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(markConversationRead).toHaveBeenCalledWith('conversation-1', 2);
      expect(screen.getByTestId('has-unread').textContent).toBe('false');
    });

    expect(markConversationRead).toHaveBeenCalledTimes(1);
  });

  it('falls back to refreshing conversations when a metadata event arrives without a summary projection', async () => {
    render(
      <MemoryRouter initialEntries={['/conversations/conversation-1']}>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('latest-sequence').textContent).toBe('1');
    });

    getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'conversation-1',
          title: 'Test conversation',
          createdAt: '2026-04-13T03:50:00.000Z',
          lastActivityAt: '2026-04-13T03:52:00.000Z',
          lastActivityType: 'user_message',
          lastReadMessageSequence: 2,
          latestMessageSequence: 2,
          hasUnread: false,
          model: 'openai/gpt-5.5',
          userId: 'user-1',
        },
      ],
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });

    const refreshCallsBeforeEvent = getConversations.mock.calls.length;
    const setTimeoutSpy = vi
      .spyOn(window, 'setTimeout')
      .mockImplementation(((callback: TimerHandler) => {
        if (typeof callback === 'function') {
          callback();
        }

        return 1 as unknown as number;
      }) as typeof window.setTimeout);

    try {
      await act(async () => {
        await userEventHandler?.({
          id: 'event-legacy-read-state',
          userId: 'user-1',
          sequence: 5,
          type: 'conversation.metadata.updated',
          payload: {
            conversationId: 'conversation-1',
            reason: 'activity',
          },
          createdAt: '2026-04-14T12:04:00.000Z',
        });
      });

      expect(getConversations).toHaveBeenCalledTimes(refreshCallsBeforeEvent + 1);
      expect(screen.getByTestId('latest-sequence').textContent).toBe('2');
      expect(screen.getByTestId('last-read-sequence').textContent).toBe('2');
      expect(screen.getByTestId('has-unread').textContent).toBe('false');
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('does not auto-advance read state when activity arrives for the active conversation', async () => {
    render(
      <MemoryRouter initialEntries={['/conversations/conversation-1']}>
        <ConversationProvider>
          <Probe />
        </ConversationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('loaded-conversation').textContent).toBe('conversation-1');
      expect(screen.getByTestId('last-read-sequence').textContent).toBe('1');
    });

    expect(markConversationRead).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('complete-background-message'));

    await waitFor(() => {
      expect(screen.getByTestId('latest-sequence').textContent).toBe('2');
      expect(screen.getByTestId('last-read-sequence').textContent).toBe('1');
      expect(screen.getByTestId('has-unread').textContent).toBe('true');
    });

    expect(markConversationRead).not.toHaveBeenCalled();
  });
});
