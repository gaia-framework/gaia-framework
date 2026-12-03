import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RunExecutionRecoveryNotice } from './RunExecutionRecoveryNotice';

describe('RunExecutionRecoveryNotice', () => {
  it('explains an explicit budget pause without losing work or offering an automatic increase', () => {
    render(<RunExecutionRecoveryNotice run={{ id: 'run', conversationId: 'chat', status: 'running',
      statusDetail: 'waiting_for_budget', errorMessage: 'private provider response' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Run paused for budget');
    expect(screen.getByRole('status')).toHaveTextContent('Saved work is retained');
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting does not increase its budget');
    expect(screen.queryByText('private provider response')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  for (const code of ['run_recovery_required', 'workspace_command_recovery_required', 'context_management_failed', 'run_continuation_unavailable', 'unknown']) {
    it(`shows a deterministic ${code} explanation without provider text or a resume action`, () => {
      render(<RunExecutionRecoveryNotice run={{ id: 'run', conversationId: 'chat', status: 'running',
        statusDetail: 'waiting_for_recovery', errorCode: code, errorMessage: 'secret provider body' }} />);
      expect(screen.getByRole('status')).toHaveTextContent('Run paused for recovery');
      expect(screen.getByRole('status')).toHaveTextContent(/recorded work/i);
      expect(screen.queryByText('secret provider body')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
      if (code === 'run_continuation_unavailable') expect(screen.getByRole('status')).toHaveTextContent('cannot safely resume');
      if (code === 'workspace_command_recovery_required') expect(screen.getByRole('status')).toHaveTextContent('executor journal');
    });
  }

  it('does not describe a terminal or ordinary running Run as paused', () => {
    const { rerender } = render(<RunExecutionRecoveryNotice run={{ id: 'run', conversationId: 'chat', status: 'running' }} />);
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<RunExecutionRecoveryNotice run={{ id: 'run', conversationId: 'chat', status: 'failed', statusDetail: 'waiting_for_recovery' }} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
