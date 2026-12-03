import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRealtimeTranslation } from './useRealtimeTranslation';

const mocks = vi.hoisted(() => ({
  close: vi.fn(), connect: vi.fn(), send: vi.fn(), start: vi.fn(), stop: vi.fn(), clear: vi.fn(), play: vi.fn(),
  audio: {} as { onCaptureError?: (error: Error) => void },
  callbacks: {} as { platform: string; onOpen: () => void; onTextMessage: (text: string) => void },
}));
vi.mock('./useWebSocket', () => ({ useWebSocket: (callbacks: typeof mocks.callbacks) => {
  mocks.callbacks = callbacks;
  return { connect: mocks.connect, close: mocks.close, sendJsonMessage: mocks.send, sendBinaryMessage: mocks.send };
} }));
vi.mock('./audio/useAudioSession', () => ({ useAudioSession: (options: typeof mocks.audio) => {
  mocks.audio = options;
  return { startRecording: mocks.start, stopRecording: mocks.stop, clearPlayer: mocks.clear, playAudioFromBase64: mocks.play };
} }));
beforeEach(() => { vi.clearAllMocks(); mocks.start.mockResolvedValue(undefined); });
afterEach(cleanup);
describe('Translation navigation cleanup', () => {
  it('uses the selected provider and preserves target language codes in configuration', () => {
    const hook = renderHook(() => useRealtimeTranslation({
      backendUrl: 'ws://localhost', platform: 'google', model: 'gemini-4-live-translate', targetLanguage: 'zh-Hans',
    }));
    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onOpen());
    expect(mocks.callbacks.platform).toBe('google');
    expect(mocks.send).toHaveBeenCalledWith({
      type: 'realtime.translation.configure',
      payload: { model: 'gemini-4-live-translate', targetLanguage: 'zh-Hans' },
    });
  });

  it('keeps the transcript language until a new connection opens', () => {
    const hook = renderHook(({ language }) => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: language }),
      { initialProps: { language: 'es' } });
    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onOpen());
    act(() => hook.result.current.endSession());
    hook.rerender({ language: 'pt-BR' });
    expect(hook.result.current.transcriptLanguage).toBe('es');

    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onOpen());
    expect(hook.result.current.transcriptLanguage).toBe('pt-BR');
  });

  it('reconciles completed transcripts with deltas and plays audio only while enabled', () => {
    const hook = renderHook(({ play }) => useRealtimeTranslation({
      backendUrl: 'ws://localhost', targetLanguage: 'es', playTranslatedAudio: play,
    }), { initialProps: { play: true } });
    act(() => hook.result.current.startSession());
    const receive = mocks.callbacks.onTextMessage;
    const event = (type: string, data?: object) => receive(JSON.stringify({ type: 'realtime.translation.' + type, ...data }));

    act(() => {
      event('input_transcript.delta', { delta: 'Hi' });
      event('input_transcript.done', { transcript: 'Hi.' });
      event('output_transcript.delta', { delta: 'Hola' });
      event('output_transcript.done');
      event('output_transcript.delta', { delta: '¿Qué tal?' });
      event('output_audio.delta', { delta: 'YWJj' });
    });
    expect(hook.result.current.sourceTranscript).toBe('Hi.');
    expect(hook.result.current.translatedTranscript).toBe('Hola\n¿Qué tal?');
    expect(mocks.play).toHaveBeenCalledOnce();

    hook.rerender({ play: false });
    act(() => event('output_audio.delta', { delta: 'ZGVm' }));
    expect(mocks.play).toHaveBeenCalledOnce();
  });

  it('closes the socket, microphone and player when switching away, and ignores late configuration', () => {
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    hook.unmount();
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.clear).toHaveBeenCalledOnce();
    act(() => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it('waits for the microphone before reporting Ready and only starts it once', async () => {
    let ready!: (started: boolean) => void;
    mocks.start.mockReturnValue(new Promise<boolean>(resolve => { ready = resolve; }));
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onOpen());
    act(() => {
      mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' }));
      mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' }));
    });

    expect(hook.result.current.connectionStatus).toBe('Configuring');
    expect(mocks.start).toHaveBeenCalledOnce();
    await act(async () => ready(true));
    expect(hook.result.current.connectionStatus).toBe('Ready');
  });

  it('releases a microphone that finishes initializing after navigation', async () => {
    let ready!: () => void;
    mocks.start.mockReturnValue(new Promise<void>(resolve => { ready = resolve; }));
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    hook.unmount();
    await act(async () => ready());
    expect(mocks.stop).toHaveBeenCalledTimes(2);
  });
  it('releases the microphone and stops playback when the provider terminates an active session', () => {
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'error', data: { code: 'provider_closed', message: 'Provider disconnected' } })));
    expect(hook.result.current.connectionStatus).toBe('Error');
    expect(hook.result.current.sessionError).toBe('Provider disconnected');
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.clear).toHaveBeenCalledOnce();
    act(() => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('ignores a late microphone failure from a stopped session after a new session starts', async () => {
    let complete!: (started: boolean) => void;
    mocks.start.mockReturnValueOnce(new Promise<boolean>(resolve => { complete = resolve; }));
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    act(() => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    act(() => hook.result.current.endSession());
    act(() => hook.result.current.startSession());
    await act(async () => complete(false));
    expect(hook.result.current.connectionStatus).toBe('Connecting');
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it('closes an active session when microphone processing stops during capture', async () => {
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    await act(async () => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    expect(hook.result.current.connectionStatus).toBe('Ready');

    act(() => mocks.audio.onCaptureError?.(new Error('Microphone audio processing failed.')));
    expect(hook.result.current.connectionStatus).toBe('Error');
    expect(hook.result.current.sessionError).toContain('Microphone audio processing failed');
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it('closes the provider session when microphone access fails', async () => {
    mocks.start.mockResolvedValue(false);
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    await act(async () => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    expect(hook.result.current.connectionStatus).toBe('Error');
    expect(hook.result.current.sessionError).toContain('microphone');
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it('does not restart capture from a configuration arriving after Stop', () => {
    const hook = renderHook(() => useRealtimeTranslation({ backendUrl: 'ws://localhost', targetLanguage: 'es' }));
    act(() => hook.result.current.startSession());
    act(() => hook.result.current.endSession());
    act(() => mocks.callbacks.onTextMessage(JSON.stringify({ type: 'realtime.translation.configured' })));
    expect(mocks.start).not.toHaveBeenCalled();
  });
});
