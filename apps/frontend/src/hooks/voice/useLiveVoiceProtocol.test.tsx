import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { VoiceModel } from '@gaia-framework/browser-sdk';
import { BrowserVoiceMediaSession } from '@gaia-framework/browser-sdk';
import { VoiceDirector } from '../../utils/voice/VoiceDirector';
import { useLiveVoiceProtocol } from './useLiveVoiceProtocol';
import * as voiceDiagnostics from '../../utils/voice/voiceTiming';

const service = vi.hoisted(() => ({
  decideCompanion: vi.fn().mockResolvedValue({ gesture: 'acknowledge', mood: 'warm', face: 'Engaged', style: 'balanced', delivery: 'light' }),
  takeVoiceImagePreview: vi.fn(), getVoiceSession: vi.fn().mockResolvedValue({
    session: { conversationId: 'conversation' }, entries: [], tasks: [],
  })
}));
const mediaService = vi.hoisted(() => ({ getMedia: vi.fn() }));
const subagents = vi.hoisted(() => ({ teams: undefined as { supportsLiveProtocol: () => Promise<boolean> } | undefined }));
vi.mock('../useServices', () => ({ useServices: () => ({ realtimeService: service, mediaService, subagentsService: subagents }) }));
afterEach(() => vi.useRealTimers());

it.each(['snapshot', 'absent', 'unreadable', 'failed-sink'])('preserves terminal playback failure with %s diagnostics', async diagnostic => {
  vi.useFakeTimers();
  const prepare = vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
  const error = new Error('Voice playback could not keep up');
  const safeSnapshot = {
    receivedSequence: 1, playedSamples: 0, queuedSamples: 48_000, discardedSamples: 0,
    incomingSamples: 2400, contextTime: 0, contextRunning: true, contextSuspended: false
  };

  if (diagnostic === 'unreadable')
    Object.defineProperty(error, 'audioDiagnostics', {
      get() {
        throw Error('Optional snapshot unavailable');
      }
    });
  else if (diagnostic !== 'absent') Object.assign(error, {
    audioDiagnostics: {
      ...safeSnapshot,
      audio: 'cHJpdmF0ZQ==', pcm: new Uint8Array([1, 2]), text: 'private', sessionId: 'private', extra: 42
    }
  });

  const enqueue = vi.spyOn(BrowserVoiceMediaSession.prototype, 'enqueue').mockImplementation(() => { throw error; });
  const timing = vi.spyOn(voiceDiagnostics, 'voiceTiming').mockImplementation(stage => {
    if (diagnostic === 'failed-sink' && stage === 'playback.overload') throw Error('Optional sink failed');
  });
  const options = {
    onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn()
  };
  const model = {
    id: 'openai:gpt-live-1.1',
    runtime: 'live',
    protocolVersion: 1,
    websocketRoute: '/live',
    providerModel: 'gpt-live-1.1',
    audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }]
  } as VoiceModel;
  const closeTransport = vi.fn();
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const connect = vi.fn(() => view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, closeTransport));
  const envelope = { version: 1, sessionId: 'call', conversationId: 'conversation', epoch: 1, generation: 1 };

  try {
    await act(async () => {
      view.result.current.preparePlayback(model);
      view.result.current.begin(connect);
      view.result.current.accept(JSON.stringify({ ...envelope, sequence: 1, type: 'voice.session.ready', payload: { voice: 'marin', model } }));
    });

    timing.mockClear();
    act(() => view.result.current.accept(JSON.stringify({
      ...envelope, sequence: 2, type: 'voice.audio.delta',
      payload: { audio: 'cHJpdmF0ZQ==', audioSequence: 2 }
    })));

    expect(view.result.current.error).toBe(error.message);
    expect(view.result.current.endNotice).toBe('failure');
    expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
    expect(options.stopMicrophone).toHaveBeenCalled();
    expect(closeTransport).toHaveBeenCalledOnce();
    const calls = timing.mock.calls.filter(([stage]) => stage === 'playback.overload');

    if (diagnostic === 'snapshot' || diagnostic === 'failed-sink') {
      expect(calls).toEqual([['playback.overload', safeSnapshot]]);
      expect(JSON.stringify(calls)).not.toContain('private');
      expect(JSON.stringify(calls)).not.toContain('cHJpdmF0ZQ==');
      const observation = timing.mock.calls.findIndex(([stage]) => stage === 'playback.overload');

      expect(timing.mock.invocationCallOrder[observation]).toBeLessThan(closeTransport.mock.invocationCallOrder[0]);
    } else expect(calls).toHaveLength(0);

    await act(async () => vi.advanceTimersByTimeAsync(60_000));

    expect(connect).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    prepare.mockRestore();
    enqueue.mockRestore();
    timing.mockRestore();
  }
});

it.each([true, false])('advertises child review and negotiates agent teams when supported (%s)', async supported => {
  subagents.teams = { supportsLiveProtocol: async () => supported };
  const prepare = vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
  const options = { onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn() };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 }, voices: [{ id: 'marin' }] } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const sends = vi.fn();

  try {
    await act(async () => view.result.current.begin(() => view.result.current.open(model, 'conversation', 'marin', sends, () => 0, vi.fn())));
    const configure = sends.mock.calls.map(([value]) => JSON.parse(value)).find(event => event.type === 'voice.session.configure');
    expect(configure.payload.clientCapabilities).toEqual({ transports: ['websocket'], subagents: true, ...(supported && { agentTeams: true }) });
  } finally {
    subagents.teams = undefined;
    view.unmount();
    prepare.mockRestore();
  }
});

it.each(['client', 'responses', undefined] as const)('restricts camera consent to the current GPT-Live connection with %s delegation', async mode => {
  const model: VoiceModel = {
    id: 'openai:gpt-live-1.2', providerModel: 'gpt-live-1.2', displayName: 'GPT-Live 1.2', provider: 'openai',
    runtime: 'live', protocolVersion: 1, websocketRoute: '/live', defaultVoice: 'marin',
    audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    availability: { configured: true, access: 'unverified' },
    voices: [{ id: 'marin', displayName: 'Marin' }],
    capabilities: {
      continuousAudio: true, continuousVideo: true, videoStreamFps: 60, textContext: true, delegatedWork: true,
      delegationModes: ['client', 'responses'], assistantRecording: false, fullCallRecording: false,
    },
  };
  const options = {
    onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn(),
  };
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const send = vi.fn();
  const ready = (epoch: number, continuousVideo: boolean, catalogVideo = true, rate = 30) => act(async () => {
    const selection = { ...model, capabilities: { ...model.capabilities, continuousVideo: catalogVideo } };
    view.result.current.open(selection, 'conversation', 'marin', send, () => 0, vi.fn(), undefined, undefined, mode);
    view.result.current.accept(JSON.stringify({
      version: 1, type: 'voice.session.ready', sessionId: 'call', conversationId: 'conversation',
      epoch, generation: epoch, sequence: 1,
      payload: { voice: 'marin', model: { ...model, capabilities: { ...model.capabilities, continuousVideo, videoStreamFps: rate } } },
    }));
  });
  const jpeg = '/9j/2Q==';

  try {
    await ready(1, true);
    const first = view.result.current.videoSharing;
    expect(first?.providerDelegation).toBe(mode !== 'client');
    const picture = { h264: 'AAAAAWcA', timestampMs: 33, sequence: 0 };
    expect(first?.streamOptions?.fps).toBe(30);
    expect(first?.streamOptions?.sendFrame(picture)).toBe(true);
    expect(JSON.parse(send.mock.calls.at(-1)![0])).toMatchObject({ type: 'voice.input.video', epoch: 1, payload: picture });
    expect(first?.send(jpeg)).toBe(false);

    await ready(2, true);
    expect(view.result.current.videoSharing?.generation).not.toBe(first?.generation);
    expect(first?.send(jpeg)).toBe(false);
    expect(first?.streamOptions?.sendFrame(picture)).toBe(false);
    expect(view.result.current.videoSharing?.send(jpeg)).toBe(false);
    expect(view.result.current.videoSharing?.streamOptions?.sendFrame(picture)).toBe(true);

    await ready(3, false);
    expect(view.result.current.videoSharing).toBeUndefined();
    await ready(4, true, false);
    expect(view.result.current.videoSharing).toBeUndefined();
    await ready(5, true, true, 0);
    expect(view.result.current.videoSharing).toBeUndefined();
  } finally {
    view.unmount();
  }
});

it('waits for ownership release and treats a concurrent recovery conflict as transient', async () => {
  vi.useFakeTimers();
  const prepare = vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
  const options = {
    onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn()
  };
  const model = {
    id: 'openai:gpt-live-1.1',
    runtime: 'live',
    protocolVersion: 1,
    websocketRoute: '/live',
    providerModel: 'gpt-live-1.1',
    audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }]
  } as VoiceModel;
  let leaseExpiresAt = Date.now() + 30_000;
  const receipts: Array<{ resourceId: string; revision: number; confirmation: string }> = [];
  service.getVoiceSession.mockImplementation(async () => ({ session: { conversationId: 'conversation', status: 'active', leaseExpiresAt }, entries: [], tasks: [], receipts }));
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const connect = vi.fn(() => view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn()));
  const ready = (epoch: number) => JSON.stringify({
    version: 1, type: 'voice.session.ready', sessionId: 'call',
    conversationId: 'conversation', epoch, generation: epoch, sequence: 1, payload: { model, voice: 'marin' }
  });

  await act(async () => {
    view.result.current.begin(connect);
    view.result.current.accept(ready(1));
  });

  const cart = (revision: number) => ({ resourceId: 'cart', revision, confirmation: revision + ' tacos' });
  const commit = (epoch: number, revision: number) => JSON.stringify({
    version: 1, type: 'voice.tool.committed', sessionId: 'call', conversationId: 'conversation',
    epoch, generation: epoch, sequence: 2, payload: cart(revision),
  });
  act(() => view.result.current.accept(commit(1, 1)));
  act(() => view.result.current.transportClosed());
  receipts.push(cart(2));

  await act(async () => vi.advanceTimersByTimeAsync(1000));

  expect(connect).toHaveBeenCalledTimes(1);
  expect(view.result.current.error).toBeUndefined();
  leaseExpiresAt = 0;

  await act(async () => vi.advanceTimersByTimeAsync(500));

  expect(connect).toHaveBeenCalledTimes(2);
  act(() => view.result.current.accept(JSON.stringify({
    version: 1,
    type: 'voice.error',
    commandId: 'configure',
    payload: { code: 'voice_session_owned', fatal: true, message: 'The previous voice connection is still closing or has ended.' }
  })));

  expect(view.result.current.error).toBeUndefined();
  expect(options.onStatus).toHaveBeenLastCalledWith('Reconnecting');

  await act(async () => vi.advanceTimersByTimeAsync(1500));
  await act(async () => view.result.current.accept(ready(2)));

  expect(view.result.current.receipts.get('cart')?.revision).toBe(2);
  act(() => view.result.current.accept(commit(2, 3)));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(view.result.current.receipts.get('cart')?.revision).toBe(3);
  expect(options.onCaption).not.toHaveBeenCalled();
  expect(connect).toHaveBeenCalledTimes(3);
  expect(options.onStatus).toHaveBeenLastCalledWith('Ready');
  expect(view.result.current.error).toBeUndefined();
  view.unmount();
  prepare.mockRestore();
  service.getVoiceSession.mockResolvedValue({ session: { conversationId: 'conversation' }, entries: [], tasks: [] });
});

it('keeps terminal startup failures disconnected through late close events until explicit Connect', async () => {
  vi.useFakeTimers();
  const prepare = vi.spyOn(BrowserVoiceMediaSession.prototype, 'prepare').mockResolvedValue();
  const options = {
    onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn()
  };
  const model = {
    id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 }, voices: [{ id: 'marin' }]
  } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const connect = vi.fn(() => view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn()));
  let sequence = 0;
  const event = (type: string, payload: object) => JSON.stringify({ version: 1, sessionId: 'call', conversationId: 'conversation',
    epoch: 1, generation: 1, sequence: ++sequence, type, payload });
  try {
    await act(async () => view.result.current.begin(connect));
    act(() => {
      view.result.current.accept(event('voice.error', { code: 'live_provider_quota_exhausted', fatal: true,
        recoveryAvailable: false, message: 'OpenAI API credits are exhausted.' }));
      view.result.current.accept(event('voice.session.state', { state: 'closing' }));
    });
    expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
    act(() => {
      view.result.current.accept(event('voice.session.closed', { state: 'disconnected', tasksPreserved: true }));
      view.result.current.transportClosed();
    });
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
    expect(view.result.current.error).toBe('OpenAI API credits are exhausted.');
    expect(view.result.current.endNotice).toBe('failure');
    expect(options.startMicrophone).not.toHaveBeenCalled();
    await act(async () => {
      view.result.current.begin(connect);
      view.result.current.accept(event('voice.session.ready', { voice: 'marin', model }));
    });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(options.onStatus).toHaveBeenLastCalledWith('Ready');
    expect(view.result.current.endNotice).toBeUndefined();
    expect(view.result.current.error).toBeUndefined();
  } finally { view.unmount(); prepare.mockRestore(); }
});

it('uses pushed captions and tasks between snapshots and reconciles on return and End Call', async () => {
  vi.useFakeTimers(); service.getVoiceSession.mockClear();
  const options = { onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn() };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }] } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  let sequence = 0;
  const event = (type: string, payload: object) => JSON.stringify({ version: 1, sessionId: 'call', conversationId: 'conversation',
    epoch: 1, generation: 1, sequence: ++sequence, type, payload });
  await act(async () => {
    view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn());
    view.result.current.accept(event('voice.session.ready', { voice: 'marin', model }));
  });
  expect(service.getVoiceSession).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(29_999));
  expect(service.getVoiceSession).toHaveBeenCalledTimes(1);
  act(() => {
    view.result.current.accept(event('conversation.entry.updated', { entry: { id: 'entry', revision: 1, index: 1, speaker: 'assistant', text: 'Here it is.' } }));
    view.result.current.accept(event('voice.task.associated', { runId: 'task' }));
  });
  expect(options.onCaption).toHaveBeenCalledOnce();
  expect(view.result.current.taskIds).toEqual(['task']);
  expect(service.decideCompanion).not.toHaveBeenCalled();
  const show = vi.fn();
  const detach = view.result.current.presence.attach(new VoiceDirector(view.result.current.decideCompanion, show));
  const turn = { id: 'spoken', index: 2, speaker: 'user', sessionId: 'call', text: 'I finally did it' };
  const publish = (revision: number, partial: boolean) => act(() => {
    view.result.current.accept(event('conversation.entry.updated', { entry: { ...turn, revision, partial } }));
  });
  publish(1, true);
  expect(service.decideCompanion).not.toHaveBeenCalled();
  publish(2, false);
  publish(3, false);
  // A settled caller caption gets a 350 ms lead-in before the director reacts.
  await act(async () => vi.advanceTimersByTimeAsync(349));
  expect(service.decideCompanion).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(service.decideCompanion).toHaveBeenCalledWith('call', expect.objectContaining({
    lines: [{ speaker: 'user', text: turn.text }],
  }), expect.any(AbortSignal));
  expect(show).toHaveBeenCalledOnce();
  const fragment = (revision: number, text: string, index = 3) => act(() => {
    view.result.current.accept(event('conversation.entry.updated', { entry: {
      ...turn, id: 'stream-' + index, index, revision, text, partial: true,
    } }));
  });
  fragment(1, 'I finally');
  await act(async () => vi.advanceTimersByTimeAsync(730));
  expect(service.decideCompanion).toHaveBeenCalledOnce();
  fragment(2, 'I finally got the job');
  await act(async () => vi.advanceTimersByTimeAsync(380));
  expect(service.decideCompanion).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(320));
  expect(service.decideCompanion).toHaveBeenCalledOnce();
  fragment(1, 'Thanks', 4);
  act(() => view.result.current.accept(event('conversation.entry.added', {
    entry: { id: 'answer', index: 5, speaker: 'assistant', revision: 1, partial: true, text: 'Sure!' }
  })));
  // A reply racing the caller's last partial waits up to 250 ms for its final revision.
  await act(async () => vi.advanceTimersByTimeAsync(249));
  expect(service.decideCompanion).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(service.decideCompanion).toHaveBeenCalledTimes(2);
  expect(service.decideCompanion.mock.calls[1][1].lines.slice(-3)).toEqual([
    { speaker: 'user', text: 'I finally got the job' },
    { speaker: 'user', text: 'Thanks' },
    { speaker: 'assistant', text: 'Sure!' },
  ]);
  act(() => {
    for (const revision of [2, 1, 2]) view.result.current.accept(event('voice.tool.committed', {
      resourceId: 'cart', revision, confirmation: revision === 2 ? 'One taco.' : 'Two tacos.'
    }));
  });
  expect(view.result.current.receipts.get('cart')).toEqual({ revision: 2, confirmation: 'One taco.' });
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(service.getVoiceSession).toHaveBeenCalledTimes(2);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(service.getVoiceSession).toHaveBeenCalledTimes(3);
  fragment(1, 'I just won!', 6);
  act(() => view.result.current.setMicrophoneMuted(true));
  fragment(2, 'I just won again!', 6);
  await act(async () => vi.advanceTimersByTimeAsync(750));
  expect(service.decideCompanion).toHaveBeenCalledTimes(2);
  act(() => view.result.current.accept(event('voice.task.event', {
    runId: 'task', event: { type: 'message.tool_invocation.updated', payload: {
      toolInvocation: { functionName: 'web_search', status: 'executing', displayArguments: 'sensitive' },
    } },
  })));
  await act(async () => vi.advanceTimersByTimeAsync(1200));
  expect(service.decideCompanion).toHaveBeenCalledTimes(3);
  expect(service.decideCompanion.mock.calls[2][1]).toMatchObject({ activity: 'researching', lines: [] });
  expect(JSON.stringify(service.decideCompanion.mock.calls[2][1])).not.toMatch(/sensitive|web_search/);
  detach();
  expect(view.result.current.entries.at(-1)?.text).toBe('I just won again!');
  await act(async () => view.result.current.close());
  expect(service.getVoiceSession).toHaveBeenCalledTimes(4);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(service.getVoiceSession).toHaveBeenCalledTimes(4);
  // A pre-close snapshot may still say active. Reconcile again after the
  // durable close notification without restarting polling or microphone input.
  await act(async () => view.result.current.accept(event('voice.session.closed', { state: 'closed' })));
  expect(service.getVoiceSession).toHaveBeenCalledTimes(5);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(service.getVoiceSession).toHaveBeenCalledTimes(5);
  view.unmount();
});

it('recovers a missing conversation sequence without replacing newer live caption text', async () => {
  const options = { onCaption: vi.fn(), onCaptionPersisted: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(),
    startMicrophone: vi.fn().mockResolvedValue(true), stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn() };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }] } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const envelope = { version: 1, sessionId: 'call', conversationId: 'conversation', epoch: 1, generation: 1 };
  const entry = { id: 'entry', messageId: 'message', sessionId: 'call', epoch: 1, speaker: 'assistant',
    index: 1, revision: 2, text: 'The result is 391.', startMs: 0, endMs: 900, partial: true };

  await act(async () => {
    view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn());
    view.result.current.accept(JSON.stringify({ ...envelope, sequence: 1, type: 'voice.session.ready', payload: { voice: 'marin', model } }));
    view.result.current.accept(JSON.stringify({ ...envelope, sequence: 2, type: 'conversation.entry.updated', payload: { entry } }));
  });
  service.getVoiceSession.mockResolvedValueOnce({ session: { conversationId: 'conversation' }, tasks: [],
    entries: [{ ...entry, messageSequence: 10, revision: 1, text: 'The result' }] });
  await act(async () => window.dispatchEvent(new Event('focus')));
  act(() => view.result.current.accept(JSON.stringify({ ...envelope, sequence: 3, type: 'message.persisted',
    payload: { provenance: 'spoken', messageId: 'message', sequence: 10 } })));

  expect(options.onCaptionPersisted).toHaveBeenCalledExactlyOnceWith(entry, 10);
  expect(options.onCaption).toHaveBeenCalledExactlyOnceWith(entry);
  view.unmount();
});

it('renders a persisted upload from local bytes and falls back to authorized media for references', async () => {
  const options = { onCaption: vi.fn(), onTypedMessage: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn() };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 }, voices: [{ id: 'marin' }] } as VoiceModel;
  const preview = { mediaId: 'local', type: 'image/png', data: 'data:image/png;base64,c3ludGhldGlj' };
  service.takeVoiceImagePreview.mockImplementation((_session, id) => id === 'local' ? preview : undefined);
  mediaService.getMedia.mockResolvedValue({ mimeType: 'image/png', signedUrl: '/authorized-image' });
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const envelope = { version: 1, sessionId: 'call', conversationId: 'conversation', epoch: 1, generation: 1 };
  await act(async () => {
    view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn());
    view.result.current.accept(JSON.stringify({ ...envelope, sequence: 1, type: 'voice.session.ready', payload: { model, voice: 'marin' } }));
    view.result.current.accept(JSON.stringify({ ...envelope, sequence: 2, type: 'message.persisted', payload: {
      provenance: 'typed', messageId: 'message', content: [{ type: 'image', mediaId: 'local' }, { type: 'image', mediaId: 'reference' }],
    } }));
  });
  expect(mediaService.getMedia).toHaveBeenCalledExactlyOnceWith('reference', expect.any(AbortSignal));
  expect(options.onTypedMessage).toHaveBeenLastCalledWith('message', '', [preview,
    expect.objectContaining({ mediaId: 'reference', data: '/authorized-image' })]);
  view.unmount();
});

it('preserves late caption text after End Call without restarting the microphone', async () => {
  const onCaption = vi.fn();
  const options = { onCaption, onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn() };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }] } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const envelope = { version: 1, sessionId: 'call', conversationId: 'conversation', epoch: 1, generation: 1 };
  await act(async () => {
    view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn());
    view.result.current.accept(JSON.stringify({ ...envelope, type: 'voice.session.ready', sequence: 1, payload: { voice: 'marin', model } }));
  });
  const caption = (sequence: number, text: string) => JSON.stringify({ ...envelope, sequence,
    type: 'conversation.entry.updated', payload: { entry: { id: 'entry', messageId: 'message', sessionId: 'call',
      epoch: 1, speaker: 'assistant', index: 0, revision: sequence, text, startMs: 1, endMs: 100, partial: true } } });
  act(() => view.result.current.accept(caption(2, 'Okay')));
  act(() => view.result.current.accept(JSON.stringify({ ...envelope, sequence: 3,
    type: 'voice.session.state', payload: { state: 'closing', reason: 'provider_failure' } })));
  expect(options.stopMicrophone).toHaveBeenCalled();
  expect(options.onStatus).toHaveBeenLastCalledWith('Closing');
  act(() => view.result.current.close());
  expect(options.stopMicrophone).toHaveBeenCalled();
  act(() => view.result.current.accept(caption(4, 'Okay, cancel that.')));
  expect(onCaption).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Okay, cancel that.' }));
  expect(options.startMicrophone).toHaveBeenCalledTimes(1);
  expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
  view.unmount();
});

it.each([false, true])('reports socket readiness only for a microphone that finishes starting on the active call (closed=%s)', async closed => {
  let finish!: (ready: boolean) => void;
  const options = {
    onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(),
    startMicrophone: () => new Promise<boolean>(resolve => { finish = resolve; }),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn()
  };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }] } as VoiceModel;
  const view = renderHook(() => useLiveVoiceProtocol(options));
  act(() => {
    view.result.current.open(model, 'conversation', 'marin', vi.fn(), () => 0, vi.fn());
    view.result.current.accept(JSON.stringify({ version: 1, sessionId: 'call', conversationId: 'conversation',
      epoch: 1, generation: 1, sequence: 1, type: 'voice.session.ready', payload: { voice: 'marin', model } }));
  });
  expect(options.onStatus).not.toHaveBeenCalledWith('Ready');
  if (closed) act(() => view.result.current.close());
  await act(async () => finish(true));
  expect(options.onStatus).toHaveBeenLastCalledWith(closed ? 'Disconnected' : 'Ready');
  view.unmount();
});

async function openVoiceForCloseTest() {
  vi.useFakeTimers();
  const options = { onCaption: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(), startMicrophone: vi.fn().mockResolvedValue(true),
    stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn() };
  const model = { id: 'openai:gpt-live-1.1', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'gpt-live-1.1', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'marin' }] } as VoiceModel;
  const send = vi.fn(); const closeTransport = vi.fn();
  const view = renderHook(() => useLiveVoiceProtocol(options));
  let sequence = 0;
  const event = (type: string, payload: object) => JSON.stringify({ version: 1, sessionId: 'call', conversationId: 'conversation',
    epoch: 1, generation: 1, sequence: ++sequence, type, payload });
  await act(async () => {
    view.result.current.open(model, 'conversation', 'marin', send, () => 0, closeTransport);
    view.result.current.accept(event('voice.session.ready', { voice: 'marin', model }));
  });
  return { view, options, model, event, send, closeTransport };
}

it('treats a server time limit as a final close until the user starts another call', async () => {
  const { view, options, event, closeTransport } = await openVoiceForCloseTest();
  act(() => {
    view.result.current.accept(event('voice.session.closed', { state: 'closed', reason: 'duration_limit' }));
    view.result.current.transportClosed();
    view.result.current.accept(event('voice.session.ready', {}));
  });
  expect(closeTransport).toHaveBeenCalledOnce();
  expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
  expect(options.startMicrophone).toHaveBeenCalledOnce();
  expect(view.result.current.endNotice).toBe('duration_limit');
  act(() => view.result.current.begin(vi.fn()));
  expect(view.result.current.endNotice).toBeUndefined();
  view.unmount();
});

it.each(['closed', 'disconnected', 'timeout'])('ends on one click despite delayed %s events', async state => {
  const { view, options, model, event, send, closeTransport } = await openVoiceForCloseTest();
  act(() => view.result.current.close());
  expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
  expect(view.result.current.endNotice).toBeUndefined();
  options.onStatus.mockClear();
  act(() => {
    view.result.current.accept(event('voice.session.state', { state: 'closing' }));
    view.result.current.accept(event('voice.session.ready', { voice: 'marin', model }));
    view.result.current.close();
    if (state !== 'timeout') view.result.current.accept(event('voice.session.closed', { state, reason: 'duration_limit' }));
  });
  expect(view.result.current.endNotice).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  if (state === 'timeout') {
    expect(closeTransport).not.toHaveBeenCalled();
    expect(options.stopMicrophone).toHaveBeenCalled();
    const clipUpdated = vi.fn();
    window.addEventListener('gaia:voice-clip-updated', clipUpdated);
    act(() => view.result.current.accept(event('conversation.entry.updated', {
      entry: { id: 'caption', sessionId: 'call', epoch: 1, revision: 2, speaker: 'assistant',
        text: 'Saved reply', voiceClip: { status: 'available' } }
    })));
    expect(clipUpdated).toHaveBeenCalledOnce();
    window.removeEventListener('gaia:voice-clip-updated', clipUpdated);
    await act(async () => vi.advanceTimersByTimeAsync(25000));
  }
  expect(options.onStatus.mock.calls.every(([status]) => status === 'Disconnected')).toBe(true);
  expect(options.startMicrophone).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.filter(([data]) => JSON.parse(data).type === 'voice.session.close')).toHaveLength(1);
  expect(closeTransport).toHaveBeenCalled();
  // A socket that finishes opening after cancellation must not configure another call.
  const lateSend = vi.fn(); const lateClose = vi.fn();
  act(() => view.result.current.open(model, 'conversation', 'marin', lateSend, () => 0, lateClose));
  expect(lateSend).not.toHaveBeenCalled(); expect(lateClose).toHaveBeenCalledOnce();
  expect(options.onStatus).toHaveBeenLastCalledWith('Disconnected');
  // Only another explicit Connect action clears terminal intent.
  await act(async () => {
    view.result.current.begin(vi.fn());
    view.result.current.open(model, 'conversation', 'marin', send, () => 0, closeTransport);
    view.result.current.accept(event('voice.session.ready', { voice: 'marin', model }));
  });
  expect(options.onStatus).toHaveBeenLastCalledWith('Ready');
  expect(options.startMicrophone).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('keeps cumulative captions transient until a durable entry arrives and drops them on interrupt and close', async () => {
  const model = {
    id: 'meta:muse-realtime-voice-1.0', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
    providerModel: 'muse-realtime-voice-1.0', audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    voices: [{ id: 'jade' }],
  } as VoiceModel;
  const options = {
    onCaption: vi.fn(), onCaptionPersisted: vi.fn(), onStatus: vi.fn(), onModel: vi.fn(),
    startMicrophone: vi.fn().mockResolvedValue(true), stopMicrophone: vi.fn(), purgeMicrophone: vi.fn(), muteMicrophone: vi.fn(),
  };
  const view = renderHook(() => useLiveVoiceProtocol(options));
  const envelope = { version: 1, sessionId: 'call', conversationId: 'conversation', epoch: 1, generation: 1 };
  let sequence = 0;
  const event = (type: string, payload: unknown) =>
    view.result.current.accept(JSON.stringify({ ...envelope, type, payload, sequence: ++sequence }));
  const preview = (id: string, speaker: string, text: string) =>
    act(() => event('voice.caption.preview', { id, speaker, text }));

  try {
    await act(async () => {
      view.result.current.open(model, 'conversation', 'jade', vi.fn(), () => 0, vi.fn());
      event('voice.session.ready', { voice: 'jade', model });
    });
    const { getSnapshot } = view.result.current.previews;
    preview('a', 'assistant', 'Hello');
    preview('a', 'assistant', 'Hello, how');
    preview('b', 'user', 'Wait');
    preview('c', 'user', 'Actually');
    preview('b', 'user', '');
    preview('d', 'system', 'invalid');
    expect(getSnapshot()).toEqual([
      { id: 'a', speaker: 'assistant', text: 'Hello, how' },
      { id: 'c', speaker: 'user', text: 'Actually' },
    ]);
    act(() => event('voice.playback.clear', { reason: 'interrupted' }));
    expect(getSnapshot()).toEqual([{ id: 'c', speaker: 'user', text: 'Actually' }]);
    expect(options.onCaption).not.toHaveBeenCalled();
    expect(options.onCaptionPersisted).not.toHaveBeenCalled();
    expect(view.result.current.entries).toEqual([]);

    const entry = {
      id: 'entry', messageId: 'message', sessionId: 'call', epoch: 1, speaker: 'user',
      index: 1, revision: 1, text: 'Actually, wait.', startMs: 0, endMs: 900, partial: false,
    };
    preview('c', 'user', '');
    act(() => event('conversation.entry.added', { entry }));
    expect(getSnapshot()).toEqual([]);
    expect(view.result.current.entries).toEqual([entry]);
    expect(options.onCaption).toHaveBeenCalledExactlyOnceWith(entry);

    preview('e', 'assistant', 'Okay');
    expect(getSnapshot()).toHaveLength(1);
    act(() => event('voice.session.state', { state: 'closing' }));
    preview('e', 'assistant', 'Draining');
    expect(getSnapshot()).toEqual([]);
    act(() => view.result.current.close());
    preview('e', 'assistant', 'Late');
    expect(getSnapshot()).toEqual([]);
  } finally {
    view.unmount();
  }
});
