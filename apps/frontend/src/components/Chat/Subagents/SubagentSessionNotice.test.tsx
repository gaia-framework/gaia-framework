import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentSessionNotice } from './SubagentSessionNotice';
import { SUBAGENT_AUTHENTICATION_RETRY_EVENT } from '../../../utils/authenticationRequired';

const { synchronizeBrowserSession } = vi.hoisted(() => ({ synchronizeBrowserSession: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ authService: { synchronizeBrowserSession } }) }));

describe('SubagentSessionNotice', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('waits for the current browser session before retrying reads or notifying listeners', async () => {
    let complete!: () => void;
    synchronizeBrowserSession.mockReturnValue(new Promise<void>(resolve => { complete = resolve; }));
    const onRetry = vi.fn();
    const listener = vi.fn();
    window.addEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, listener);
    const view = render(<SubagentSessionNotice conversationId="conversation" onRetry={onRetry} />);
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
      expect(synchronizeBrowserSession).toHaveBeenCalledOnce();
      expect(onRetry).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Retry connection' })).toBeDisabled();

      await act(async () => { complete(); });

      expect(onRetry).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledOnce();
      expect(listener.mock.calls[0][0].detail).toBe('conversation');
      expect(screen.getByRole('button', { name: 'Retry connection' })).toBeEnabled();
    } finally {
      view.unmount();
      window.removeEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, listener);
    }
  });

  it('keeps one sign-in notice and does not retry protected work when synchronization fails', async () => {
    synchronizeBrowserSession.mockRejectedValue(new Error('Session unavailable'));
    const onRetry = vi.fn();
    const listener = vi.fn();
    window.addEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, listener);
    try {
      render(<SubagentSessionNotice conversationId="conversation" onRetry={onRetry} />);
      await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }));

      expect(await screen.findByText('Access is still unavailable. Finish signing in, then retry.')).toBeVisible();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(onRetry).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Retry connection' })).toBeEnabled();

      synchronizeBrowserSession.mockResolvedValue(undefined);
      await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
      await waitFor(() => expect(onRetry).toHaveBeenCalledOnce());
      expect(screen.queryByText('Access is still unavailable. Finish signing in, then retry.')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener(SUBAGENT_AUTHENTICATION_RETRY_EVENT, listener);
    }
  });
});
