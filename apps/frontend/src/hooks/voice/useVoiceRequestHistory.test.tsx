import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceRequestHistory } from './useVoiceRequestHistory';
const api = vi.hoisted(() => ({ listVoiceSessions: vi.fn(), getVoiceSession: vi.fn() }));
vi.mock('../useServices', () => ({ useServices: () => ({ realtimeService: api }) }));

describe('Conversation clarification recovery', () => {
  beforeEach(() => vi.clearAllMocks());
  it('discovers an addressed question even when a call produced no captions', async () => {
    api.listVoiceSessions.mockResolvedValueOnce({ sessions: [], nextCursor: 'older' })
      .mockResolvedValueOnce({ sessions: [{ sessionId: 'silent', conversationId: 'no-captions' }] });
    api.getVoiceSession.mockResolvedValue({ session: { conversationId: 'no-captions' }, pendingRequests: [{
      id: 'request', revision: 1, state: 'awaiting_clarification', summary: 'Weather', question: { id: 'question', text: 'Which state?' },
    }] });
    const { result, unmount } = renderHook(() => useVoiceRequestHistory('no-captions', []));
    await waitFor(() => expect(result.current.requests).toHaveLength(1));
    expect(api.listVoiceSessions.mock.calls[1][1]).toBe('older');
    expect(result.current.requests[0].request.question?.text).toBe('Which state?'); unmount();
  });
  it('rejects a response for a different conversation', async () => {
    api.listVoiceSessions.mockResolvedValue({ sessions: [{ sessionId: 'foreign', conversationId: 'other' }] });
    const { result, unmount } = renderHook(() => useVoiceRequestHistory('owned', []));
    await waitFor(() => expect(api.listVoiceSessions).toHaveBeenCalled());
    expect(api.getVoiceSession).not.toHaveBeenCalled(); expect(result.current.requests).toHaveLength(0); unmount();
  });
});
