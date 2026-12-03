import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceConversationHistory } from './VoiceConversationHistory';

const api = vi.hoisted(() => ({ listVoiceSessions: vi.fn(), getVoiceSession: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ realtimeService: api }) }));
vi.mock('./VoiceSessionRecordings', () => ({ VoiceSessionRecordings: ({ sessionId }: { sessionId: string }) => <div>Recordings {sessionId}</div> }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
const call = (id: string) => ({ sessionId: id, conversationId: 'chat', startedAt: 1000, status: 'closed' });

describe('Conversation call history', () => {
  beforeEach(() => { vi.clearAllMocks(); api.getVoiceSession.mockResolvedValue({ pendingRequests: [] }); });
  it('discovers a call with no captions and loads older pages without duplicate sessions', async () => {
    api.listVoiceSessions.mockResolvedValueOnce({ sessions: [call('silent')], nextCursor: 'silent' })
      .mockResolvedValueOnce({ sessions: [call('silent'), call('older')] });
    render(<VoiceConversationHistory conversationId="chat" fallbackSessionIds={[]} />);
    expect(api.listVoiceSessions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Call recordings' }));
    await waitFor(() => expect(screen.getByText('Older calls')).toBeInTheDocument());
    expect(screen.getByText('Recordings silent')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Older calls'));
    await waitFor(() => expect(screen.getAllByRole('option', { name: /closed/ })).toHaveLength(2));
    expect(api.listVoiceSessions.mock.calls[1][1]).toBe('silent');
  });
  it('aborts pending history when navigation unmounts the conversation and rejects foreign rows', async () => {
    let resolve!: (value: unknown) => void;
    api.listVoiceSessions.mockReturnValue(new Promise(done => { resolve = done; }));
    const view = render(<VoiceConversationHistory conversationId="chat" fallbackSessionIds={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Call recordings' }));
    const signal = api.listVoiceSessions.mock.calls[0][2];
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => { resolve({ sessions: [call('late')] }); });
    api.listVoiceSessions.mockResolvedValue({ sessions: [{ ...call('foreign'), conversationId: 'other' }] });
    render(<VoiceConversationHistory conversationId="chat" fallbackSessionIds={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Call recordings' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByRole('option', { name: /closed/ })).toBeNull();
  });
});
