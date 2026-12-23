import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAudioProcessor } from './useAudioProcessor';
import { resampleBuffer } from '../../utils/audioUtils';
import { voiceTiming } from '../../utils/voice/voiceTiming';

vi.mock('../../utils/audioUtils', () => ({ resampleBuffer: vi.fn(), floatTo16BitPCM: (value: Float32Array) => new Uint8Array([value[0]]) }));
vi.mock('../../utils/voice/voiceTiming', () => ({ voiceTiming: vi.fn() }));

describe('useAudioProcessor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('serializes asynchronous resampling and discards stale output after Stop', async () => {
    const deliveries: number[] = [];
    const resolve: Array<(value: Float32Array) => void> = [];
    vi.mocked(resampleBuffer).mockImplementation(() => new Promise(done => resolve.push(done)));
    const { result } = renderHook(() => useAudioProcessor({ onProcessedChunk: chunk => deliveries.push(chunk[0]), getInputSampleRate: () => 24000 }));

    await act(async () => {
      result.current.addChunk(new Float32Array(2400).fill(1));
      result.current.addChunk(new Float32Array(2400).fill(2));
    });

    expect(resolve).toHaveLength(1);

    await act(async () => { resolve[0](new Float32Array([1])); });

    expect(resolve).toHaveLength(2);
    expect(deliveries).toEqual([1]);
    act(() => result.current.reset());

    await act(async () => { resolve[1](new Float32Array([2])); });

    expect(deliveries).toEqual([1]);
  });

  it('rejects capture beyond the two-second bound and drops late conversion output', async () => {
    const onProcessedChunk = vi.fn();
    const onError = vi.fn();
    let finish!: (value: Float32Array) => void;
    vi.mocked(resampleBuffer).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useAudioProcessor({
      onProcessedChunk,
      onError,
      getInputSampleRate: () => 24_000,
    }));

    await act(async () => result.current.addChunk(new Float32Array(24_000)));

    act(() => result.current.addChunk(new Float32Array(24_000)));

    expect(onError).not.toHaveBeenCalled();

    act(() => result.current.addChunk(new Float32Array(2_400)));

    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: 'Audio processing could not keep up with microphone capture.',
    }));
    expect(voiceTiming).toHaveBeenCalledWith('capture.overload', {
      inputSampleRate: 24_000, queuedSamples: 50_400, queuedMs: 2100, pendingSamples: 0,
    });

    await act(async () => finish(new Float32Array([1])));

    expect(onProcessedChunk).not.toHaveBeenCalled();
    expect(resampleBuffer).toHaveBeenCalledOnce();
  });

  it('yields under transport pressure without replaying a frame after a mute or reconnect', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn();
      const backlog = vi.fn().mockReturnValue(12_000);
      vi.mocked(resampleBuffer).mockImplementation(async input => input);
      const { result } = renderHook(() => useAudioProcessor({
        onProcessedChunk: send, getInputSampleRate: () => 24_000,
        batchDurationSec: .04, getBufferedAmount: backlog,
      }));
      const push = (id: number) => result.current.addChunk(new Float32Array(960).fill(id));
      await act(async () => { push(1); push(2); });
      expect(send).not.toHaveBeenCalled();
      backlog.mockReturnValue(0);
      await act(async () => { await vi.runAllTimersAsync(); });
      expect(send.mock.calls.map(([frame]) => frame[0])).toEqual([1, 2]);

      backlog.mockReturnValue(12_000);
      await act(async () => push(3));
      result.current.reset();
      backlog.mockReturnValue(0);
      await act(async () => push(4));
      expect(send.mock.calls.map(([frame]) => frame[0])).toEqual([1, 2, 4]);
      await act(async () => { await vi.runAllTimersAsync(); });
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers after a failed conversion without delivering stale chunks', async () => {
    const onProcessedChunk = vi.fn();
    const onError = vi.fn();
    vi.mocked(resampleBuffer)
      .mockRejectedValueOnce(new Error('rendering failed'))
      .mockResolvedValueOnce(new Float32Array([2]));
    const { result } = renderHook(() => useAudioProcessor({
      onProcessedChunk,
      onError,
      getInputSampleRate: () => 24_000,
    }));

    await act(async () => result.current.addChunk(new Float32Array(2_400)));

    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: 'Microphone audio processing failed.',
    }));

    await act(async () => result.current.addChunk(new Float32Array(2_400)));

    expect(onProcessedChunk).toHaveBeenCalledExactlyOnceWith(new Uint8Array([2]));
  });

  it.each([24_000, 44_100, 48_000])('keeps %i Hz capture aligned across render-quantum boundaries', async rate => {
    const frames: Float32Array[] = [];
    vi.mocked(resampleBuffer).mockImplementation(async (input, inputRate, outputRate) => {
      const frame = new Float32Array(Math.ceil(input.length * outputRate / inputRate));
      frames.push(frame);

      return frame;
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useAudioProcessor({
      batchDurationSec: 0.04,
      getInputSampleRate: () => rate,
      onProcessedChunk: vi.fn(),
      onError,
    }));

    for (let index = 0; index < 6301; index++)
      await act(async () => result.current.addChunk(new Float32Array(1792)));

    const convertedInput = vi.mocked(resampleBuffer).mock.calls.reduce((sum, call) => sum + call[0].length, 0);
    const outputSamples = frames.reduce((sum, frame) => sum + frame.length, 0);

    expect(Math.abs(outputSamples - convertedInput * 24_000 / rate)).toBeLessThanOrEqual(1);
    expect(onError).not.toHaveBeenCalled();
    const pendingSamples = 6301 * 1792 - convertedInput;

    expect(pendingSamples).toBeGreaterThanOrEqual(0);
    expect(pendingSamples).toBeLessThan(rate * 0.04);
  });

  it('preserves sample order and incomplete tails across uneven capture chunks', async () => {
    vi.mocked(resampleBuffer).mockImplementation(async input => input);
    const { result } = renderHook(() => useAudioProcessor({
      batchDurationSec: 0.04,
      getInputSampleRate: () => 44_100,
      onProcessedChunk: vi.fn(),
    }));
    const input = Float32Array.from({ length: 5292 }, (_, index) => index);

    for (const [from, to] of [[0, 128], [128, 1792], [1792, 3500], [3500, 5292]])
      await act(async () => result.current.addChunk(input.subarray(from, to)));

    const converted = vi.mocked(resampleBuffer).mock.calls.flatMap(call => [...call[0]]);

    expect(converted).toEqual([...input]);
  });

  it('keeps delivered PCM within protocol frame limits when capture supplies a larger chunk', async () => {
    vi.mocked(resampleBuffer).mockImplementation(async (input, rate) => new Float32Array(input.length * 24_000 / rate));
    const onProcessedChunk = vi.fn();
    const { result } = renderHook(() => useAudioProcessor({
      batchDurationSec: 0.04,
      getInputSampleRate: () => 48_000,
      onProcessedChunk,
    }));

    await act(async () => result.current.addChunk(new Float32Array(9_600)));

    const renderedLengths = vi.mocked(resampleBuffer).mock.results.map(result => result.value);

    const rendered = await Promise.all(renderedLengths);

    expect(rendered.reduce((sum, frame) => sum + frame.length, 0)).toBe(4_800);
    expect(rendered.every(frame => frame.length <= 2_400)).toBe(true);
    expect(onProcessedChunk).toHaveBeenCalledTimes(rendered.length);
  });
});
