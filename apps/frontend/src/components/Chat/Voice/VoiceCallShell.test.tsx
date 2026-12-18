import { useContext, useState, type ContextType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VoicePresence } from '../../../utils/voice/VoicePresence';
import { VoiceCaptionPreviews } from '../../../utils/voice/VoiceCaptionPreviews';
import { voiceCallCoordinator } from '../../../services/voice/VoiceCallCoordinator';
import { useVoiceComposerInput } from '../../../hooks/voice/useVoiceComposerInput';
import { VoiceCallShell, useVoiceCallDock } from './VoiceCallShell';
import { AuthContext } from '../../../contexts/AuthContext';
import { RunActivityContext, type PendingConversationRun } from '../../../contexts/RunActivityContext';
import { ServicesContext } from '../../../contexts/ServicesContext';
import { SettingsContext } from '../../../contexts/SettingsContext';
import { RunCompanionShell } from '../Companion/RunCompanionShell';
import { RunDock } from '../Companion/RunDock';

const fixture = vi.hoisted(() => ({
  routed: undefined as { id: string; fresh?: boolean; workUpdates?: 'on_request' } | undefined,
  display: 'inline', start: vi.fn(), end: vi.fn(), mute: vi.fn(), speak: vi.fn(), stop: vi.fn(),
  mount: vi.fn(), persist: vi.fn(), callback: vi.fn(), notify: vi.fn(), info: vi.fn(), dismiss: vi.fn(),
}));
vi.mock('react-toastify', () => ({ toast: { error: fixture.notify, info: fixture.info, dismiss: fixture.dismiss } }));

const previews = new VoiceCaptionPreviews();
const model = {
  id: 'live', runtime: 'live', provider: 'openai', displayName: 'Live',
  capabilities: { fullCallRecording: true, textContext: true }, voices: [{ id: 'marin' }],
};
const selection = {
  model, models: [model], voice: model.voices[0], refresh: vi.fn(), loading: false,
};

vi.mock('../../../hooks/voice/useVoiceSelection', () => ({ useVoiceSelection: () => selection }));
vi.mock('../../../hooks/useConversation', () => ({
  useConversation: () => ({ markConversationActivity: fixture.persist, currentConversation: fixture.routed, conversations: [] }),
}));
vi.mock('../../../hooks/useSettings', () => ({ useSettings: () => ({ settings: { realtimeCallDisplayMode: fixture.display } }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ realtimeService: {} }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useModels', () => ({ default: () => ({ selectedModel: 'model' }) }));
vi.mock('./rig/mountRig', () => ({ mountRig: fixture.mount }));
vi.mock('./VoiceActivity', () => ({ VoiceActivity: () => null }));
vi.mock('./LiveVoiceInput', () => ({ LiveVoiceInput: () => <div>Draft in original conversation</div> }));
vi.mock('../Messages/Message', () => ({ default: () => <div>Private caption</div> }));
vi.mock('../../../hooks/useVoiceChat', () => ({
  useVoiceChat: (props: { conversationId?: string; onRealtimeMessagePersisted: () => void }) => {
    const [source, setSource] = useState<string>();
    const [endNotice, setEndNotice] = useState<string>();
    const [presence] = useState(() => new VoicePresence());
    fixture.callback = props.onRealtimeMessagePersisted as typeof fixture.callback;
    fixture.stop.mockImplementation((reason?: string) => {
      setEndNotice(reason);
      setSource(undefined);
    });
    return {
      connectionStatus: source ? 'Ready' : 'Disconnected',
      startSession() { fixture.start(props.conversationId); setSource(props.conversationId); },
      endSession() { fixture.end(); setSource(undefined); },
      setPlatform: vi.fn(),
      live: {
        endNotice, error: endNotice === 'failure' ? 'Sensitive provider details' : undefined,
        sessionId: source && 'call-a', conversationId: source,
        presence, previews, preparePlayback: vi.fn(), entries: source ? [{ id: 'entry', text: 'secret' }] : [],
        recording: !!source, recordingStatus: source ? 'on' : 'off',
        setMicrophoneMuted: fixture.mute, sendText: fixture.speak,
      },
    };
  },
}));

function Page() {
  const dock = useVoiceCallDock()!;
  const run = useContext(RunDock);
  const { conversationId } = useParams();
  const composer = useVoiceComposerInput(conversationId);
  return <>
    <div ref={dock.setSlot} />
    <div data-testid="preview" ref={dock.setCaptionSlot} />
    {run && <div ref={run.mount} />}
    <button onClick={dock.requestCall}>{dock.active ? 'Resume' : 'Start'}</button>
    <output data-testid="composer">{composer.active ? 'in-call' : 'ordinary'}</output>
  </>;
}

function Navigation() {
  const location = useLocation();
  return <>
    <Link to="/tasks">Tasks</Link>
    <Link to="/conversations/b">Other chat</Link>
    <Link to="/conversations/a">Original</Link>
    <Link to="/">New chat</Link>
    <output data-testid="path">{location.pathname}</output>
    <Routes>
      <Route path="/tasks" element={<div>Work</div>} />
      <Route path="/conversations/:conversationId" element={<Page />} />
      <Route path="/" element={<Page />} />
    </Routes>
  </>;
}

const app = (account = 'first') => <MemoryRouter initialEntries={['/conversations/a']}>
  <VoiceCallShell key={account}><Navigation /></VoiceCallShell>
</MemoryRouter>;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
function start() {
  const view = render(app());
  click('Start');
  click('Connect');
  return view;
}

beforeEach(() => {
  previews.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  fixture.routed = undefined;
  fixture.display = 'inline';
  fixture.mount.mockResolvedValue(vi.fn());
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it.each([{ fresh: true }, { workUpdates: 'on_request' as const }])(
  'ends a call after a privacy change on a directly opened chat outside the list (%o)',
  (policy) => {
    fixture.routed = { id: 'a' };
    const view = start();
    fixture.routed = { id: 'b', ...policy };
    view.rerender(app());
    expect(fixture.end).not.toHaveBeenCalled();
    fixture.routed = { id: 'a', ...policy };
    view.rerender(app());
    expect(fixture.end).toHaveBeenCalledTimes(1);
  },
);

it('moves plain-text previews between the original conversation and expanded call without leaking to another chat', async () => {
  start();
  const preview = screen.getByTestId('preview');
  const update = (text: string) => act(() => previews.update({ id: 'one', speaker: 'user', text }));
  update('Please');
  expect(within(preview).getByText('Please')).toBeVisible();
  update('Please say <b>hello</b>');
  expect(within(preview).queryByText('Please')).toBeNull();
  expect(within(preview).getByText('Please say <b>hello</b>')).toBeVisible();
  expect(preview.querySelector('b,button,a')).toBeNull();

  click('Expand call');
  const dialog = await screen.findByRole('dialog');
  expect(preview).toBeEmptyDOMElement();
  expect(within(dialog).getByText('Please say <b>hello</b>')).toBeVisible();
  act(() => previews.update({ id: 'two', speaker: 'assistant', text: 'Hi there' }));
  update('');
  expect(screen.queryByText('Please say <b>hello</b>')).toBeNull();
  expect(within(dialog).getByText('Hi there')).toBeVisible();

  click('Minimize voice call');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByText('Other chat'));
  expect(screen.queryByText('Hi there')).toBeNull();
  expect(fixture.persist).not.toHaveBeenCalled();
  expect(fixture.notify).not.toHaveBeenCalled();
  expect(fixture.info).not.toHaveBeenCalled();
});

it('labels both selectors before connecting and omits the inactive timer', () => {
  render(app());
  click('Start');
  expect(screen.getByLabelText('Voice model')).toBeVisible();
  expect(screen.getByLabelText('Voice')).toBeVisible();
  expect(screen.queryByText('00:00')).toBeNull();
  expect(screen.getByRole('button', { name: 'Close voice call' })).toBeVisible();
});

it('keeps the call clock aligned and has one way to hang up in the connected header', () => {
  vi.useFakeTimers();
  try {
    start();
    expect(screen.queryByRole('button', { name: 'Close voice call' })).toBeNull();
    expect(screen.getByRole('button', { name: 'End Call' })).toBeVisible();
    const recordings = () => screen.queryByRole('button', { name: 'Call recordings and export' });
    const companion = screen.getByRole('button', { name: 'AI Companion' });
    expect(recordings()).toBeVisible();
    expect(companion.nextElementSibling).toBe(recordings());
    act(() => vi.advanceTimersByTime(12_800));
    click('Minimize voice call');
    expect(screen.getByText('00:12')).toBeVisible();
    expect(recordings()).toBeNull();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByText('00:13')).toBeVisible();
    click('Return to voice call');
    expect(recordings()).toBeVisible();
    expect(screen.getByText('00:13')).toBeVisible();
    expect(fixture.start).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it('keeps the source session and canvas through routes and sends other drafts only to their own chat', async () => {
  start();
  click('AI Companion');
  await waitFor(() => expect(fixture.mount).toHaveBeenCalledOnce());
  const original = document.querySelector('canvas');
  const signal = fixture.mount.mock.calls[0][2];
  const floating = () => screen.getByRole('region', { name: 'Minimized voice call' });
  expect(screen.getByTestId('composer')).toHaveTextContent('in-call');
  for (const page of ['Tasks', 'New chat', 'Other chat']) {
    fireEvent.click(screen.getByText(page));
    expect(floating().querySelector('canvas')).toBe(original);
    expect(within(floating()).getByText('Recording')).toBeVisible();
    expect(within(floating()).getByText('Draft in original conversation')).not.toBeVisible();
    expect(screen.queryByText('Private caption')).toBeNull();
    if (page === 'Tasks') {
      click('Dock below navigation');
      expect(floating()).toHaveAttribute('data-docked', 'true');
      expect(floating().querySelector('canvas')).toBe(original);
      click('Float call');
      expect(floating()).toHaveAttribute('data-docked', 'false');
      expect(within(floating()).getByRole('button', { name: 'AI Companion' })).toHaveAttribute('aria-pressed', 'true');
    } else expect(screen.getByTestId('composer')).toHaveTextContent('ordinary');
    expect(voiceCallCoordinator.getInput()?.conversationId).toBe('a');
  }
  click('Mute microphone');
  expect(fixture.mute).toHaveBeenCalledWith(true);
  fixture.callback('assistant', 42);
  expect(fixture.persist).toHaveBeenCalledWith('a', 'assistant_message', undefined, 42);
  click('Resume');
  expect(screen.getByTestId('path')).toHaveTextContent('/conversations/a');
  expect(screen.getByTestId('composer')).toHaveTextContent('in-call');
  expect(document.querySelector('.voice-call-inline-panel canvas')).toBe(original);
  click('Minimize voice call');
  expect(floating().querySelector('canvas')).toBe(original);
  click('Return to voice call');
  expect(fixture.mount).toHaveBeenCalledOnce();
  expect(fixture.start).toHaveBeenCalledExactlyOnceWith('a');
  expect(fixture.end).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  fireEvent.click(screen.getByText('Tasks'));
  click('End Call');
  expect(fixture.notify).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(true);
  expect(voiceCallCoordinator.getInput()).toBeUndefined();
  expect(screen.queryByLabelText('Minimized voice call')).toBeNull();
  fireEvent.click(screen.getByText('Original'));
  expect(screen.getByText('Start')).toBeVisible();
  expect(fixture.start).toHaveBeenCalledOnce();
});

it('restores the original modal and never opts in to the companion on navigation', async () => {
  fixture.display = 'modal';
  start();
  click('Minimize voice call');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByText('Tasks'));
  click('Return to voice call');
  expect(await screen.findByRole('dialog')).toBeVisible();
  expect(screen.getByRole('button', { name: 'AI Companion' })).toHaveAttribute('aria-pressed', 'false');
  expect(fixture.mount).not.toHaveBeenCalled();
  expect(fixture.start).toHaveBeenCalledOnce();
});

it('tears down a finished call before another chat can see its replay controls', () => {
  start();
  click('End Call');
  expect(screen.getByText('Connect')).toBeVisible();
  fireEvent.click(screen.getByText('Other chat'));
  expect(screen.queryByText('Connect')).toBeNull();
  expect(screen.queryByText('Draft in original conversation')).toBeNull();
  expect(fixture.start).toHaveBeenCalledOnce();
});

it('restores the chat and another pending approval at hangup and yields both on reconnect', () => {
  const task: PendingConversationRun = { runId: 'running', conversationId: 'a', recoveryState: 'attached',
    createdAt: new Date().toISOString() };
  const approval = { ...task, conversationId: 'b', runId: 'approval',
    pendingApproval: { approvalRequestId: 'review' } as PendingConversationRun['pendingApproval'] };
  const pendingRuns = new Map([['a', task], ['b', approval]]);
  const settings = { companionByUser: { first: { enabled: true, still: true, text: 'activity', background: 'all' } } };
  const runChatService = { observeProgress: () => () => {} };
  render(<MemoryRouter initialEntries={['/conversations/a']}>
    <AuthContext.Provider value={{ currentUser: { id: 'first' } } as ContextType<typeof AuthContext>}>
      <ServicesContext.Provider value={{ runChatService } as unknown as ContextType<typeof ServicesContext>}>
        <SettingsContext.Provider value={{ settings } as unknown as ContextType<typeof SettingsContext>}>
          <RunActivityContext.Provider value={{ pendingRuns } as ContextType<typeof RunActivityContext>}>
            <VoiceCallShell><RunCompanionShell><Navigation /></RunCompanionShell></VoiceCallShell>
          </RunActivityContext.Provider>
        </SettingsContext.Provider>
      </ServicesContext.Provider>
    </AuthContext.Provider>
  </MemoryRouter>);
  click('Start');
  click('Connect');
  expect(screen.queryByLabelText('Chat companion')).toBeNull();
  expect(screen.queryByText('Review request')).toBeNull();
  click('End Call');
  expect(screen.getByText('Connect')).toBeVisible();
  expect(screen.getByLabelText('Chat companion')).toBeVisible();
  expect(screen.getByText('Review request')).toHaveAttribute('href', '/conversations/b');
  click('Connect');
  expect(screen.queryByLabelText('Chat companion')).toBeNull();
  expect(screen.queryByText('Review request')).toBeNull();
});

it('only the original conversation deletion ends a minimized call, even without a text composer', () => {
  model.capabilities.textContext = false;
  try {
    start();
    fireEvent.click(screen.getByText('Other chat'));
    expect(voiceCallCoordinator.getInput()).toBeUndefined();
    act(() => voiceCallCoordinator.conversationDeleted('b'));
    expect(fixture.end).not.toHaveBeenCalled();
    act(() => voiceCallCoordinator.conversationDeleted('a'));
    expect(fixture.end).toHaveBeenCalled();
    expect(screen.queryByLabelText('Minimized voice call')).toBeNull();
    expect(fixture.start).toHaveBeenCalledOnce();
  } finally {
    model.capabilities.textContext = true;
  }
});

it('releases the call on account change without carrying capture to a new account', () => {
  const view = start();
  fireEvent.click(screen.getByText('Other chat'));
  view.rerender(app('second'));
  expect(screen.queryByLabelText('Minimized voice call')).toBeNull();
  expect(voiceCallCoordinator.getInput()).toBeUndefined();
  expect(fixture.end).toHaveBeenCalled();
  expect(fixture.start).toHaveBeenCalledOnce();
});

it('dismisses a remotely ended minimized session without reconnecting or changing routes', () => {
  start();
  fireEvent.click(screen.getByText('Tasks'));
  act(() => { fixture.stop(); });
  expect(fixture.notify).not.toHaveBeenCalled();
  expect(fixture.info).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Minimized voice call')).toBeNull();
  expect(voiceCallCoordinator.getInput()).toBeUndefined();
  expect(screen.getByTestId('path')).toHaveTextContent('/tasks');
  expect(fixture.start).toHaveBeenCalledOnce();
});

it.each([
  ['failure', 'Voice call ended unexpectedly', fixture.notify],
  ['duration_limit', 'Voice call reached its time limit', fixture.info],
] as const)('reports a minimized %s once with a safe way back to the original chat', (reason, message, notify) => {
  start();
  fireEvent.click(screen.getByText('Other chat'));
  act(() => { fixture.stop(reason); });
  expect(screen.queryByLabelText('Minimized voice call')).toBeNull();
  expect(screen.getByTestId('path')).toHaveTextContent('/conversations/b');
  expect(notify).toHaveBeenCalledOnce();
  const toast = render(notify.mock.calls[0][0]);
  expect(toast.container).toHaveTextContent(message);
  expect(toast.container).not.toHaveTextContent(/Sensitive|Private|secret/);
  click('Open chat');
  expect(screen.getByTestId('path')).toHaveTextContent('/conversations/a');
  expect(fixture.start).toHaveBeenCalledOnce();
  expect(fixture.dismiss).toHaveBeenCalledWith(notify.mock.calls[0][1].toastId);
});

it('keeps failure details in the full call panel and leaves the toast for minimized calls', () => {
  start();
  act(() => { fixture.stop('failure'); });
  expect(screen.getByText('Sensitive provider details')).toBeVisible();
  expect(fixture.notify).not.toHaveBeenCalled();
});

it.each(['duration_limit', 'failure'])('releases replay when the inline call ends with %s', reason => {
  const playback = {};
  const stop = vi.fn();
  start();
  expect(voiceCallCoordinator.playRecording(playback, stop)).toBe(false);
  act(() => { fixture.stop(reason); });
  expect(screen.getByText('Connect')).toBeVisible();
  expect(voiceCallCoordinator.playRecording(playback, stop)).toBe(true);
  click('Connect');
  expect(stop).toHaveBeenCalledOnce();
  expect(voiceCallCoordinator.playRecording(playback, stop)).toBe(false);
});
