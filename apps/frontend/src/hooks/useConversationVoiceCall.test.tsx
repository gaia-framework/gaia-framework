import { useState } from 'react';
import { BrowserVoiceMediaSession } from '@gaia-framework/browser-sdk';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationVoiceCall } from '../components/Chat/Voice/ConversationVoiceCall';
import { VoiceCallShell } from '../components/Chat/Voice/VoiceCallShell';
import { ConversationProvider } from '../contexts/ConversationProvider';
import { MessagesProvider } from '../contexts/MessagesProvider';
import { useConversation } from './useConversation';
import { useMessages } from './useMessages';
import ChatPage from '../pages/Chat/ChatPage';
import type { ChatMessage } from '../types';
import { voiceCallCoordinator } from '../services/voice/VoiceCallCoordinator';

const liveCaptures: Array<{ phase: string; conversationId: string; events: any[] }> = process.env.GAIA_VOICE_EVENTS
  ? JSON.parse(readFileSync(process.env.GAIA_VOICE_EVENTS, 'utf8')) : [];

const addConversation = vi.fn();
const startRecording = vi.fn();
const stopRecording = vi.fn();
const settings = { realtimeProvider: 'openai', realtimeVoice: 'marin', enabledTools: {}, streamingEnabled: true, realtimeCallDisplayMode: 'inline' };
const summary = (id: string) => ({ id, title: 'Voice Call', model: 'openai/gpt-6-astra', createdAt: '2026-09-06T12:00:00Z' });
const services = { realtimeService: {
  getVoiceSession: vi.fn(async () => ({
    session: { conversationId: 'first', status: 'disconnected' },
    entries: [], tasks: [], pendingRequests: [],
  })),
}, conversationService: {
  getConversations: vi.fn(async () => ({ conversations: [] })),
  getConversationById: vi.fn(async (id: string) => summary(id)),
  createConversation: vi.fn(async (...args: unknown[]) => summary(await addConversation(...args))),
  markConversationRead: vi.fn(async () => ({})),
}, messageService: { getMessagesByConversationId: vi.fn(async (): Promise<ChatMessage[]> => []), getSignedMediaUrl: vi.fn() } };
const runActivity = { pendingRuns: new Map(), isConversationWaiting: () => false };
vi.mock('./useRunActivity', () => ({ useRunActivity: () => runActivity }));
vi.mock('../components/Chat/InputArea/InputArea', () => ({ default: ({ onVoiceCallRequest }: { onVoiceCallRequest: () => void }) => <button onClick={onVoiceCallRequest}>Open call</button> }));
vi.mock('./useVoices', () => ({ default: () => ({ currentVoice: undefined }) }));
vi.mock('./audio/useAudio', () => ({ useAudio: () => ({ volume: 1, handleAudioPlay: vi.fn(), handleAudioEnd: vi.fn() }) }));
const subscribe = () => () => undefined;
const setHydrationCursor = () => undefined;
vi.mock('./useServices', () => ({ useServices: () => services }));
vi.mock('./useAuth', () => ({ useAuth: () => ({ accessToken: 'test' }) }));
vi.mock('./index', () => ({
  useAuth: () => ({ accessToken: 'test' }),
  useUserEvents: () => ({ subscribe, setHydrationCursor }),
}));
const voiceModel = { id: 'openai:gpt-realtime', provider: 'openai', providerModel: 'gpt-realtime',
  displayName: 'GPT Realtime', runtime: 'realtime', protocolVersion: 0, websocketRoute: '/realtime',
  defaultVoice: 'marin', voices: [{ id: 'marin', displayName: 'Marin' }] };
const liveModel = { ...voiceModel, id: 'live', runtime: 'live', providerModel: 'gpt-live-1.1', displayName: 'Live',
  capabilities: { textContext: true }, websocketRoute: '/live', protocolVersion: 1 };
let initialModel = voiceModel;
const refreshVoiceModels = vi.fn();
vi.mock('./useSettings', () => ({ useSettings: () => ({ settings, setSettings: vi.fn() }) }));
vi.mock('./useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('./voice/useVoiceSelection', () => ({
  useVoiceSelection: () => {
    const [model, select] = useState(initialModel);
    return { models: [voiceModel, liveModel], model,
      voice: model.voices[0], loading: false, refresh: refreshVoiceModels,
      selectModel: (id: string) => select(id === liveModel.id ? liveModel : voiceModel), selectVoice: vi.fn()
    };
  }
}));
vi.mock('./useModels', () => ({ default: () => ({ selectedModel: 'openai/gpt-6-astra' }) }));
vi.mock('./audio/useAudioSession', () => ({ useAudioSession: () => ({
  startRecording, stopRecording, playAudioFromBase64: vi.fn(),
  clearPlayer: vi.fn(), waitForPlaybackCompletion: vi.fn(),
}) }));

// Only the browser's network/audio boundary is fake; both call controls, voice
// lifecycle and WebSocket URL/event ownership are production implementations.
class TestSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static sockets: TestSocket[] = [];
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = 3; });
  constructor(readonly url: string) { TestSocket.sockets.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
}

function Page({ surface }: { surface: 'inline' | 'modal' | 'chat' }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { activeConversationId: conversationId, startNewChat, setActiveConversation } = useConversation();
  const { messages } = useMessages();
  const [visible, setVisible] = useState(true);
  return <>
    <button data-testid="new" onClick={startNewChat}>New chat</button>
    <button data-testid="existing" onClick={() => void setActiveConversation('existing')}>Existing chat</button>
    <button data-testid="reopen" onClick={() => void setActiveConversation(liveCaptures[0]?.conversationId ?? 'existing')}>Reopen captured chat</button>
    <button data-testid="hide" onClick={() => setVisible(false)}>Hide call</button>
    <button data-testid="settings" onClick={() => navigate(`${location.pathname}#settings`)}>Settings</button>
    <div data-testid="path">{location.pathname}</div>
    <output data-testid="messages">{JSON.stringify(messages.get(conversationId ?? '') ?? [])}</output>
    {surface === 'chat' ? visible && <VoiceCallShell><ChatPage /></VoiceCallShell> : surface === 'inline'
      ? visible && <ConversationVoiceCall display="inline" backendUrl="ws://localhost:3001/realtime" conversationId={conversationId} onClose={() => setVisible(false)} />
      : <ConversationVoiceCall display="modal" backendUrl="ws://localhost:3001/realtime" conversationId={conversationId} show={visible} onClose={() => setVisible(false)} />}
  </>;
}

function deferred() {
  let resolve!: (id: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe.each(['inline', 'modal', 'chat'] as const)('%s voice conversation ownership', (surface) => {
  beforeEach(() => {
    vi.clearAllMocks();
    initialModel = voiceModel;
    TestSocket.sockets = [];
    vi.stubGlobal('WebSocket', TestSocket);
    addConversation.mockResolvedValue('created');
    services.messageService.getMessagesByConversationId.mockResolvedValue([]);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const setup = (path = '/') => {
    const view = render(<MemoryRouter initialEntries={[path]}><ConversationProvider><MessagesProvider><Routes>
    <Route path="/" element={<Page surface={surface} />} />
    <Route path="/conversations/:conversationId" element={<Page surface={surface} />} />
  </Routes></MessagesProvider></ConversationProvider></MemoryRouter>);
    if (surface === 'chat') fireEvent.click(screen.getByRole('button', { name: 'Open call' }));
    return view;
  };
  const clickConnect = () => fireEvent.click(screen.getByRole('button', { name: 'Connect', hidden: true }));
  const lastSocket = () => TestSocket.sockets.at(-1)!;
  const expectSocket = async (id: string) => {
    await waitFor(() => expect(new URL(lastSocket().url).searchParams.get('conversationId')).toBe(id));
    act(() => lastSocket().open());
  };

  const enterGuidance = () => {
    if (surface !== 'modal') fireEvent.click(screen.getAllByText('Voice guidance')[0]);
    fireEvent.change(screen.getByPlaceholderText('Set the greeting or speaking style for this call.'), {
      target: { value: 'Private guidance for this call' },
    });
  };

  if (surface === 'chat') {
    it('disconnects a configuring Live session before another chat receives its captions or recordings', async () => {
      initialModel = liveModel;
      vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
      const permission = Promise.withResolvers<boolean>();
      startRecording.mockReturnValueOnce(permission.promise);
      setup('/conversations/first');
      clickConnect();
      await expectSocket('first');
      const socket = lastSocket();
      const emit = (type: string, payload: unknown, sequence: number) => act(() => socket.onmessage?.({ data: JSON.stringify({
        version: 1, sessionId: 'call-a', conversationId: 'first', epoch: 1, generation: 1, type, payload, sequence,
      }) }));
      emit('voice.session.ready', { voice: 'marin', model: { ...liveModel,
        audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 } } }, 1);
      await waitFor(() => expect(startRecording).toHaveBeenCalledOnce());
      expect(screen.getByText('Configuring')).toBeVisible();
      fireEvent.click(screen.getByTestId('existing'));
      expect(screen.getByTestId('path')).toHaveTextContent('/conversations/existing');
      emit('conversation.entry.added', { entry: { id: 'entry-a', messageId: 'message-a', speaker: 'user',
        sessionId: 'call-a', text: 'Private caption', revision: 1, index: 1 } }, 2);
      await act(async () => permission.resolve(true));
      expect(screen.getByTestId('messages')).not.toHaveTextContent('Private caption');
      expect(screen.queryByRole('button', { name: 'Call recordings and export' })).toBeNull();
      expect(screen.queryByText('Ready')).toBeNull();
      expect(socket.close).toHaveBeenCalled();
      expect(voiceCallCoordinator.getInput()).toBeUndefined();
    });

    it('keeps a replacement Live socket in Reconnecting until the call is ready again', async () => {
      initialModel = liveModel;
      vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
      startRecording.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
      setup('/conversations/first');
      clickConnect();
      await expectSocket('first');

      const admit = (epoch: number) => act(() => lastSocket().onmessage?.({ data: JSON.stringify({
        version: 1, sessionId: 'call-a', conversationId: 'first', epoch, generation: 1,
        type: 'voice.session.ready', sequence: 1,
        payload: { voice: 'marin', model: { ...liveModel, audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 } } },
      }) }));
      admit(1);
      expect(await screen.findByText('Ready')).toBeVisible();
      act(() => lastSocket().onclose?.({ code: 1006, reason: '' }));
      expect(screen.getByText('Reconnecting')).toBeVisible();
      await waitFor(() => expect(TestSocket.sockets).toHaveLength(2), { timeout: 2000 });
      await expectSocket('first');
      expect(screen.getByText('Reconnecting')).toBeVisible();
      expect(screen.queryByText('Configuring')).toBeNull();
      admit(2);
      expect(await screen.findByText('Ready')).toBeVisible();
    });

    it('closes a pending Live transport on navigation even before the socket opens', async () => {
      initialModel = liveModel;
      vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
      setup('/conversations/first');
      clickConnect();
      const socket = lastSocket();
      fireEvent.click(screen.getByTestId('existing'));
      expect(socket.close).toHaveBeenCalled();
      act(() => socket.open());
      expect(socket.send).not.toHaveBeenCalled();
    });

    it('retains Live guidance only when activating the conversation created by Connect', async () => {
      initialModel = liveModel;
      vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
      setup();
      enterGuidance();
      clickConnect();
      await expectSocket('created');
      expect(JSON.parse(lastSocket().send.mock.calls[0][0])).toMatchObject({
        type: 'voice.session.configure',
        payload: { conversationId: 'created', voiceInstructions: 'Private guidance for this call' },
      });
      expect(TestSocket.sockets).toHaveLength(1);
    });

    it('never sends hidden inline Live guidance to Realtime, even without changing chat', async () => {
      initialModel = liveModel;
      setup('/conversations/first');
      enterGuidance();
      fireEvent.change(screen.getByRole('combobox', { name: 'Voice model' }), { target: { value: voiceModel.id } });
      expect(screen.queryByText('Voice guidance')).toBeNull();
      clickConnect();
      await expectSocket('first');
      expect(JSON.parse(lastSocket().send.mock.calls[0][0]).payload).not.toHaveProperty('instructions');
    });

    it('clears the unsent Live draft when New Chat replaces the blank page', () => {
      initialModel = liveModel;
      setup();
      enterGuidance();
      fireEvent.click(screen.getByTestId('new'));
      expect(screen.getByPlaceholderText('Set the greeting or speaking style for this call.')).toHaveValue('');
    });
  }

  it('resets Live guidance for a different conversation', async () => {
    initialModel = liveModel;
    vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
    setup('/conversations/first');
    enterGuidance();
    fireEvent.click(screen.getByTestId('existing'));
    expect(screen.getByPlaceholderText('Set the greeting or speaking style for this call.')).toHaveValue('');
    clickConnect();
    await expectSocket('existing');
    expect(JSON.parse(lastSocket().send.mock.calls[0][0]).payload).not.toHaveProperty('voiceInstructions');
  });

  if (surface === 'modal') it('keeps explicit Realtime instructions separate when switching runtimes', async () => {
    setup('/conversations/first');
    const model = screen.getByRole('combobox', { name: 'Voice model' });
    fireEvent.change(screen.getByPlaceholderText('Leave blank to use your existing settings.'), {
      target: { value: 'Realtime only' },
    });
    fireEvent.change(model, { target: { value: liveModel.id } });
    expect(screen.getByPlaceholderText('Set the greeting or speaking style for this call.')).toHaveValue('');
    enterGuidance();
    fireEvent.change(model, { target: { value: voiceModel.id } });
    clickConnect();
    await expectSocket('first');
    expect(JSON.parse(lastSocket().send.mock.calls[0][0]).payload.instructions).toBe('Realtime only');
  });

  it('creates on first Connect, creates again after New Chat, and reuses the selected sidebar conversation', async () => {
    setup();
    expect(TestSocket.sockets).toHaveLength(0);
    expect(addConversation).not.toHaveBeenCalled();
    clickConnect();
    await expectSocket('created');
    expect(screen.getByTestId('path').textContent).toBe('/conversations/created');
    expect(addConversation).toHaveBeenCalledWith('Voice Call', 'openai/gpt-6-astra', undefined, undefined, expect.any(String));
    fireEvent.click(screen.getByRole('button', { name: 'End Call', hidden: true }));
    fireEvent.click(screen.getByTestId('new'));
    expect(screen.getByTestId('path').textContent).toBe('/');
    expect(addConversation).toHaveBeenCalledTimes(1);
    addConversation.mockResolvedValue('second');
    clickConnect();
    await expectSocket('second');
    expect(addConversation).toHaveBeenCalledTimes(2);
    const previousSocket = lastSocket();
    fireEvent.click(screen.getByTestId('existing'));
    expect(previousSocket.close).toHaveBeenCalled();
    expect(stopRecording).toHaveBeenCalled();
    expect(TestSocket.sockets).toHaveLength(2);
    clickConnect();
    await expectSocket('existing');
    expect(addConversation).toHaveBeenCalledTimes(2);
    // Late traffic from a closed call cannot mutate the selected conversation.
    act(() => previousSocket.onmessage?.({ data: JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'stale', item_id: 'old' }) }));
    expect(screen.getByTestId('messages').textContent).toBe('[]');
  });

  it('reconnects to the same conversation without creating another one', async () => {
    setup('/conversations/existing');
    clickConnect();
    await expectSocket('existing');
    fireEvent.click(screen.getByRole('button', { name: 'End Call', hidden: true }));
    clickConnect();
    await waitFor(() => expect(TestSocket.sockets).toHaveLength(2));
    await expectSocket('existing');
    expect(addConversation).not.toHaveBeenCalled();
  });

  it('stops its media when another call surface acquires the application window', async () => {
    setup('/conversations/existing');
    clickConnect(); await expectSocket('existing');
    const first = lastSocket(); const other = {}; const stopOther = vi.fn();
    try {
      act(() => voiceCallCoordinator.acquire(other, stopOther));
      expect(first.close).toHaveBeenCalled();
      expect(stopRecording).toHaveBeenCalled();
      clickConnect();
      await waitFor(() => expect(TestSocket.sockets).toHaveLength(2));
      expect(stopOther).toHaveBeenCalledTimes(1);
    } finally { voiceCallCoordinator.release(other); }
  });

  it('cannot resurrect pending conversation creation after another call takes ownership', async () => {
    const pending = deferred(); addConversation.mockReturnValueOnce(pending.promise);
    setup(); clickConnect();
    const other = {};
    try {
      act(() => voiceCallCoordinator.acquire(other, () => undefined));
      await act(async () => pending.resolve('late-created'));
      expect(TestSocket.sockets).toHaveLength(0);
      expect(screen.getByTestId('path').textContent).toBe('/');
    } finally { voiceCallCoordinator.release(other); }
  });

  it('shows user and assistant transcript deltas in an existing conversation without a reload', async () => {
    let resolveHistory!: (messages: ChatMessage[]) => void;
    if (surface === 'chat') services.messageService.getMessagesByConversationId.mockReturnValueOnce(
      new Promise<ChatMessage[]>(resolve => { resolveHistory = resolve; }));
    setup();
    fireEvent.click(screen.getByTestId('existing'));
    clickConnect();
    await expectSocket('existing');
    act(() => {
      for (const role of ['user', 'assistant']) {
        const source = { sessionId: 'session', turnId: 'turn', entryId: role, entryRole: role,
          role, entryIndex: role === 'user' ? 0 : 1, timelineItemId: `item-${role}`, contentItemId: `content-${role}` };
        lastSocket().onmessage?.({ data: JSON.stringify({ type: 'conversation.entry.created', ...source }) });
        lastSocket().onmessage?.({ data: JSON.stringify({ type: 'conversation.entry.delta', ...source, delta: `${role} live words` }) });
      }
    });
    expect(screen.getByTestId('messages').textContent).toContain('user live words');
    expect(screen.getByTestId('messages').textContent).toContain('assistant live words');
    if (surface === 'chat') {
      expect(screen.getByText('user live words')).toBeVisible();
      expect(screen.getByText('assistant live words')).toBeVisible();
      // A history response begun before the call must not erase live rows.
      await act(async () => resolveHistory([]));
      expect(screen.getByText('user live words')).toBeVisible();
      expect(screen.getByText('assistant live words')).toBeVisible();
    }
  });

  it('does not disconnect for a settings hash on the same conversation', async () => {
    setup('/conversations/existing');
    clickConnect();
    await expectSocket('existing');
    fireEvent.click(screen.getByTestId('settings'));
    expect(lastSocket().close).not.toHaveBeenCalled();
    expect(TestSocket.sockets).toHaveLength(1);
  });

  if (surface === 'chat') it('renders canonical voice deltas below hydrated history before persistence', async () => {
    services.messageService.getMessagesByConversationId.mockResolvedValue([
      { id: 'saved-user', role: 'user', sequence: 1, content: [{ type: 'text', text: 'Saved question' }] },
      { id: 'saved-assistant', role: 'assistant', sequence: 2, content: [{ type: 'text', text: 'Saved answer' }] },
    ]);
    setup('/conversations/existing');
    await waitFor(() => expect(screen.getByText('Saved answer')).toBeVisible());
    clickConnect();
    await expectSocket('existing');
    for (const role of ['user', 'assistant'] as const) {
      const source = { sessionId: 'new-session', turnId: 'new-turn', entryId: `new-${role}`,
        entryRole: role, entryIndex: role === 'user' ? 0 : 1 };
      act(() => lastSocket().onmessage?.({ data: JSON.stringify({
        type: 'conversation.entry.created', ...source, firstTimelineItemId: `item-${role}`,
      }) }));
      act(() => lastSocket().onmessage?.({ data: JSON.stringify({
        type: 'conversation.entry.delta', ...source, timelineItemId: `item-${role}`,
        contentItemId: `content-${role}`, delta: `Live ${role} words`,
      }) }));
      const liveRow = screen.getByText(`Live ${role} words`);
      expect(liveRow).toBeVisible();
      expect(screen.getByText('Saved answer').compareDocumentPosition(liveRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    const rows: ChatMessage[] = JSON.parse(screen.getByTestId('messages').textContent!);
    expect(rows.map(row => row.realtime?.source?.entryId ?? row.id)).toEqual([
      'saved-user', 'saved-assistant', 'new-user', 'new-assistant',
    ]);
  });

  it.each(['new', 'existing', 'hide'] as const)('does not navigate or connect when a pending creation finishes after %s', async (action) => {
    const pending = deferred();
    addConversation.mockReturnValue(pending.promise);
    setup();
    clickConnect();
    expect(screen.getByRole('button', { name: 'Creating conversation…', hidden: true })).toBeDisabled();
    fireEvent.click(screen.getByTestId(action));
    await act(async () => pending.resolve('late'));
    expect(screen.getByTestId('path').textContent).toBe(action === 'existing' ? '/conversations/existing' : '/');
    expect(TestSocket.sockets).toHaveLength(0);
    expect(addConversation).toHaveBeenCalledTimes(1);
  });

  it('ignores pending creation on unmount', async () => {
    const pending = deferred();
    addConversation.mockReturnValue(pending.promise);
    const view = setup();
    clickConnect();
    view.unmount();
    await act(async () => pending.resolve('late'));
    expect(TestSocket.sockets).toHaveLength(0);
  });

  it('reports creation failure without leaking details and allows retry', async () => {
    addConversation.mockRejectedValueOnce(new Error('private server detail'));
    setup();
    clickConnect();
    await waitFor(() => expect(screen.getByRole('alert', { hidden: true }).textContent).toBe('Unable to start the voice call. Please try again.'));
    expect(TestSocket.sockets).toHaveLength(0);
    clickConnect();
    await expectSocket('created');
  });

  for (const capture of liveCaptures) {
    it(`renders real upstream ${capture.phase} events before completion and after history hydration`, async () => {
      const previousMessages = liveCaptures.slice(0, liveCaptures.indexOf(capture)).flatMap(previous =>
        previous.events.filter(event => event.type === 'conversation.message.persisted').map(event => event.message));
      services.messageService.getMessagesByConversationId.mockResolvedValue(previousMessages);
      setup(`/conversations/${capture.conversationId}`);
      clickConnect();
      await expectSocket(capture.conversationId);
      const liveText = capture.events.filter(event => event.type === 'conversation.message.persisted')
        .map(event => ({ role: event.role, text: event.message.content.filter((item: any) => item.type === 'text').map((item: any) => item.text).join('') }));
      expect(liveText.map(item => item.role)).toEqual(expect.arrayContaining(['user', 'assistant']));
      for (const event of capture.events) {
        await act(async () => lastSocket().onmessage?.({ data: JSON.stringify(event) }));
        if (event.type === 'conversation.entry.delta' && event.delta?.trim()) {
          const rows: ChatMessage[] = JSON.parse(screen.getByTestId('messages').textContent!);
          const row = rows.find(item => item.realtime?.source?.entryId === event.entryId);
          const text = row?.content.map(item => item.type === 'text' && 'text' in item ? item.text : '').join('').trim();
          expect(text, 'Live delta is visible before persistence').toBeTruthy();
          if (surface === 'chat') expect(screen.getAllByText(text!).length).toBeGreaterThan(0);
        }
        if (event.type === 'conversation.message.persisted') {
          for (const item of event.message.content.filter((item: any) => item.type === 'text' && item.text.trim())) {
            expect(screen.getByTestId('messages').textContent).toContain(item.text);
            if (surface === 'chat') expect(screen.getAllByText(item.text).length).toBeGreaterThan(0);
          }
        }
      }
      fireEvent.click(screen.getByRole('button', { name: 'End Call', hidden: true }));
      for (const item of liveText) expect(screen.getByTestId('messages').textContent).toContain(item.text);
      if (surface === 'chat') {
        const rows: ChatMessage[] = JSON.parse(screen.getByTestId('messages').textContent!);
        const sequences = rows.flatMap(row => typeof row.sequence === 'number' ? [row.sequence] : []);
        expect(sequences, 'New call rows append below saved history, not above the viewport').toEqual([...sequences].sort((a, b) => a - b));
      }
    });
  }

  if (liveCaptures.length > 1) it('keeps live messages visible across leaving and reopening the same conversation without remounting message state', async () => {
    const id = liveCaptures[0].conversationId;
    setup(`/conversations/${id}`);
    for (const capture of liveCaptures) {
      clickConnect();
      await expectSocket(id);
      for (const event of capture.events) {
        await act(async () => lastSocket().onmessage?.({ data: JSON.stringify(event) }));
        if (event.type === 'conversation.message.persisted') {
          for (const item of event.message.content.filter((item: any) => item.type === 'text' && item.text.trim())) {
            expect(screen.getByTestId('messages').textContent).toContain(item.text);
            if (surface === 'chat') expect(screen.getAllByText(item.text).length).toBeGreaterThan(0);
          }
        }
      }
      fireEvent.click(screen.getByRole('button', { name: 'End Call', hidden: true }));
      fireEvent.click(screen.getByTestId('new'));
      fireEvent.click(screen.getByTestId('reopen'));
    }
  });
});
