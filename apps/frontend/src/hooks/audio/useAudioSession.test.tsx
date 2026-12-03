import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'react-toastify';
import { useAudioProcessor } from './useAudioProcessor';
import { useAudioSession } from './useAudioSession';
import { useAudioWorkletRecorder } from './useAudioWorkletRecorder';

vi.mock('react-toastify', () => ({ toast: { error: vi.fn() } }));
vi.mock('./useAudioProcessor', () => ({ useAudioProcessor: vi.fn() }));
vi.mock('./useAudioWorkletRecorder', () => ({ useAudioWorkletRecorder: vi.fn() }));
vi.mock('./useAudioPlayer', () => ({ useAudioPlayer: () => ({}) }));

describe('useAudioSession capture failure', () => {
  const stopCapture = vi.fn();
  const reset = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useAudioProcessor).mockReturnValue({ addChunk: vi.fn(), reset });
    vi.mocked(useAudioWorkletRecorder).mockReturnValue({
      startRecording: vi.fn(),
      stopRecording: stopCapture,
      isRecording: false,
      getSampleRate: () => 48_000,
      setMicrophoneMuted: vi.fn(),
    });
  });

  for (const message of [
    'Audio processing could not keep up with microphone capture.',
    'Microphone audio processing failed.',
  ]) {
    it(`stops capture and informs the call owner when ${message}`, () => {
      const onCaptureError = vi.fn();
      renderHook(() => useAudioSession({ onAudioChunk: vi.fn(), onCaptureError }));
      const error = new Error(message);

      vi.mocked(useAudioProcessor).mock.calls.at(-1)![0].onError!(error);

      expect(stopCapture).toHaveBeenCalledOnce();
      expect(toast.error).toHaveBeenCalledWith(message);
      expect(onCaptureError).toHaveBeenCalledExactlyOnceWith(error);
      expect(stopCapture.mock.invocationCallOrder[0]).toBeLessThan(onCaptureError.mock.invocationCallOrder[0]);
    });
  }

  it('still stops capture when there is no call-owner callback', () => {
    renderHook(() => useAudioSession({ onAudioChunk: vi.fn() }));

    expect(() => vi.mocked(useAudioProcessor).mock.calls.at(-1)![0].onError!(new Error('Microphone audio processing failed.'))).not.toThrow();
    expect(stopCapture).toHaveBeenCalledOnce();
  });

  it('does not report ordinary Stop as a capture failure', () => {
    const onCaptureError = vi.fn();
    const { result } = renderHook(() => useAudioSession({ onAudioChunk: vi.fn(), onCaptureError }));

    result.current.stopRecording();

    expect(reset).toHaveBeenCalledOnce();
    expect(stopCapture).toHaveBeenCalledOnce();
    expect(onCaptureError).not.toHaveBeenCalled();
  });
});
