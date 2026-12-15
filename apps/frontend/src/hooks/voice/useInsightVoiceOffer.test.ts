import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInsightVoiceOffer } from './useInsightVoiceOffer';

const announcement = 'There is a time-sensitive item in your Insights. Would you like to review it?';
const speak = vi.fn();
const cancel = vi.fn();
const isIdle = vi.fn(() => true);
const voice = vi.fn(async () => ({ announcement }));
const session = {
  available: true,
  service: { voice },
  sessionId: 'live',
  conversationId: 'call',
  last: { id: 'entry', speaker: 'assistant', revision: 1, sessionId: 'live', partial: false } as const,
  isIdle,
};
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('private voice offers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.stubGlobal('speechSynthesis', { speak, cancel, speaking: false, pending: false });
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      constructor(public text: string) {}
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('requests a generic review offer when synthesis only supports remote voices', async () => {
    const onOffer = vi.fn();
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [{ localService: false }] });
    renderHook(() => useInsightVoiceOffer({ ...session, onOffer }));
    await advance(6_000);
    expect(voice).toHaveBeenCalledExactlyOnceWith({ sessionId: 'live', conversationId: 'call' }, expect.anything());
    expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: announcement }));
    expect(onOffer).not.toHaveBeenCalled();
  });

  it('offers contextual playback only after a local prompt finishes', async () => {
    const onOffer = vi.fn();
    const local = { localService: true, lang: 'en-US' };
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [local] });
    const prompt = 'I have a short briefing for you. Would you like to hear it?';
    const response = { announcement: prompt, offerId: 'private', count: 2 };
    voice.mockResolvedValueOnce(response);
    renderHook(() => useInsightVoiceOffer({ ...session, onOffer }));
    await advance(6_000);
    expect(voice).toHaveBeenCalledExactlyOnceWith(
      { sessionId: 'live', conversationId: 'call', briefing: true },
      expect.anything(),
    );
    expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: prompt, voice: local }));
    expect(onOffer).not.toHaveBeenCalled();
    speak.mock.calls[0][0].onend();
    expect(onOffer).toHaveBeenCalledWith({ offerId: 'private', count: 2, expires: expect.any(Number) });
  });

  it('waits for a silent turn and cancels when speech resumes', async () => {
    const { result } = renderHook(() => useInsightVoiceOffer(session));
    await advance(4_000);
    result.current(Uint8Array.of(255, 127));
    await advance(4_000);
    expect(voice).not.toHaveBeenCalled();
    await advance(1_200);
    expect(voice).toHaveBeenCalledWith({ sessionId: 'live', conversationId: 'call' }, expect.anything());
    expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: announcement }));
    result.current(Uint8Array.of(255, 127));
    expect(cancel).toHaveBeenCalledTimes(1);
    await advance(30_000);
    expect(voice).toHaveBeenCalledTimes(1);
  });

  it('does not speak untrusted text or an offer after a session change', async () => {
    voice.mockResolvedValueOnce({ announcement: 'Unverified content' });
    const { unmount } = renderHook(() => useInsightVoiceOffer(session));
    await advance(6_000);
    expect(speak).not.toHaveBeenCalled();
    unmount();

    let resolve!: (result: { announcement: string }) => void;
    voice.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const { rerender } = renderHook((available: boolean) => useInsightVoiceOffer({ ...session, available }), { initialProps: true });
    await advance(6_000);
    rerender(false);
    resolve({ announcement });
    await advance(500);
    expect(speak).not.toHaveBeenCalled();
  });

  it('never requests playback on a caller turn, during playback, or in a background tab', async () => {
    type Props = Parameters<typeof useInsightVoiceOffer>[0];
    const { rerender } = renderHook((props: Props) => useInsightVoiceOffer(props), {
      initialProps: { ...session, last: { ...session.last, speaker: 'user' } } as Props,
    });
    await advance(7_000);
    isIdle.mockReturnValue(false);
    rerender(session);
    await advance(7_000);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    isIdle.mockReturnValue(true);
    await advance(7_000);
    expect(voice).not.toHaveBeenCalled();
  });
});
