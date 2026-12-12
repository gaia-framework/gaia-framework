import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_RECORDING_SECONDS, useAudioRecorder } from './useAudioRecorder';

class MockMediaRecorder {
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(public readonly stream: MediaStream) {}

  start() {
    this.state = 'recording';
  }

  pause() {}

  resume() {}

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['recording']) });
    this.onstop?.();
  }
}

describe('useAudioRecorder', () => {
  const createObjectURL = vi.fn(() => 'blob:recording');
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('MediaRecorder', MockMediaRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('publishes a reactive playback URL and revokes it when replaced', async () => {
    const { result, unmount } = renderHook(() => useAudioRecorder());

    await act(async () => result.current.startRecording());
    act(() => result.current.stopRecording());

    expect(result.current.audioBlob).toBeInstanceOf(Blob);
    expect(result.current.audioBlob?.type).toBe('audio/webm;codecs=opus');
    expect(result.current.audioURL).toBe('blob:recording');
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await act(async () => result.current.startRecording());
    expect(result.current.audioURL).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:recording');

    unmount();
  });

  it('finishes at the recording cap and clears audio and timer on discard', async () => {
    vi.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() => useAudioRecorder());
      await act(async () => result.current.startRecording());
      act(() => vi.advanceTimersByTime(MAX_RECORDING_SECONDS * 1000));
      expect(result.current.isRecording).toBe(false);
      expect(result.current.audioBlob).toBeInstanceOf(Blob);
      act(() => result.current.discardRecording());
      expect(result.current.audioBlob).toBeNull();
      expect(result.current.recordingDuration).toBe(0);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:recording');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards a delayed microphone grant after Cancel without capturing audio', async () => {
    const stop = vi.fn();
    let accept!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(
      new Promise(resolve => { accept = resolve; }),
    );
    const { result, unmount } = renderHook(() => useAudioRecorder());
    let pending!: Promise<void>;
    act(() => { pending = result.current.startRecording(); });
    act(() => result.current.discardRecording());
    accept({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await pending;
    expect(stop).toHaveBeenCalledOnce();
    expect(result.current.isStarting).toBe(false);
    expect(result.current.audioBlob).toBeNull();
    expect(result.current.isRecording).toBe(false);
    unmount();
  });

  it('stops microphone tracks when the recording dialog unmounts', async () => {
    const stop = vi.fn();
    vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValue({
      getTracks: () => [{ stop }],
    } as unknown as MediaStream);
    const { result, unmount } = renderHook(() => useAudioRecorder());
    await act(async () => result.current.startRecording());

    unmount();

    expect(stop).toHaveBeenCalled();
  });

  it.each(['granted', 'denied'])('exposes pending permission and recovers when %s', async (outcome) => {
    let accept!: (stream: MediaStream) => void;
    let reject!: (error: Error) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(
      new Promise((resolve, fail) => {
        accept = resolve;
        reject = fail;
      }),
    );
    const { result, unmount } = renderHook(() => useAudioRecorder());
    let pending!: Promise<void>;

    act(() => {
      pending = result.current.startRecording();
    });

    expect(result.current.isStarting).toBe(true);
    expect(result.current.isRecording).toBe(false);
    await act(async () => result.current.startRecording());
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();

    await act(async () => {
      if (outcome === 'granted') {
        accept({ getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream);
      } else {
        reject(new Error('permission denied'));
      }
      await pending;
    });

    expect(result.current.isStarting).toBe(false);
    expect(result.current.isRecording).toBe(outcome === 'granted');
    if (outcome === 'denied') expect(result.current.error).toContain('Microphone unavailable');
    unmount();
  });

  it('releases a microphone permission result arriving after unmount', async () => {
    const stop = vi.fn();
    let accept!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(
      new Promise((resolve) => {
        accept = resolve;
      }),
    );
    const { result, unmount } = renderHook(() => useAudioRecorder());
    let starting!: Promise<void>;
    act(() => {
      starting = result.current.startRecording();
    });
    unmount();

    accept({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await starting;

    expect(stop).toHaveBeenCalledOnce();
  });
});
