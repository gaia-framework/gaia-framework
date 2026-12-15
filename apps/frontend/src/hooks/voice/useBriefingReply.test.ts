import { createElement, type ReactNode } from 'react';
import { UserEventsContext, type UserEventsContextValue } from '../../contexts/UserEventsContext';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { useBriefingReply } from './useBriefingReply';

const voice = vi.fn(async () => ({ announcement: null, briefing: 'A verified update.' }));
const speech = vi.fn();
const cancel = vi.fn();
const local = { localService: true, lang: 'en-US' };
const remote = { localService: false, lang: 'en-US', default: true };
const getVoices = vi.fn(() => [remote, { localService: true, lang: 'en-GB' }, local]);
const idle = vi.fn(() => true);
const session = {
  service: { voice },
  sessionId: 'test',
  conversationId: 'chat',
  isIdle: idle,
  available: true,
};
const caller = { sessionId: 'test', speaker: 'user', id: 'caller', text: 'Yeah, go ahead.' } as const;
const boundary = { sessionId: 'test', speaker: 'assistant', id: 'agent', text: 'Sure.' } as const;
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
function setup() {
  const hook = renderHook((available: boolean) => useBriefingReply({ ...session, available }), {
    initialProps: true,
  });
  act(() => hook.result.current.offer({ offerId: 'ticket', count: 1, expires: Date.now() + 60000 }));
  return hook;
}
describe('private spoken replies', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.stubGlobal('speechSynthesis', { speak: speech, cancel, speaking: false, pending: false, getVoices });
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        constructor(public text: string) {}
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it('pins a matching on-device voice instead of using a remote default', async () => {
    const { result } = setup();
    await act(() => result.current.answer('accept'));
    expect(speech).toHaveBeenCalledWith(expect.objectContaining({ voice: local, lang: local.lang }));
  });
  it('keeps the briefing on the server without an on-device voice', async () => {
    const { result } = setup();
    getVoices.mockReturnValueOnce([remote]);
    await act(() => result.current.answer('accept'));
    expect(voice).not.toHaveBeenCalled();
    expect(speech).not.toHaveBeenCalled();
  });
  it('does not fall back to remote speech if local voices disappear during acceptance', async () => {
    const { result } = setup();
    getVoices.mockReturnValueOnce([local]).mockReturnValueOnce([remote]);
    await act(() => result.current.answer('accept'));
    expect(voice).toHaveBeenCalledOnce();
    expect(speech).not.toHaveBeenCalled();
  });
  it('never treats agreement with an intervening assistant question as permission', async () => {
    const { result } = setup();
    act(() => {
      result.current.caption({ ...boundary, id: 'other', text: 'Should I continue?' }, true, true);
      result.current.input();
      result.current.caption(caller, true, true);
      result.current.caption(boundary, true, true);
    });
    await advance(3000);
    expect(voice).not.toHaveBeenCalled();
    expect(speech).not.toHaveBeenCalled();
  });
  it('requires new mic activity, a complete caller request and a quiet turn boundary', async () => {
    const { result } = setup();
    act(() => {
      result.current.input();
      result.current.caption(caller, true, true);
    });
    await advance(3000);
    expect(voice).not.toHaveBeenCalled();
    act(() => result.current.caption(boundary, true, true));
    await advance(1800);
    expect(speech).not.toHaveBeenCalled();
    await advance(500);
    expect(voice).toHaveBeenCalledExactlyOnceWith(
      { conversationId: 'chat', sessionId: 'test', offerId: 'ticket', answer: 'accept' },
      expect.anything(),
    );
    expect(speech).toHaveBeenCalledOnce();
    await advance(60000);
    expect(cancel).not.toHaveBeenCalled();
    act(() => result.current.input());
    expect(cancel).toHaveBeenCalledOnce();
  });
  it.each(['partial', 'replay', 'no mic', 'correction', 'secondary speech', 'unavailable'])(
    'withholds private playback on %s',
    async (reason) => {
      const { result, rerender } = setup();
      act(() => {
        if (reason !== 'no mic') result.current.input();
        result.current.caption(
          { ...caller, text: reason === 'partial' ? 'Yes' : caller.text },
          true,
          reason !== 'replay',
        );
        result.current.caption(boundary, true, true);
        if (reason === 'correction')
          result.current.caption({ ...caller, text: 'Do not read it.' }, false, true);
        if (reason === 'secondary speech') result.current.input();
      });
      if (reason === 'unavailable') rerender(false);
      await advance(5000);
      expect(voice).not.toHaveBeenCalled();
      expect(speech).not.toHaveBeenCalled();
    },
  );
  it('settles from the final caller fragment even when captions from the two speakers interleave', async () => {
    const { result } = setup();
    act(() => {
      result.current.input();
      result.current.caption({ ...caller, text: ' Read my' }, true, true);
      result.current.caption({ ...boundary, text: ' Okay.' }, true, true);
    });
    await advance(1350);
    act(() => result.current.caption({ ...caller, text: ' Read my briefing.' }, false, true));
    await advance(1350);
    expect(voice).not.toHaveBeenCalled();
    await advance(1100);
    expect(speech).toHaveBeenCalledOnce();
  });
  it.each([
    'separate entry',
    'withdrawn',
    'replacement',
    'replayed',
    'additional mic',
    'second answer',
    'old answer',
  ])('rejects interleaved %s', async (reason) => {
    const { result } = setup();
    act(() => {
      result.current.input();
      result.current.caption(
        { ...caller, text: reason === 'replacement' ? 'Do not read' : 'Read my' },
        true,
        true,
      );
      result.current.caption(boundary, reason !== 'old answer', true);
      if (reason === 'second answer') result.current.caption({ ...boundary, id: 'second' }, true, true);
      if (reason === 'additional mic') result.current.input();
      result.current.caption(
        { ...caller, id: reason === 'separate entry' ? 'another' : caller.id, text: 'Read my briefing.' },
        reason === 'separate entry',
        reason !== 'replayed',
      );
      if (reason === 'withdrawn')
        result.current.caption({ ...caller, text: 'Read my briefing. Wait!' }, false, true);
    });
    await advance(5000);
    expect(voice).not.toHaveBeenCalled();
    expect(speech).not.toHaveBeenCalled();
  });
  it.each(['preferences', 'withdrawal'] as const)(
    'interrupts playback on a remote %s change',
    async (reason) => {
      const subscribe = vi.fn<UserEventsContextValue['subscribe']>(() => vi.fn());
      const value = { subscribe, setHydrationCursor: vi.fn() };
      const { result } = renderHook(() => useBriefingReply(session), {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(UserEventsContext.Provider, { value }, children),
      });
      act(() => result.current.offer({ offerId: 'ticket', count: 1, expires: Date.now() + 60000 }));
      await act(() => result.current.answer('accept'));
      expect(speech).toHaveBeenCalledOnce();
      const listener = subscribe.mock.calls[0][0];
      const event = {
        id: 'event',
        userId: 'owner',
        sequence: 1,
        family: 'insight',
        type: 'insight.changed',
        aggregateType: 'insight',
        aggregateId: 'item',
        payloadVersion: 1,
        occurredAt: '',
        createdAt: '',
      } as const;
      await act(async () => listener({ ...event, payload: { reason: 'items' } }, { replayed: false }));
      expect(cancel).not.toHaveBeenCalled();
      await act(async () => listener({ ...event, payload: { reason } }, { replayed: false }));
      expect(cancel).toHaveBeenCalledOnce();
    },
  );

  it('expires an unanswered prompt', async () => {
    const { result } = setup();
    await advance(60200);
    expect(result.current.pending).toBeUndefined();
    await act(() => result.current.answer('accept'));
    expect(voice).not.toHaveBeenCalled();
  });
});
