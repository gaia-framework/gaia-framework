import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RealtimePlayback } from '../../lib/audio/RealtimePlayback';
import { useAudioPlayer } from './useAudioPlayer';

describe('gateway audio scheduling failures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['invalid base64', '!!', 24000],
    ['partial PCM16 frame', 'AQ==', 24000],
    ['resampler unavailable', 'AAAA', 48000],
    ['output device unavailable', 'AAAA', 24000],
  ] as const)('does not acknowledge %s as heard', async (_, chunk, sampleRate) => {
    vi.stubGlobal('AudioContext', class {
      sampleRate = sampleRate;
      currentTime = 0;
      createBuffer() { throw new Error('Audio output unavailable'); }
    });
    vi.stubGlobal('OfflineAudioContext', undefined);
    const onPlayError = vi.fn();
    const { result, unmount } = renderHook(() => useAudioPlayer({ onPlayError }));
    const playback = new RealtimePlayback();
    playback.schedule('speech', () => result.current.playAudioFromBase64(chunk));
    playback.complete('speech');
    expect(await playback.receipt('wait', 'speech', result.current.waitForPlaybackCompletion)).toBe('cancelled');
    expect(onPlayError).toHaveBeenCalledOnce();

    playback.complete('silent');
    expect(await playback.receipt('next', 'silent', result.current.waitForPlaybackCompletion)).toBe('completed');
    unmount();
  });
});
