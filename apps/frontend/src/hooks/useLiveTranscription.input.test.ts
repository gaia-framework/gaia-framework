import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLiveTranscription } from './useLiveTranscription';

const audio = vi.hoisted(() => ({ send: undefined as undefined | ((chunk: Uint8Array) => void) }));
vi.mock('../utils/TranscriptionAudio', () => ({
  captureTranscriptionAudio: vi.fn(async (send: (chunk: Uint8Array) => void) => { audio.send = send; return { stop: async () => {} }; }),
  decodeTranscriptionAudio: vi.fn(), replayTranscriptionAudio: vi.fn(),
}));
vi.mock('../utils/websocketUtils', () => ({ getWebSocketRouteUrl: () => 'ws://test/realtime/transcriptions' }));

class TestSocket {
  static OPEN = 1;
  static current: TestSocket;
  readyState = 1; bufferedAmount = 0;
  onopen?: () => void;
  onmessage?: (message: { data: string }) => Promise<void>;
  send = vi.fn(); close = vi.fn();
  constructor() { TestSocket.current = this; }
}

describe('live input feedback integration', () => {
  afterEach(() => { vi.unstubAllGlobals(); audio.send = undefined; });
  it('keeps transmitting unchanged audio, explains silent timeout, and resets per session', async () => {
    vi.stubGlobal('WebSocket', TestSocket);
    const hook = renderHook(() => useLiveTranscription());
    await act(async () => { await hook.result.current.start({ model: 'google/gemini-3.5-transcribe-live' }); });
    await act(async () => { await TestSocket.current.onmessage?.({ data: JSON.stringify({ type: 'transcription.configured', sequence: 1, sessionId: 'a' }) }); });
    const pcm = new Uint8Array(4800);
    act(() => { audio.send?.(pcm); });
    expect(TestSocket.current.send).toHaveBeenCalledWith(pcm);
    await act(async () => { await TestSocket.current.onmessage?.({ data: JSON.stringify({ type: 'transcription.failure', sequence: 2, code: 'speech_finalization_timeout', message: 'timeout' }) }); });
    expect(hook.result.current.error).toContain('No audio signal was detected');
    expect(hook.result.current.error).toContain('speech_finalization_timeout');
    expect(hook.result.current.input.samples).toBe(2400);
    await act(async () => { await hook.result.current.start({ model: 'openai/gpt-transcribe' }); });
    expect(hook.result.current.input).toEqual({ level: 0, samples: 0, hasSignal: false });
    expect(hook.result.current.error).toBe('');
    hook.unmount();
  });
  it('preserves the provider error once any transcript has arrived', async () => {
    vi.stubGlobal('WebSocket', TestSocket);
    const hook = renderHook(() => useLiveTranscription());
    await act(async () => { await hook.result.current.start({ model: 'openai/gpt-transcribe' }); });
    await act(async () => { await TestSocket.current.onmessage?.({ data: JSON.stringify({ type: 'transcription.partial', sequence: 1, itemId: 'x', text: 'quiet speech' }) }); });
    await act(async () => { await TestSocket.current.onmessage?.({ data: JSON.stringify({ type: 'transcription.failure', sequence: 2, code: 'speech_finalization_timeout', message: 'Original provider error' }) }); });
    expect(hook.result.current.error).toBe('Original provider error (speech_finalization_timeout)');
    hook.unmount();
  });
});
