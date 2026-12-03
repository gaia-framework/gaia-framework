import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAudioWorkletRecorder } from './useAudioWorkletRecorder';

vi.mock('../../utils/logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }));

function captureEnvironment() {
  const track = { enabled: true, stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  const contexts: ReturnType<typeof contextFixture>[] = [];
  const nodes: ReturnType<typeof workletFixture>[] = [];
  const construct = vi.fn(function(options?: AudioContextOptions) {
    const context = contextFixture(options?.sampleRate ?? 48_000);
    contexts.push(context);

    return context;
  });
  const Worklet = vi.fn(function() {
    const node = workletFixture();
    nodes.push(node);

    return node;
  });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('AudioContext', construct);
  vi.stubGlobal('AudioWorkletNode', Worklet);

  return { track, stream, getUserMedia, contexts, nodes, construct, Worklet };
}

function contextFixture(sampleRate: number) {
  const source = { connect: vi.fn(), disconnect: vi.fn() };

  return {
    sampleRate,
    destination: {},
    createGain: vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() })),
    state: 'suspended',
    audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
    close: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn().mockResolvedValue(undefined),
    createMediaStreamSource: vi.fn().mockReturnValue(source),
    source,
  };
}

function workletFixture() {
  return {
    connect: vi.fn(),
    port: { onmessage: null as ((event: MessageEvent) => void) | null, postMessage: vi.fn() },
    disconnect: vi.fn(),
  };
}

describe('useAudioWorkletRecorder startup ownership', () => {
  afterEach(() => vi.unstubAllGlobals());
  for (const action of ['stop', 'unmount'] as const) it(`releases a late microphone grant after ${action}`, async () => {
    let grant!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const stop = vi.fn();
    const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn() }));
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.startRecording(); void result.current.startRecording(); });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    if (action === 'stop') act(() => result.current.stopRecording());
    else unmount();
    await act(async () => { grant({ getTracks: () => [{ stop }] } as unknown as MediaStream); await pending; });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('useAudioWorkletRecorder capture sample rate', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests 24 kHz for duplex capture and resumes its context', async () => {
    const runtime = captureEnvironment();
    const onChunk = vi.fn();
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk, continuousDuplex: true }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct).toHaveBeenCalledExactlyOnceWith({ sampleRate: 24_000 });
    expect(result.current.getSampleRate()).toBe(24_000);
    expect(runtime.contexts[0].resume).toHaveBeenCalledOnce();
    expect(runtime.contexts[0].createMediaStreamSource).toHaveBeenCalledWith(runtime.stream);
    expect(runtime.contexts[0].source.connect).toHaveBeenCalledWith(runtime.nodes[0]);
    act(() => result.current.setMicrophoneMuted(true));

    expect(runtime.track.enabled).toBe(false);
    runtime.nodes[0].port.onmessage!({ data: { generation: 0, pcm: new Float32Array([1]) } } as MessageEvent);

    expect(onChunk).not.toHaveBeenCalled();
    runtime.nodes[0].port.onmessage!({ data: { generation: 1, pcm: new Float32Array([1]) } } as MessageEvent);

    expect(onChunk).toHaveBeenCalledExactlyOnceWith(new Float32Array([0]));
  });

  it('preserves the default-rate legacy capture path', async () => {
    const runtime = captureEnvironment();
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn() }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct).toHaveBeenCalledExactlyOnceWith();
    expect(result.current.getSampleRate()).toBe(48_000);
    expect(runtime.getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: true });
  });

  it('reports microphone permission failure without constructing a context', async () => {
    const runtime = captureEnvironment();
    const error = new DOMException('Permission denied', 'NotAllowedError');
    runtime.getUserMedia.mockRejectedValueOnce(error);
    const onError = vi.fn();
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError, continuousDuplex: true }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it('falls back when the preferred context sample rate is unsupported', async () => {
    const runtime = captureEnvironment();
    runtime.construct.mockImplementationOnce(function() {
      throw new DOMException('Unsupported rate', 'NotSupportedError');
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError, continuousDuplex: true }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct.mock.calls).toEqual([[{ sampleRate: 24_000 }], []]);
    expect(result.current.getSampleRate()).toBe(48_000);
    expect(runtime.getUserMedia).toHaveBeenCalledOnce();
    expect(runtime.track.stop).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('closes the abandoned graph and reuses the stream after a source sample-rate mismatch', async () => {
    const runtime = captureEnvironment();
    const mismatch = new DOMException('Connecting AudioNodes with different sample-rate is not supported.', 'NotSupportedError');
    const preferred = contextFixture(24_000);
    preferred.createMediaStreamSource.mockImplementationOnce(() => { throw mismatch; });
    runtime.construct.mockImplementationOnce(function() {
      runtime.contexts.push(preferred);

      return preferred;
    });
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), continuousDuplex: true }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct.mock.calls).toEqual([[{ sampleRate: 24_000 }], []]);
    expect(preferred.close).toHaveBeenCalledOnce();
    expect(runtime.nodes[0].port.onmessage).toBeNull();
    expect(runtime.nodes[0].disconnect).toHaveBeenCalledOnce();
    expect(runtime.getUserMedia).toHaveBeenCalledOnce();
    expect(runtime.track.stop).not.toHaveBeenCalled();
    expect(runtime.contexts[1].createMediaStreamSource).toHaveBeenCalledWith(runtime.stream);
    expect(result.current.getSampleRate()).toBe(48_000);
  });

  for (const boundary of ['constructor', 'source', 'worklet', 'resume'] as const) {
    it(`reports unrelated ${boundary} errors without falling back`, async () => {
      const runtime = captureEnvironment();
      const error = new DOMException('Device unavailable', 'NotAllowedError');
      const context = contextFixture(24_000);

      if (boundary === 'constructor') runtime.construct.mockImplementationOnce(function() {
        throw error;
      });
      else {
        if (boundary === 'source') context.createMediaStreamSource.mockImplementationOnce(() => { throw error; });

        if (boundary === 'worklet') context.audioWorklet.addModule.mockRejectedValueOnce(error);

        if (boundary === 'resume') context.resume.mockRejectedValueOnce(error);

        runtime.construct.mockImplementationOnce(function() {
          runtime.contexts.push(context);

          return context;
        });
      }

      const onError = vi.fn();
      const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError, continuousDuplex: true }));

      await act(async () => result.current.startRecording());

      expect(runtime.construct).toHaveBeenCalledOnce();
      expect(runtime.track.stop).toHaveBeenCalledOnce();
      expect(onError).toHaveBeenCalledExactlyOnceWith(error);

      if (boundary !== 'constructor') expect(context.close).toHaveBeenCalledOnce();
    });
  }

  it('does not retry source NotSupportedError unrelated to sample-rate compatibility', async () => {
    const runtime = captureEnvironment();
    const context = contextFixture(24_000);
    const error = new DOMException('Source is unsupported', 'NotSupportedError');
    context.createMediaStreamSource.mockImplementationOnce(() => { throw error; });
    runtime.construct.mockImplementationOnce(function() {
      runtime.contexts.push(context);

      return context;
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError, continuousDuplex: true }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it('does not treat a worklet-loading NotSupportedError as a sample-rate fallback', async () => {
    const runtime = captureEnvironment();
    const context = contextFixture(24_000);
    const error = new DOMException('Worklet sample rate unsupported', 'NotSupportedError');
    context.audioWorklet.addModule.mockRejectedValueOnce(error);
    runtime.construct.mockImplementationOnce(function() {
      runtime.contexts.push(context);

      return context;
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError, continuousDuplex: true }));

    await act(async () => result.current.startRecording());

    expect(runtime.construct).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(context.close).toHaveBeenCalledOnce();
  });

  for (const action of ['stop', 'unmount'] as const) {
    it(`does not attach a late worklet after ${action}`, async () => {
      const runtime = captureEnvironment();
      const context = contextFixture(24_000);
      let finishModule!: () => void;
      context.audioWorklet.addModule.mockImplementationOnce(() => new Promise<void>(resolve => { finishModule = resolve; }));
      runtime.construct.mockImplementationOnce(function() {
        runtime.contexts.push(context);

        return context;
      });
      const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), continuousDuplex: true }));
      let pending!: Promise<boolean>;

      await act(async () => { pending = result.current.startRecording(); });

      if (action === 'stop') act(() => result.current.stopRecording());
      else unmount();

      await act(async () => {
        finishModule();

        await pending;
      });

      expect(runtime.Worklet).not.toHaveBeenCalled();
      expect(context.createMediaStreamSource).not.toHaveBeenCalled();
      expect(context.close).toHaveBeenCalledOnce();
      expect(runtime.track.stop).toHaveBeenCalledOnce();
    });
  }

  for (const action of ['stop', 'unmount'] as const) {
    it(`does not create a fallback graph after ${action} while closing the incompatible context`, async () => {
      const runtime = captureEnvironment();
      const context = contextFixture(24_000);
      context.createMediaStreamSource.mockImplementationOnce(() => { throw new DOMException('Different sample rate', 'NotSupportedError'); });
      let finishClose!: () => void;
      context.close.mockImplementationOnce(() => new Promise<void>(resolve => { finishClose = resolve; }));
      runtime.construct.mockImplementationOnce(function() {
        runtime.contexts.push(context);

        return context;
      });
      const onError = vi.fn();
      const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError, continuousDuplex: true }));
      let pending!: Promise<boolean>;

      await act(async () => { pending = result.current.startRecording(); });

      expect(context.close).toHaveBeenCalledOnce();

      if (action === 'stop') act(() => result.current.stopRecording());
      else unmount();

      await act(async () => {
        finishClose();

        await pending;
      });

      expect(runtime.construct).toHaveBeenCalledOnce();
      expect(runtime.track.stop).toHaveBeenCalledOnce();
      expect(runtime.nodes[0].disconnect).toHaveBeenCalledOnce();
      expect(onError).not.toHaveBeenCalled();
    });
  }

  it('cleans up a stop during context resume without reviving capture', async () => {
    const runtime = captureEnvironment();
    const context = contextFixture(24_000);
    let finishResume!: () => void;
    context.resume.mockImplementationOnce(() => new Promise<void>(resolve => { finishResume = resolve; }));
    runtime.construct.mockImplementationOnce(function() {
      runtime.contexts.push(context);

      return context;
    });
    const { result } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), continuousDuplex: true }));
    let pending!: Promise<boolean>;

    await act(async () => { pending = result.current.startRecording(); });

    act(() => result.current.stopRecording());

    await act(async () => {
      finishResume();

      await pending;
    });

    expect(context.source.disconnect).toHaveBeenCalledOnce();
    expect(runtime.nodes[0].disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(runtime.track.stop).toHaveBeenCalledOnce();
    expect(result.current.getSampleRate()).toBeUndefined();
  });
});

function audioGraph(initialState: AudioContextState = 'suspended') {
  const track = { enabled: true, stop: vi.fn() };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const sink = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
  const node = { connect: vi.fn(), disconnect: vi.fn(), port: { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: vi.fn() } };
  const context = { state: initialState, destination: {}, resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    audioWorklet: { addModule: vi.fn(async () => {}) }, createMediaStreamSource: vi.fn(() => source), createGain: vi.fn(() => sink) };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  vi.stubGlobal('AudioContext', vi.fn(function () { return context; }));
  vi.stubGlobal('AudioWorkletNode', vi.fn(function () { return node; }));

  return { track, source, sink, node, context };
}

describe('useAudioWorkletRecorder rendered capture graph', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('resumes suspended capture through a silent renderer and preserves muted generation filtering', async () => {
    const graph = audioGraph();
    const onChunk = vi.fn();
    const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk, continuousDuplex: true }));

    act(() => result.current.setMicrophoneMuted(true));
    await act(async () => { await result.current.startRecording(); });

    expect(graph.context.resume).toHaveBeenCalledOnce();
    expect(graph.source.connect).toHaveBeenCalledWith(graph.node);
    expect(graph.node.connect).toHaveBeenCalledWith(graph.sink);
    expect(graph.sink.gain.value).toBe(0);
    expect(graph.sink.connect).toHaveBeenCalledWith(graph.context.destination);
    expect(graph.track.enabled).toBe(false);
    graph.node.port.onmessage?.({ data: { generation: 1, pcm: new Float32Array([0.5, -0.5]) } });
    expect(onChunk.mock.calls[0][0]).toEqual(new Float32Array(2));

    act(() => result.current.setMicrophoneMuted(false));
    graph.node.port.onmessage?.({ data: { generation: 1, pcm: new Float32Array([1]) } });
    expect(onChunk).toHaveBeenCalledTimes(1);
    const pcm = new Float32Array([0.25]);
    graph.node.port.onmessage?.({ data: { generation: 2, pcm } });
    expect(onChunk).toHaveBeenLastCalledWith(pcm);

    unmount();

    expect(graph.source.disconnect).toHaveBeenCalledOnce();
    expect(graph.node.disconnect).toHaveBeenCalledOnce();
    expect(graph.sink.disconnect).toHaveBeenCalledOnce();
    expect(graph.node.port.onmessage).toBeNull();
    expect(graph.track.stop).toHaveBeenCalledOnce();
    expect(graph.context.close).toHaveBeenCalledOnce();
  });

  it('keeps ordinary transcription capture pulled without resuming an already running context', async () => {
    const graph = audioGraph('running');
    const onChunk = vi.fn();
    const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk }));

    await act(async () => { await result.current.startRecording(); });

    expect(graph.context.resume).not.toHaveBeenCalled();
    expect(graph.node.connect).toHaveBeenCalledWith(graph.sink);
    expect(graph.sink.gain.value).toBe(0);
    const pcm = new Float32Array([0.25]);
    graph.node.port.onmessage?.({ data: pcm });
    expect(onChunk).toHaveBeenCalledWith(pcm);

    unmount();
  });

  it('releases the entire graph when resuming capture is rejected', async () => {
    const graph = audioGraph();
    const error = new Error('Audio context requires user interaction');
    graph.context.resume.mockRejectedValueOnce(error);
    const onError = vi.fn();
    const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn(), onError }));

    await act(async () => { await result.current.startRecording(); });

    expect(onError).toHaveBeenCalledWith(error);
    expect(graph.source.disconnect).toHaveBeenCalledOnce();
    expect(graph.node.disconnect).toHaveBeenCalledOnce();
    expect(graph.sink.disconnect).toHaveBeenCalledOnce();
    expect(graph.track.stop).toHaveBeenCalledOnce();
    expect(graph.context.close).toHaveBeenCalledOnce();

    unmount();
  });

  it('cannot retain a silent sink or revive capture after stop while resume is pending', async () => {
    const graph = audioGraph();
    let resumed!: () => void;
    graph.context.resume.mockImplementationOnce(() => new Promise<void>(resolve => { resumed = resolve; }));
    const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn() }));
    let pending!: Promise<boolean>;

    await act(async () => { pending = result.current.startRecording(); await Promise.resolve(); await Promise.resolve(); });
    act(() => result.current.stopRecording());
    await act(async () => { resumed(); await pending; });

    expect(graph.source.disconnect).toHaveBeenCalledOnce();
    expect(graph.node.disconnect).toHaveBeenCalledOnce();
    expect(graph.sink.disconnect).toHaveBeenCalledOnce();
    expect(graph.context.close).toHaveBeenCalledOnce();
    expect(graph.track.stop).toHaveBeenCalledOnce();
    expect(graph.node.port.onmessage).toBeNull();

    unmount();
  });

  it('does not attach a late worklet after its capture generation has stopped', async () => {
    const graph = audioGraph();
    let loaded!: () => void;
    graph.context.audioWorklet.addModule.mockImplementationOnce(() => new Promise<void>(resolve => { loaded = resolve; }));
    const { result, unmount } = renderHook(() => useAudioWorkletRecorder({ onChunk: vi.fn() }));
    let pending!: Promise<boolean>;

    await act(async () => { pending = result.current.startRecording(); await Promise.resolve(); });
    act(() => result.current.stopRecording());
    await act(async () => { loaded(); await pending; });

    expect(graph.context.createGain).not.toHaveBeenCalled();
    expect(graph.context.createMediaStreamSource).not.toHaveBeenCalled();
    expect(graph.context.resume).not.toHaveBeenCalled();
    expect(graph.track.stop).toHaveBeenCalledOnce();
    expect(graph.context.close).toHaveBeenCalledOnce();

    unmount();
  });
});
