import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebAudioPlayer } from './WebAudioPlayer';

class SimulatedSource {
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  onended?: () => void;
}

class SimulatedAudioContext {
  currentTime = 0;
  sampleRate = 24000;
  destination = {};
  createBuffer = (_channels: number, samples: number) => ({
    copyToChannel: vi.fn(),
    duration: samples / this.sampleRate,
  });

  createBufferSource = () => new SimulatedSource();
}

describe('WebAudioPlayer continuation timing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', SimulatedAudioContext);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('allows silent responses but waits for every scheduled source when a reply is audible', async () => {
    const player = new WebAudioPlayer();
    expect(await player.waitForPlaybackCompletion()).toBe('completed');
    player.playResampledBuffer(new Float32Array(2400));
    player.playResampledBuffer(new Float32Array(2400));
    const [first, last] = player.activeSources;
    const receipt = vi.fn();
    const pending = player.waitForPlaybackCompletion().then(receipt);
    first.onended?.(new Event('ended'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(receipt).not.toHaveBeenCalled();
    last.onended?.(new Event('ended'));
    await pending;
    expect(receipt.mock.calls).toEqual([['completed']]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('interrupts pending waits and isolates the next reply from late events', async () => {
    const player = new WebAudioPlayer();
    player.playResampledBuffer(new Float32Array(2400));
    const old = player.activeSources[0];
    const pending = player.waitForPlaybackCompletion();
    player.clear();
    expect(await pending).toBe('interrupted');
    expect(old.stop).toHaveBeenCalledOnce();
    player.playResampledBuffer(new Float32Array(2400));
    const next = player.waitForPlaybackCompletion();
    old.onended?.(new Event('ended'));
    expect(player.isPlayingAudio()).toBe(true);
    player.clear();
    expect(await next).toBe('interrupted');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns a timeout without a second receipt when a stalled source finally ends', async () => {
    const player = new WebAudioPlayer();
    player.playResampledBuffer(new Float32Array(2400));
    const receipt = vi.fn();
    const pending = player.waitForPlaybackCompletion().then(receipt);
    await vi.advanceTimersByTimeAsync(29999);
    expect(receipt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    player.activeSources[0].onended?.(new Event('ended'));
    expect(receipt.mock.calls).toEqual([['timed_out']]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
