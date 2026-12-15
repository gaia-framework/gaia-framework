import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../../contexts/AuthContext';
import { SettingsContext } from '../../../contexts/SettingsContext';
import type { ContextType } from 'react';
import { VoicePresence } from '../../../utils/voice/VoicePresence';
import { VoiceMediaRow } from './VoiceMediaRow';
import type { mountRig } from './rig/mountRig';

const { play, load } = vi.hoisted(() => {
  const play = vi.fn();
  return { play, load: vi.fn<typeof mountRig>((...args) => {
    args[5]?.(play);
    return play;
  }) };
});
vi.mock('./rig/mountRig', () => ({ mountRig: load }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

function row(presence = new VoicePresence(), decide = vi.fn()) {
  const preferences = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal('matchMedia', () => preferences);
  const setMicrophoneMuted = vi.fn();
  const setOutputMuted = vi.fn();
  const media = (ready = true, sessionId = 'a') =>
    <VoiceMediaRow ready={ready} compact live={{
      microphoneMuted: false, outputMuted: false, setMicrophoneMuted, setOutputMuted, sessionId, decideCompanion: decide, presence,
    }} />;
  const view = render(media());
  return { preferences, media, view, setMicrophoneMuted, setOutputMuted,
    toggle: () => fireEvent.click(screen.getByRole('button', { name: 'AI Companion' })),
    source: () => view.container.querySelector('img')?.getAttribute('src') };
}

it('keeps calls independent, including mute and hang up', async () => {
  const { toggle, source, view, media, setMicrophoneMuted, setOutputMuted } = row();
  expect(source()).toBeUndefined();
  toggle();
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  expect(play).not.toHaveBeenCalled();
  expect(setMicrophoneMuted).not.toHaveBeenCalled();
  expect(setOutputMuted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }));
  expect(setMicrophoneMuted).toHaveBeenCalledWith(true);
  view.rerender(media(true, 'b'));
  expect(source()).toBeUndefined();
  toggle();
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  view.rerender(media(false, 'b'));
  expect(source()).toBeUndefined();
  view.rerender(media(true, 'b'));
  expect(source()).toContain('calm.webp');
  await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
});

it('never fabricates a caption reaction when AI is unavailable', async () => {
  const presence = new VoicePresence();
  const decide = vi.fn().mockRejectedValueOnce(new Error('unavailable'));
  const { toggle } = row(presence, decide);
  toggle();
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  act(() => {
    presence.caption('user', 'I finally got the job!', false, false, 'a');
    presence.caption('assistant', 'Congratulations!', false, false, 'b');
  });
  expect(await screen.findByRole('status')).toHaveTextContent('Voice is still active');
  expect(play).not.toHaveBeenCalled();
  expect(decide).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][0].personalize).toBeUndefined();
  expect(presence.read().tone).toBe('explain');
});

it('uses only AI cues in a directed call, without replaying captions or sending them after opt-out', async () => {
  const decide = vi.fn().mockResolvedValue({ gesture: 'shrug', face: 'Curious', mood: 'curious' });
  const presence = new VoicePresence();
  row(presence, decide);
  const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'AI Companion' }));
  presence.caption('user', 'off', true, false, 'before');
  toggle();
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  expect(play).not.toHaveBeenCalled();
  act(() => {
    presence.caption('user', 'I finally got the job.', true, false, 'spoken');
    presence.caption('assistant', 'Oh!', true, false, 'answer');
  });
  await waitFor(() => expect(play).toHaveBeenCalledWith({gesture:'shrug', face:'Curious', mood:'curious'}));
  expect(decide.mock.calls[0][0].lines).toHaveLength(2);
  toggle();
  presence.caption('user', 'off', true, false, 'after');
  presence.caption('assistant', 'Sure.', true, false, 'last');
  await Promise.resolve();
  expect(decide).toHaveBeenCalledOnce();
});

it('honors reduced motion without starting the graphics engine', () => {
  const { toggle, source, view, media, preferences } = row();
  preferences.matches = true;
  toggle();
  view.rerender(media());
  expect(source()).toContain('calm.webp');
  expect(view.container.querySelector('canvas')).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

it('falls back to the still if the graphics engine cannot start', async () => {
  const { toggle, source, view } = row();
  load.mockImplementationOnce(() => { throw new Error('No WebGL'); });
  toggle();
  await waitFor(() => expect(view.container.querySelector('canvas')).toBeNull());
  expect(source()).toContain('calm.webp');
});

it('requires a drawn frame before accepting captions and cancels decisions on context loss', async () => {
  const real = await vi.importActual<typeof import('./rig/mountRig')>('./rig/mountRig');
  load.mockImplementationOnce(real.mountRig);
  const presence = new VoicePresence();
  const decide = vi.fn().mockReturnValue(new Promise<never>(() => {}));
  let receive!: (event: { data: object }) => void;
  vi.stubGlobal('Worker', class {
    set onmessage(listener: typeof receive) { receive = listener; }
    postMessage() {}
    terminate() {}
  });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const { toggle, source, view } = row(presence, decide);
  toggle();
  const canvas = view.container.querySelector('canvas')!;
  canvas.transferControlToOffscreen = vi.fn();
  await waitFor(() => expect(receive).toBeDefined());
  const talk = (turn: string) => {
    presence.caption('user', turn, false, false, 'u' + turn);
    presence.caption('assistant', 'Reply', false, false, 'a' + turn);
  };
  receive({ data: { ready: true } });
  talk('before');
  expect(decide).not.toHaveBeenCalled();
  const attach = vi.spyOn(presence, 'attach');
  receive({ data: { phase: 'idle' } });
  receive({ data: { phase: 'busy' } });
  expect(attach).toHaveBeenCalledOnce();
  talk('after');
  await waitFor(() => expect(decide).toHaveBeenCalledOnce());
  expect(decide).toHaveBeenCalledWith(expect.objectContaining({
    lines: [expect.objectContaining({ text: 'after' }), expect.objectContaining({ text: 'Reply' })],
  }), expect.any(AbortSignal));
  const signal = decide.mock.calls[0][1];
  act(() => receive({ data: { failed: true } }));
  expect(signal.aborted).toBe(true);
  expect(source()).toContain('calm.webp');
  expect(view.container.querySelector('canvas')).toBeNull();
  receive({ data: { phase: 'idle' } });
  talk('after failure');
  expect(decide).toHaveBeenCalledOnce();
});

it.each(['legacy', 'account'])('applies a %s opt-in only for its owner and does not start a director for a still', async source => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const presence = new VoicePresence();
  const decideCompanion = vi.fn().mockResolvedValue({ gesture: 'leanIn', mood: 'engaged', face: 'Engaged' });
  const call = (id: string, still: boolean, ready = true, sessionId = id) =>
    <AuthContext.Provider value={{ currentUser: { id } } as ContextType<typeof AuthContext>}>
      <SettingsContext.Provider value={{ settings: source === 'account' ? {
        companionByUser: {
          owner: { auto: true, personalize: true, style: 'lively', still, text: 'off', background: 'off' },
        },
      } : {
        voiceCompanionAutoFor: 'owner', voiceCompanionPersonalizeFor: 'owner', voiceCompanionStyle: 'lively', voiceCompanionStill: still,
      } } as ContextType<typeof SettingsContext>}>
        <VoiceMediaRow ready={ready} compact live={{
          microphoneMuted: false, outputMuted: false, setMicrophoneMuted: vi.fn(), setOutputMuted: vi.fn(),
          sessionId, presence, decideCompanion,
        }} />
      </SettingsContext.Provider>
    </AuthContext.Provider>;
  const view = render(call('other', false));
  expect(screen.getByRole('button', { name: 'AI Companion' })).toHaveAttribute('aria-pressed', 'false');
  view.rerender(call('owner', true));
  expect(screen.getByRole('button', { name: 'AI Companion' })).toHaveAttribute('aria-pressed', 'true');
  expect(load).not.toHaveBeenCalled();
  presence.caption('user', 'Ignored', false, false, 'u1');
  presence.caption('assistant', 'Ignored', false, false, 'a1');
  expect(decideCompanion).not.toHaveBeenCalled();
  view.rerender(call('owner', false));
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  act(() => {
    presence.caption('user', '¿Cómo va?', false, false, 'u2');
    presence.caption('assistant', 'Bien', false, false, 'a2');
  });
  await waitFor(() => expect(decideCompanion).toHaveBeenCalledOnce());
  expect(decideCompanion.mock.calls[0][0].style).toBe('lively');
  expect(decideCompanion.mock.calls[0][0].personalize).toBe(true);
  expect(decideCompanion.mock.calls[0][0].lines).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: 'AI Companion' }));
  view.rerender(call('owner', false, false));
  view.rerender(call('owner', false));
  expect(screen.getByRole('button', { name: 'AI Companion' })).toHaveAttribute('aria-pressed', 'false');
  presence.caption('user', 'After reconnect', false, false, 'u3');
  presence.caption('assistant', 'Still private', false, false, 'a3');
  await Promise.resolve();
  expect(decideCompanion).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole('button', { name: 'AI Companion' }));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  view.rerender(call('other', false, true, 'owner'));
  expect(screen.getByRole('button', { name: 'AI Companion' })).toHaveAttribute('aria-pressed', 'false');
  expect(view.container.querySelector('canvas')).toBeNull();
});

it('keeps the most recent opted-in line through startup and sends it once after drawing', async () => {
  const presence = new VoicePresence();
  const decide = vi.fn().mockResolvedValue({ gesture: 'listen', face: 'Pensive', mood: 'tender' });
  const { toggle } = row(presence, decide);
  load.mockImplementationOnce(() => play);
  toggle();
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  presence.caption('user', 'earlier', false, false, 'old');
  presence.caption('user', 'new', true, false, 'fresh');
  presence.caption('user', 'updated', false, false, 'fresh', true);
  presence.caption('assistant', 'response', true, false, 'a');
  expect(decide).not.toHaveBeenCalled();
  act(() => load.mock.calls[0][5]!(play));
  await waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(decide).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][0].lines).toEqual([{ speaker: 'user', text: 'updated' }]);
});

it('retries startup once with a fresh canvas and never requests AI on a failed renderer', async () => {
  const presence = new VoicePresence();
  const decide = vi.fn();
  const { toggle } = row(presence, decide);
  vi.stubGlobal('Worker', class {});
  const fail: typeof mountRig = (canvas, _presence, _signal, failed) => {
    canvas.transferControlToOffscreen = vi.fn();
    failed();
    return play;
  };
  load.mockImplementationOnce(fail).mockImplementationOnce(fail);
  toggle();
  expect(await screen.findByRole('status')).toHaveTextContent('Animation unavailable');
  expect(load).toHaveBeenCalledTimes(2);
  expect(load.mock.calls[0][0]).not.toBe(load.mock.calls[1][0]);
  for (const [, , signal] of load.mock.calls) expect(signal.aborted).toBe(true);
  presence.caption('user', 'private', false, false, 'u');
  presence.caption('assistant', 'answer', false, false, 'a');
  expect(decide).not.toHaveBeenCalled();
});

it('only counts visible time toward a stalled first frame and stops checking once drawn', async () => {
  const { mountRig } = await vi.importActual<typeof import('./rig/mountRig')>('./rig/mountRig');
  let draw!: FrameRequestCallback;
  let observe!: (entries: { isIntersecting: boolean }[]) => void;
  let receive!: (event: { data: object }) => void;
  vi.stubGlobal('Worker', class {
    set onmessage(listener: typeof receive) { receive = listener; }
    postMessage() {}
    terminate() {}
  });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(listener: typeof observe) { observe = listener; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { draw = fn; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const canvas = document.createElement('canvas');
  canvas.transferControlToOffscreen = vi.fn();
  Object.defineProperty(canvas, 'clientWidth', { value: 144 });
  const failed = vi.fn();
  const mount = () => {
    const controller = new AbortController();
    mountRig(canvas, new VoicePresence(), controller.signal, failed, undefined, vi.fn());
    observe([{ isIntersecting: true }]);
    return controller;
  };
  const stalled = mount();
  draw(0);
  observe([{ isIntersecting: false }]);
  observe([{ isIntersecting: true }]);
  draw(15000);
  expect(failed).not.toHaveBeenCalled();
  draw(27001);
  expect(failed).toHaveBeenCalledOnce();
  stalled.abort();
  const working = mount();
  draw(30000);
  receive({ data: { phase: 'idle' } });
  draw(50000);
  expect(failed).toHaveBeenCalledOnce();
  working.abort();

  const slow = mount();
  draw(0);
  receive({ data: { loading: true } });
  draw(500);
  draw(16700);
  expect(failed).toHaveBeenCalledOnce();
  receive({ data: { ready: true } });
  receive({ data: { phase: 'idle' } });
  draw(32000);
  expect(failed).toHaveBeenCalledOnce();
  slow.abort();

  const hung = mount();
  receive({ data: { loading: true } });
  draw(0);
  draw(16200);
  receive({ data: { loading: true } });
  draw(30001);
  expect(failed).toHaveBeenCalledTimes(2);
  hung.abort();
});
