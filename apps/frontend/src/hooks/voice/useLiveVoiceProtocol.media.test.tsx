import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserVoiceMediaSession, RecoverableVoiceMediaError } from '@gaia-framework/browser-sdk';
import type { BrowserVoiceRtcEvents, VoiceModel } from '@gaia-framework/browser-sdk';
import { useLiveVoiceProtocol } from './useLiveVoiceProtocol';

const service = vi.hoisted(() => ({
  listModels: vi.fn().mockResolvedValue([]),
  getVoiceSession: vi.fn().mockResolvedValue({
    session: { conversationId: 'conversation', status: 'disconnected', leaseExpiresAt: 0 },
    entries: [],
    tasks: []
  })
}));
vi.mock('../useServices', () => ({ useServices: () => ({ realtimeService: service, mediaService: {} }) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture(joinError?: Error) {
  vi.useFakeTimers();
  const prepare = vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
  const join = vi.spyOn(BrowserVoiceMediaSession.prototype, 'connect').mockResolvedValue();

  if (joinError)
    join.mockRejectedValueOnce(joinError);

  const inputReady = vi.spyOn(BrowserVoiceMediaSession.prototype, 'ready').mockResolvedValue();
  vi.spyOn(BrowserVoiceMediaSession.prototype, 'close').mockResolvedValue();
  vi.spyOn(BrowserVoiceMediaSession.prototype, 'isRtc', 'get').mockReturnValue(true);
  vi.spyOn(BrowserVoiceMediaSession.prototype, 'mediaGeneration', 'get').mockReturnValue(4);
  const options = {
    onCaption: vi.fn(),
    onStatus: vi.fn(),
    onModel: vi.fn(),
    startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(),
    purgeMicrophone: vi.fn(),
    muteMicrophone: vi.fn()
  };
  const model = {
    id: 'openai:gpt-live-1.1',
    runtime: 'live',
    protocolVersion: 1,
    websocketRoute: '/live',
    providerModel: 'gpt-live-1.1',
    audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }],
    appTransports: { preferred: 'webrtc', websocketFallbackEnabled: false }
  } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const sends = vi.fn();
  const connect = vi.fn(() => view.result.current.open(model, 'conversation', 'marin', sends, () => 0, vi.fn()));
  let sequence = 0;
  const emit = async (type: string, payload: object) => act(async () => view.result.current.accept(JSON.stringify({
    version: 1,
    type,
    sessionId: 'call',
    conversationId: 'conversation',
    epoch: 1,
    generation: 1,
    sequence: ++sequence,
    payload
  })));

  await act(async () => view.result.current.begin(connect));

  const media = prepare.mock.instances.at(-1)!;
  const state = (media as unknown as { events: BrowserVoiceRtcEvents }).events.state;

  await emit('voice.session.media', {
    grant: {
      transport: 'webrtc',
      mediaGeneration: 4,
      url: 'wss://rtc.invalid',
      token: 'synthetic',
      room: 'room',
      identity: 'caller',
      assistantIdentity: 'worker',
      assistantTrack: 'assistant',
      microphoneTrack: 'microphone'
    }
  });

  return {
    view,
    options,
    inputReady,
    connect,
    emits: emit,
    sends,
    state,
    ready: async (browserReady = true, recording = false) => {
      if (browserReady)
        act(() => state('ready'));

      await emit('voice.session.ready', { model, voice: 'marin', transport: 'webrtc', recording: { fullCallActive: recording } });
    }
  };
}

it('retries a transient room join with the same configured transport', async () => {
  const f = await fixture(new RecoverableVoiceMediaError('Synthetic signaling timeout'));
  expect(f.options.onStatus).toHaveBeenLastCalledWith('Reconnecting');
  expect(f.view.result.current.error).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(f.connect).toHaveBeenCalledTimes(2);
  const configurations = f.sends.mock.calls.flatMap(([value]) => {
    const event = JSON.parse(value);
    return event.type === 'voice.session.configure' ? [event] : [];
  });
  expect(configurations.at(-1).payload.clientCapabilities.transports).toEqual(['websocket', 'webrtc']);
  expect(configurations.at(-1).payload.clientCapabilities.subagents).toBe(true);
  expect(configurations.at(-1).payload.recoverSessionId).toBe('call');
  f.view.unmount();
});

it('keeps invalid grants terminal and ignores late media state after failure', async () => {
  const f = await fixture(new Error('Voice media grant mismatch'));
  expect(f.options.onStatus).toHaveBeenLastCalledWith('Disconnected');
  await f.emits('voice.session.media.state', { state: 'connected', mediaGeneration: 4 });
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(f.connect).toHaveBeenCalledTimes(1);
  expect(f.inputReady).not.toHaveBeenCalled();
  f.view.unmount();
});

it('requires both browser and worker readiness and ignores stale media generations', async () => {
  const f = await fixture();
  await f.ready();
  f.inputReady.mockClear();
  await f.emits('voice.session.media.state', { state: 'reconnecting', mediaGeneration: 3 });
  expect(f.inputReady).not.toHaveBeenCalled();
  await f.emits('voice.session.media.state', { state: 'reconnecting', mediaGeneration: 4 });
  expect(f.inputReady).toHaveBeenLastCalledWith('webrtc', false);
  expect(f.options.onStatus).toHaveBeenLastCalledWith('Reconnecting');
  f.inputReady.mockClear();
  act(() => f.state('ready'));
  expect(f.inputReady).not.toHaveBeenCalled();
  await f.emits('voice.session.media.state', { state: 'connected', mediaGeneration: 4 });
  expect(f.inputReady).toHaveBeenLastCalledWith('webrtc');
  expect(f.options.onStatus).toHaveBeenLastCalledWith('Ready');
  expect(f.connect).toHaveBeenCalledTimes(1);
  act(() => f.view.result.current.close());
  f.inputReady.mockClear();
  await f.emits('voice.session.media.state', { state: 'connected', mediaGeneration: 4 });
  expect(f.inputReady).not.toHaveBeenCalled();
  f.view.unmount();
});

it('replaces an established call when worker media stays unavailable', async () => {
  const f = await fixture();
  await f.ready();
  await f.emits('voice.session.media.state', { state: 'reconnecting', mediaGeneration: 4 });
  await act(async () => vi.advanceTimersByTimeAsync(20_000));
  await f.emits('voice.session.media.state', { state: 'reconnecting', mediaGeneration: 4 });
  await act(async () => vi.advanceTimersByTimeAsync(5_500));
  expect(f.connect).toHaveBeenCalledTimes(2);
  f.view.unmount();
});

it('does not let initial server readiness override a browser reconnect already in progress', async () => {
  const f = await fixture();
  act(() => f.state('reconnecting'));
  f.inputReady.mockClear();

  await f.ready(false);

  expect(f.options.onStatus).toHaveBeenLastCalledWith('Reconnecting');
  expect(f.inputReady).not.toHaveBeenCalled();

  act(() => f.state('ready'));

  expect(f.options.onStatus).toHaveBeenLastCalledWith('Ready');
  expect(f.inputReady).toHaveBeenLastCalledWith('webrtc');
  expect(f.connect).toHaveBeenCalledTimes(1);
  f.view.unmount();
});

it.each([
  { operation: 'pause', restart: false },
  { operation: 'resume', restart: false },
  { operation: 'pause', restart: true },
  { operation: 'resume', restart: true }
])('ignores obsolete microphone errors after End Call (%j)', async ({ operation, restart }) => {
  const f = await fixture();
  await f.ready();

  if (operation === 'resume')
    await f.emits('voice.session.media.state', { state: 'reconnecting', mediaGeneration: 4 });

  let rejectOldOperation!: (error: Error) => void;
  f.inputReady.mockImplementationOnce(() => new Promise((_resolve, reject) => {
    rejectOldOperation = reject;
  }));

  await f.emits('voice.session.media.state', {
    state: operation === 'pause' ? 'reconnecting' : 'connected',
    mediaGeneration: 4
  });
  act(() => f.view.result.current.close());
  if (restart)
    await act(async () => f.view.result.current.begin(f.connect));
  await act(async () => rejectOldOperation(new Error('The old microphone already closed')));

  expect(f.view.result.current.error).toBeUndefined();
  f.view.unmount();
});

it('restores recording consent from Ready without waiting for a later recording update', async () => {
  const f = await fixture();
  expect(f.view.result.current.recording).toBe(false);
  await f.ready(true, true);
  expect(f.view.result.current.recording).toBe(true);
  expect(f.view.result.current.recordingStatus).toBe('active');
  act(() => f.view.result.current.close());
  await f.emits('voice.session.ready', { recording: { fullCallActive: true } });
  expect(f.view.result.current.recording).toBe(false);
  f.view.unmount();
});

it('does not erase a recording degradation received before Ready', async () => {
  const f = await fixture();
  await f.emits('voice.recording.updated', { fullCallActive: true, status: 'partial' });
  await f.ready(true, true);
  expect(f.view.result.current.recording).toBe(true);
  expect(f.view.result.current.recordingStatus).toBe('partial');
  f.view.unmount();
});
