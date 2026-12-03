import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VoicePendingRequestCard, VoicePendingRequests } from './VoicePendingRequests';

const api = vi.hoisted(() => ({ answerVoiceRequest: vi.fn(), cancelVoiceRequest: vi.fn(), getVoiceSession: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ realtimeService: api }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
const request = { id: 'request', revision: 1, state: 'awaiting_clarification' as const,
  summary: 'Weather for Monroe', question: { id: 'question', text: 'Which state?' } };

describe('Pending Live requests', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
  it('renders clarification inline and keeps unfinished narration out of the UI', () => {
    const { rerender } = render(<VoicePendingRequestCard sessionId="session" request={{ ...request, state: 'collecting', question: undefined }} changed={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<VoicePendingRequestCard sessionId="session" request={request} changed={vi.fn()} />);
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Request pending')).toBeNull();
  });
  it('restores questions from an ended call without creating a Run or reconnecting', async () => {
    api.getVoiceSession.mockResolvedValue({ pendingRequests: [request] });
    render(<VoicePendingRequests sessionId="ended-session" />);
    await screen.findByLabelText('Which state?');
    expect(screen.getByLabelText('Which state?')).toBeInTheDocument();
    expect(api.answerVoiceRequest).not.toHaveBeenCalled();
    expect(screen.queryByText('Working…')).not.toBeInTheDocument();
  });
  it('reuses an uncertain answer command after remount instead of sending a second decision', async () => {
    api.answerVoiceRequest.mockRejectedValueOnce(new Error('lost response'))
      .mockResolvedValueOnce({ status: 'accepted', request: { ...request, revision: 2 } });
    const changed = vi.fn();
    const first = render(<VoicePendingRequestCard sessionId="session" request={request} changed={changed} />);
    fireEvent.change(screen.getByLabelText('Which state?'), { target: { value: 'Michigan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await screen.findByRole('alert'); const command = api.answerVoiceRequest.mock.calls[0][2]; first.unmount();
    render(<VoicePendingRequestCard sessionId="session" request={request} changed={changed} />);
    expect(screen.getByLabelText('Which state?')).toHaveValue('Michigan');
    fireEvent.click(screen.getByRole('button', { name: 'Retry answer' }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(api.answerVoiceRequest.mock.calls[1][2]).toEqual(command);
    expect(screen.getByRole('button', { name: 'Answer received' })).toBeDisabled();
    expect(api.cancelVoiceRequest).not.toHaveBeenCalled();
  });
  it('keeps multiple requests individually addressable and does not show fictitious Run details', async () => {
    api.getVoiceSession.mockResolvedValue({ pendingRequests: [request, { ...request, id: 'second', summary: 'Another request' }] });
    render(<VoicePendingRequests sessionId="session" />);
    await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    expect(screen.queryByText('get_current_weather')).toBeNull();
  });
  it('removes a resolved conversational fragment while preserving another pending question', async () => {
    api.getVoiceSession.mockResolvedValue({ pendingRequests: [
      { ...request, state: 'resolved', question: undefined },
      { ...request, id: 'second', summary: 'Another request' },
    ] });
    render(<VoicePendingRequests sessionId="session" />);
    await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(1));
    expect(screen.queryByText('Weather for Monroe')).toBeNull();
    expect(screen.queryByText('Working…')).toBeNull();
  });
});
