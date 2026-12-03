import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RunDto } from '@gaia-framework/browser-sdk';
import { SubagentAssignmentIndex } from './SubagentAssignmentIndex';

const cases: Array<{ status: RunDto['status']; statusDetail?: string; label: string; tone: string }> = [
  { status: 'completed', label: 'Completed', tone: 'success' },
  { status: 'failed', label: 'Failed', tone: 'danger' },
  { status: 'cancelled', label: 'Cancelled', tone: 'neutral' },
  { status: 'queued', label: 'Queued', tone: 'neutral' },
  { status: 'running', label: 'Running', tone: 'info' },
  { status: 'queued', statusDetail: 'queued_backpressure', label: 'Queued backpressure', tone: 'neutral' },
  { status: 'queued', statusDetail: 'queued_subagent', label: 'Queued subagent', tone: 'neutral' },
  { status: 'running', statusDetail: 'waiting_for_subagents', label: 'Waiting for subagents', tone: 'info' },
  { status: 'running', statusDetail: 'waiting_for_workspace', label: 'Waiting for workspace', tone: 'info' },
  { status: 'running', statusDetail: 'waiting_for_approval', label: 'Waiting for approval', tone: 'warning' },
  { status: 'running', statusDetail: 'waiting_for_voice_context', label: 'Waiting for voice context', tone: 'warning' },
  { status: 'running', statusDetail: 'waiting_for_recovery', label: 'Waiting for recovery', tone: 'warning' },
  { status: 'running', statusDetail: 'waiting_for_budget', label: 'Waiting for budget', tone: 'warning' },
  { status: 'running', statusDetail: 'cancelling', label: 'Cancelling', tone: 'warning' },
  { status: 'running', statusDetail: 'future_status', label: 'Future status', tone: 'neutral' },
];

describe('assignment card status pills', () => {
  it.each(cases)('keeps the $label label and its appropriate tone', ({ status, statusDetail, label, tone }) => {
    render(<SubagentAssignmentIndex runs={[{ id: 'assignment', conversationId: 'child', status, statusDetail }]} messages={[]} onSelect={() => {}} />);
    expect(screen.getByText(label, { selector: '.subagent-assignment-status' })).toHaveClass(`subagent-assignment-status--${tone}`);
    expect(screen.getByRole('button')).toHaveAccessibleName(new RegExp(label));
  });

  it.each(cases.filter(item => ['completed', 'failed', 'cancelled'].includes(item.status)))('does not color $label as a stale approval wait', ({ status, label, tone }) => {
    render(<SubagentAssignmentIndex runs={[{ id: 'assignment', conversationId: 'child', status, statusDetail: 'waiting_for_approval' }]} messages={[]} onSelect={() => {}} />);
    expect(screen.getByText(label, { selector: '.subagent-assignment-status' })).toHaveClass(`subagent-assignment-status--${tone}`);
    expect(screen.queryByText('Waiting for approval')).not.toBeInTheDocument();
  });
});
