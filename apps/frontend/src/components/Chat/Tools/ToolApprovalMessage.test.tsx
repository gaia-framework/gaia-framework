import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import ToolApprovalMessage from './ToolApprovalMessage';

const approval: PendingRunApproval = {
  approvalRequestId: 'approval-1',
  checkpointId: 'checkpoint-1',
  summary: 'Approve 2 tool actions',
  status: 'pending' as const,
  createdAt: '2026-04-28T00:00:00.000Z',
  gatedToolCalls: [
    {
      providerCallId: 'call-1',
      toolName: 'send_email',
      toolArgumentsHash: '1234567890abcdef',
      summary: 'Send a message',
      approvalCategory: 'external_write',
      displayArguments: {
        value: { to: 'a@example.com', subject: 'Hello', accessToken: '[REDACTED]' },
        redactions: [{ path: '$.accessToken', reason: 'secret_field' }],
        collapsed: [],
      },
      requestedPayloadPreview: { to: 'a@example.com', subject: 'Hello', accessToken: '[REDACTED]' },
    },
    {
      providerCallId: 'call-2',
      toolName: 'create_ticket',
      toolArgumentsHash: 'abcdef1234567890',
      summary: 'Create support ticket',
      approvalCategory: 'ticket_write',
      displayArguments: {
        value: {
          priority: 'high',
          title: 'Broken login',
          requester: 'sam@example.com',
          environment: 'production',
          severity: 'urgent',
          content: 'Long ticket content',
          assignee: 'support-team',
        },
        redactions: [],
        collapsed: [{ path: '$.content', label: 'Ticket content', reason: 'tool_display_policy' }],
      },
      requestedPayloadPreview: { priority: 'high', content: 'Long ticket content' },
    },
  ],
  completedToolCalls: [
    {
      providerCallId: 'call-safe',
      toolName: 'approval_safe_context_lookup',
      executionStatus: 'succeeded' as const,
      displayArguments: {
        value: { topic: 'parallel context', accessToken: '[REDACTED]' },
        redactions: [{ path: '$.accessToken', reason: 'secret_field' }],
        collapsed: [],
      },
      requestedPayloadPreview: { topic: 'parallel context', accessToken: '[REDACTED]' },
      outputPreview: { topic: 'parallel context' },
    },
    {
      providerCallId: 'call-safe-failed',
      toolName: 'safe_lookup',
      executionStatus: 'failed' as const,
      displayArguments: {
        value: { query: 'lookup failure' },
        redactions: [],
        collapsed: [],
      },
      requestedPayloadPreview: { query: 'lookup failure' },
      errorPreview: 'Lookup failed',
    },
  ],
};

describe('ToolApprovalMessage', () => {
  const personalContent = 'I prefer concise answers.\nKeep <private> text literal.';
  const personalApproval: PendingRunApproval = {
    ...approval,
    completedToolCalls: [],
    gatedToolCalls: [{
      ...approval.gatedToolCalls[0],
      toolName: 'create_memory',
      approvalCategory: 'personal_memory',
      summary: 'Save this exact memory to Personal?',
      requestedPayloadPreview: { destination: 'personal', content: personalContent },
      displayArguments: { value: { content: 'Short display copy' }, redactions: [], collapsed: [] },
    }],
  };

  it('shows the exact Personal memory and destination before approval', () => {
    const decide = vi.fn();
    render(<ToolApprovalMessage pendingApproval={personalApproval} decisionInFlight={null} onApprovalDecision={decide} />);

    const preview = screen.getByRole('region', { name: 'Personal memory to save' });
    expect(preview).toHaveTextContent('Personal');
    expect(preview).toHaveTextContent('I prefer concise answers. Keep <private> text literal.');
    expect(preview.querySelector('private')).toBeNull();
    expect(screen.queryByText('Short display copy')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(decide).toHaveBeenCalledExactlyOnceWith('approve');
  });

  const invalidPersonalPreviews: Array<PendingRunApproval['gatedToolCalls'][number]['requestedPayloadPreview']> = [
    undefined, null, {}, { content: 'Fact', destination: 'current' }, { content: 'Fact' }, { content: '' }, { content: ' ' }, { content: 42 }, { content: 'Fact', projectId: 'other' },
  ];

  it.each(invalidPersonalPreviews)(
    'requires a complete exact Personal preview: %j', requestedPayloadPreview => {
      const decide = vi.fn();
      const pending = {
        ...personalApproval,
        gatedToolCalls: [{ ...personalApproval.gatedToolCalls[0], requestedPayloadPreview }],
      };
      render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={decide} />);

      expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

      expect(decide).toHaveBeenCalledExactlyOnceWith('reject');
    },
  );

  it.each(['redactions', 'collapsed'] as const)('blocks Personal approval when its preview has %s', field => {
    const call = personalApproval.gatedToolCalls[0];
    const pending = {
      ...personalApproval,
      gatedToolCalls: [{ ...call, displayArguments: {
        ...call.displayArguments!, [field]: [{ path: '$.content', reason: 'secret_field', label: 'Memory' }],
      } }],
    };
    render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  const frozenEmail = {
    providerAccountId: 'account', digest: 'a'.repeat(64),
    senderAccount: { providerAccountId: 'account', email: 'sender@example.test' },
    to: ['recipient@example.test'], cc: [], bcc: ['hidden@example.test'],
    subject: 'Frozen subject', body: 'The complete frozen body.', attachments: [],
  };

  it.each([
    undefined, null, [], {}, [null], [42], [{ toolName: '' }],
    [{ ...approval.gatedToolCalls[0], toolName: ' ' }],
    [{ ...approval.gatedToolCalls[0], toolName: ' gmail_send ' }],
    [{ ...approval.gatedToolCalls[0], providerCallId: '' }],
    [{ ...approval.gatedToolCalls[0], providerCallId: ' call-1 ' }],
    [approval.gatedToolCalls[0], approval.gatedToolCalls[0]],
    [approval.gatedToolCalls[0], null],
  ])('rejects malformed gated-call envelopes without hiding Reject: %j', gatedToolCalls => {
    const decide = vi.fn();
    const pending = { ...approval, completedToolCalls: [], gatedToolCalls } as unknown as PendingRunApproval;
    render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('action details are incomplete');
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(decide).toHaveBeenCalledExactlyOnceWith('reject');
  });

  it.each(['gmail_send', 'outlook_send'])('blocks a malformed frozen %s digest', toolName => {
    const decide = vi.fn();
    const pending: PendingRunApproval = {
      ...approval, completedToolCalls: [], gatedToolCalls: [{
        ...approval.gatedToolCalls[0], toolName,
        requestedPayloadPreview: { ...frozenEmail, digest: 'garbage' },
      }],
    };
    render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(decide).toHaveBeenCalledExactlyOnceWith('reject');
  });

  it.each(['gmail_send', 'outlook_send'])('requires the frozen %s preview even when display arguments look complete', toolName => {
    const decide = vi.fn();
    const pending: PendingRunApproval = {
      ...approval, completedToolCalls: [], gatedToolCalls: [{
        ...approval.gatedToolCalls[0], toolName, requestedPayloadPreview: undefined,
        displayArguments: { value: frozenEmail, redactions: [], collapsed: [] },
      }],
    };
    render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('preview is unavailable');
    expect(screen.queryByText(frozenEmail.body)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(decide).toHaveBeenCalledExactlyOnceWith('reject');
  });

  it.each(['gmail_send', 'outlook_send'])('renders and approves the exact frozen %s body rather than its shortened display copy', toolName => {
    const decide = vi.fn();
    const pending: PendingRunApproval = {
      ...approval, completedToolCalls: [], gatedToolCalls: [{
        ...approval.gatedToolCalls[0], toolName, requestedPayloadPreview: frozenEmail,
        displayArguments: { value: { ...frozenEmail, body: 'Short display copy' }, redactions: [], collapsed: [] },
      }],
    };
    render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByText(frozenEmail.body)).toBeInTheDocument();
    expect(screen.getByText('hidden@example.test')).toBeInTheDocument();
    expect(screen.queryByText('Short display copy')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(decide).toHaveBeenCalledExactlyOnceWith('approve');
  });

  it('keeps rejection available but prevents Gmail approval without a complete preview', () => {
    const onApprovalDecision = vi.fn();
    const incomplete: PendingRunApproval = {
      ...approval,
      gatedToolCalls: [{ ...approval.gatedToolCalls[0], toolName: 'gmail_send' }],
    };

    render(<ToolApprovalMessage pendingApproval={incomplete} decisionInFlight={null} onApprovalDecision={onApprovalDecision} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(onApprovalDecision).toHaveBeenCalledWith('reject');
  });

  it('renders approval summaries, completed context, and decision buttons', () => {
    const onApprovalDecision = vi.fn();

    render(
      <div className="App light">
        <ToolApprovalMessage
          pendingApproval={approval}
          decisionInFlight={null}
          onApprovalDecision={onApprovalDecision}
        />
      </div>,
    );

    expect(screen.getByText('Approve 2 tool actions')).toBeInTheDocument();
    expect(screen.getByText('send_email')).toBeInTheDocument();
    expect(screen.getByText('create_ticket')).toBeInTheDocument();
    expect(screen.getByText('Send a message')).toBeInTheDocument();
    expect(screen.getByText('Create support ticket')).toBeInTheDocument();
    expect(screen.queryByText('external write')).not.toBeInTheDocument();
    expect(screen.queryByText(/1234567890ab/)).not.toBeInTheDocument();
    expect(screen.queryByText(/abcdef123456/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/a@example.com/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\[REDACTED\]/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Arguments')).toHaveLength(4);
    expect(screen.getAllByText('1 redacted').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('1 collapsed')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Copy sanitized arguments as JSON' })).toHaveLength(4);
    expect(screen.getByText('Ticket content')).toBeInTheDocument();
    expect(screen.getByText('Show value')).toBeInTheDocument();
    expect(screen.getByText('Show 1 more')).toBeInTheDocument();
    expect(screen.getByText('Already completed').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText('send_email').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText('Already completed')).toBeInTheDocument();
    expect(screen.getByText('approval_safe_context_lookup')).toBeInTheDocument();
    expect(screen.getByText('safe_lookup')).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getAllByText(/parallel context/).length).toBeGreaterThan(0);
    expect(screen.getByText('Result preview')).toBeInTheDocument();
    expect(screen.getByText('Error preview')).toBeInTheDocument();
    expect(screen.getByText(/Lookup failed/)).toBeInTheDocument();
    expect(screen.getByText(/assistant will receive the stored error after your decision/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(onApprovalDecision).toHaveBeenNthCalledWith(1, 'reject');
  });

  it('disables decision buttons while a decision is in flight', () => {
    render(
      <div className="App light">
        <ToolApprovalMessage
          pendingApproval={approval}
          decisionInFlight="approve"
          onApprovalDecision={vi.fn()}
        />
      </div>,
    );

    expect(screen.getByRole('button', { name: 'Approving...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  });

  it('keeps the single gated tool expanded by default', () => {
    const singleApproval: PendingRunApproval = {
      ...approval,
      summary: 'Approve 1 tool action',
      gatedToolCalls: [approval.gatedToolCalls[0]],
      completedToolCalls: [],
    };

    render(
      <div className="App light">
        <ToolApprovalMessage
          pendingApproval={singleApproval}
          decisionInFlight={null}
          onApprovalDecision={vi.fn()}
        />
      </div>,
    );

    expect(screen.getByText('send_email').closest('details')).toHaveAttribute('open');
    expect(screen.getByText('Arguments')).toBeInTheDocument();
  });

  it('collapses gated tool detail rows for large approval batches', () => {
    const largeBatchApproval: PendingRunApproval = {
      ...approval,
      summary: 'Approve 4 tool actions',
      gatedToolCalls: Array.from({ length: 4 }, (_, index) => ({
        providerCallId: `call-large-${index}`,
        toolName: `tool_${index}`,
        toolArgumentsHash: `hash-${index}`,
        summary: `Run tool ${index}`,
        displayArguments: {
          value: { target: `target-${index}`, count: index },
          redactions: [],
          collapsed: [],
        },
      })),
    };

    render(
      <div className="App light">
        <ToolApprovalMessage
          pendingApproval={largeBatchApproval}
          decisionInFlight={null}
          onApprovalDecision={vi.fn()}
        />
      </div>,
    );

    const firstToolSummary = screen.getByText('tool_0').closest('details');

    expect(firstToolSummary).toBeInTheDocument();
    expect(firstToolSummary).not.toHaveAttribute('open');
    expect(screen.getAllByText('Run tool 0').length).toBeGreaterThan(0);
  });
});
