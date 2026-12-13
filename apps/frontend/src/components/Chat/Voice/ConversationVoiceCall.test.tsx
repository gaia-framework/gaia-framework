import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ContextType } from 'react';
import { AuthContext } from '../../../contexts/AuthContext';
import { SettingsContext } from '../../../contexts/SettingsContext';
import { VoicePresence } from '../../../utils/voice/VoicePresence';
import { ConversationVoiceCall } from './ConversationVoiceCall';

const rig = vi.hoisted(() => ({ play: vi.fn(), load: vi.fn() }));
vi.mock('./rig/mountRig', () => ({ mountRig: rig.load }));
vi.mock('./VoiceActivity', () => ({ VoiceActivity: () => null }));
vi.mock('./VoiceRecordingsButton', () => ({ VoiceRecordingsButton: () => null }));
vi.mock('../Messages/Message', () => ({ default: () => null }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ realtimeService: {} }) }));
vi.mock('../../../hooks/voice/useVoiceSelection', () => ({ useVoiceSelection: () => selection }));
vi.mock('../../../hooks/useConversationVoiceCall', () => ({ useConversationVoiceCall: () => call }));

const selection = {
  refresh: vi.fn(), model: { runtime: 'live', provider: 'openai', capabilities: { fullCallRecording: true } },
  models: [], voice: { id: 'marin' },
};
const call = {
  connectionStatus: 'Ready', connect: vi.fn(), disconnect: vi.fn(), setPlatform: vi.fn(),
  live: {
    sessionId: 'a', decideCompanion: vi.fn(), presence: new VoicePresence(), entries: [], microphoneMuted: false, outputMuted: false,
    setMicrophoneMuted: vi.fn(), setOutputMuted: vi.fn(), recording: false, recordingStatus: 'off', setRecording: vi.fn(),
  },
};
const panel = (display: 'inline' | 'modal') =>
  <ConversationVoiceCall display={display} backendUrl="ws://localhost" onClose={vi.fn()} />;
const button = (name: string) => screen.getByRole('button', { name });

afterEach(() => {
  cleanup();
  call.live.sessionId = 'a';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(['inline', 'modal', 'floating'] as const)('turns off the companion during a %s call without disturbing audio', async display => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const dock = display === 'floating' ? {
    pinned: true, minimized: true, slot: null, pin: vi.fn(), minimize: vi.fn(), restore: vi.fn(),
    notifyFailure: vi.fn(), setIdleHeader: vi.fn(),
  } : undefined;
  const session = (enabled: boolean) =>
    <AuthContext.Provider value={{ currentUser: { id: 'owner' } } as ContextType<typeof AuthContext>}>
      <SettingsContext.Provider value={{ setSettings: vi.fn(), settings: {
        theme: 'dark', currentVoice: '', currentVoicePlatform: '', realtimeCallDisplayMode: 'inline',
        companionByUser: {
          owner: { enabled, auto: true, personalize: true, style: 'balanced', still: false, text: 'off', background: 'off' },
        },
      } }}>
        <ConversationVoiceCall display={display === 'floating' ? 'inline' : display} dock={dock}
          backendUrl="ws://localhost" onClose={vi.fn()} />
      </SettingsContext.Provider>
    </AuthContext.Provider>;
  const { presence, decideCompanion } = call.live;
  const pending = Promise.withResolvers<unknown>();
  decideCompanion.mockReturnValueOnce(pending.promise);
  rig.load.mockImplementation((...args) => args[5](rig.play));
  const { rerender } = render(session(false));
  expect(screen.queryByRole('button', { name: 'AI Companion' })).toBeNull();
  expect(document.querySelector('.voice-companion-stage')).toBeNull();
  expect(rig.load).not.toHaveBeenCalled();
  rerender(session(true));
  expect(button('AI Companion')).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(button('AI Companion'));
  await waitFor(() => expect(rig.load).toHaveBeenCalledOnce());
  const mic = button('Mute microphone');
  presence.caption('user', 'Question', true, false, 'q1');
  presence.caption('assistant', 'Reply', true, false, 'a1');
  await waitFor(() => expect(decideCompanion).toHaveBeenCalledOnce());

  rerender(session(false));
  expect(screen.queryByRole('button', { name: 'AI Companion' })).toBeNull();
  expect(document.querySelector('.voice-companion-stage')).toBeNull();
  expect(rig.load.mock.calls[0][2].aborted).toBe(true);
  expect(decideCompanion.mock.calls[0][1].aborted).toBe(true);
  expect(button('Mute microphone')).toBe(mic);
  expect(button('Mute speaker')).toBeEnabled();
  presence.caption('user', 'Ignored', true, false, 'q2');
  presence.caption('assistant', 'Ignored', true, false, 'a2');
  pending.resolve({ mood: 'curious', gesture: 'compare', face: 'Puzzled' });
  await pending.promise;
  expect(rig.play).not.toHaveBeenCalled();
  expect(decideCompanion).toHaveBeenCalledOnce();

  rerender(session(true));
  expect(button('AI Companion')).toHaveAttribute('aria-pressed', 'false');
  call.live.sessionId = 'b';
  rerender(session(true));
  expect(button('AI Companion')).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(rig.load).toHaveBeenCalledTimes(2));
  for (const fn of [call.connect, call.disconnect, call.live.setMicrophoneMuted, call.live.setOutputMuted, call.live.setRecording]) {
    expect(fn).not.toHaveBeenCalled();
  }
});

it.each(['inline', 'modal'] as const)('moves a single active companion from %s and back without reconnecting', async initial => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const decide = call.live.decideCompanion.mockResolvedValue({ mood: 'curious', gesture: 'compare', face: 'Puzzled' });
  rig.load.mockImplementation((...args) => args[5](rig.play));
  const { rerender } = render(panel(initial));
  expect(rig.load).not.toHaveBeenCalled();
  const toggle = button('AI Companion');
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(toggle);
  await waitFor(() => expect(rig.load).toHaveBeenCalledOnce());
  const target = document.querySelector('.voice-companion-stage canvas');
  const signal: AbortSignal = rig.load.mock.calls[0][2];
  const { presence } = call.live;
  act(() => {
    presence.caption('user', 'Which option?', true, false, 'q1');
    presence.caption('assistant', 'The first one.', true, false, 'a1');
  });
  const expand = 'Expand call';
  const dock = 'Move call to conversation header';
  fireEvent.click(button(initial === 'inline' ? expand : dock));
  await waitFor(() => expect(rig.play).toHaveBeenCalledOnce());
  const other = initial === 'inline' ? '.voice-call-modal' : '.voice-call-inline-panel';
  expect(document.querySelector(other + ' canvas')).toBe(target);
  expect(button('AI Companion')).toBe(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(button(initial === 'inline' ? dock : expand));
  expect(document.querySelectorAll('.voice-companion-stage canvas')).toHaveLength(1);
  act(() => {
    presence.caption('user', 'Tell me more.', true, false, 'q2');
    presence.caption('assistant', 'Of course.', true, false, 'a2');
  });
  await waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
  expect(decide.mock.calls[1][0].previous.mood).toBe('curious');
  rerender(panel(initial === 'inline' ? 'modal' : 'inline'));
  expect(document.querySelector(other + ' canvas')).toBe(target);
  expect(signal.aborted).toBe(false);
  expect(rig.load).toHaveBeenCalledOnce();
  for (const fn of [call.connect, call.disconnect, call.live.setMicrophoneMuted, call.live.setOutputMuted, call.live.setRecording]) {
    expect(fn).not.toHaveBeenCalled();
  }
  call.live.sessionId = 'b';
  rerender(panel(initial));
  expect(signal.aborted).toBe(true);
  expect(button('AI Companion')).toHaveAttribute('aria-pressed', 'false');
  expect(document.querySelector('canvas')).toBeNull();
});
