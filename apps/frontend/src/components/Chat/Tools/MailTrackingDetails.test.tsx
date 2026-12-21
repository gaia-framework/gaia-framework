import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ToolApprovalMessage from './ToolApprovalMessage';
import { reviewableTools } from './toolApprovalPolicy';

const insightsService = vi.hoisted(() => ({ mailBriefings: vi.fn(), mailFollowUps: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ insightsService }) }));

const id = 'ea89d666-4c4a-41e7-a8dd-33374dea70d0';
const account = { provider: 'microsoft', providerAccountId: 'work', timeZone: 'America/New_York' };
const briefing = { ...account, localTime: '09:15', weekdaysOnly: true, lookbackHours: 12 };
const follow = { ...account, messageId: 'msg', version: 'v1', expectedEmail: 'sam@example.org', dueAt: '2030-01-01T15:00:00Z' };

function request(toolName: string, payload: Record<string, string | number | boolean | null>): PendingRunApproval {
  return {
    approvalRequestId: 'approval', checkpointId: 'point', createdAt: '2026-04-28T00:00:00.000Z',
    summary: 'Mail check', status: 'pending', completedToolCalls: [],
    gatedToolCalls: [{
      providerCallId: 'call', toolName, summary: 'Please confirm', approvalCategory: 'automation',
      toolArgumentsHash: 'abcd', requestedPayloadPreview: payload,
      displayArguments: { value: payload, redactions: [], collapsed: [] },
    }],
  };
}

function show(approval: PendingRunApproval) {
  render(<ToolApprovalMessage pendingApproval={approval} decisionInFlight={null} onApprovalDecision={vi.fn()} />);
}

describe('Mail tracking approvals', () => {
  it('shows the mailbox, schedule, time zone and unread count window', () => {
    show(request('schedule_mail_briefing', briefing));
    expect(screen.getByText('09:15 · America/New_York')).toBeVisible();
    expect(screen.getByText('Outlook · work')).toBeVisible();
    expect(screen.getByText('Weekdays')).toBeVisible();
    expect(screen.getByText('Last 12 hours')).toBeVisible();
    expect(screen.getByText('Approve')).toBeEnabled();
  });

  it('keeps the exact UTC instant and version visible for follow-ups', () => {
    show(request('track_mail_reply', follow));
    expect(screen.getByText(follow.dueAt)).toBeVisible();
    expect(screen.getByText(/America\/New_York/)).toBeVisible();
    expect(screen.getByText('sam@example.org')).toBeVisible();
    expect(screen.getByText('v1')).toBeVisible();
    expect(screen.getByText('Approve')).toBeEnabled();
  });

  it('requires agreement with the frozen request and accepts UTC minute precision', () => {
    const approval = request('track_mail_reply', { ...follow, dueAt: '2030-01-01T15:00Z' });
    const [call] = approval.gatedToolCalls;
    expect(reviewableTools(approval).canApprove).toBe(true);
    call.displayArguments = { value: follow, redactions: [], collapsed: [] };
    expect(reviewableTools(approval).canApprove).toBe(false);
    call.displayArguments = undefined;
    expect(reviewableTools(approval).canApprove).toBe(true);
    call.approvalCategory = 'other';
    expect(reviewableTools(approval).canApprove).toBe(false);
  });

  it('looks up only the matching schedule for a cancellation', async () => {
    insightsService.mailBriefings.mockResolvedValueOnce({ items: [{ ...briefing, id }] });
    show(request('cancel_mail_tracking', { id, type: 'briefing' }));
    expect(screen.getByText(id)).toBeVisible();
    expect(screen.getByText('Approve')).toBeDisabled();
    expect(await screen.findByText(/09:15.*America\/New_York/)).toBeVisible();
    expect(screen.getByText('Approve')).toBeEnabled();
    expect(insightsService.mailFollowUps).not.toHaveBeenCalled();
  });

  it('requires every schedule in a batch and permits rejecting a missing target', async () => {
    insightsService.mailBriefings.mockResolvedValueOnce({ items: [{ ...briefing, id }] });
    insightsService.mailFollowUps.mockResolvedValueOnce({ items: [] });
    const approval = request('cancel_mail_tracking', { id, type: 'briefing' });
    const second = request('cancel_mail_tracking', { id, type: 'followUp' }).gatedToolCalls[0];
    approval.gatedToolCalls.push({ ...second, providerCallId: 'second' });
    show(approval);
    expect(await screen.findByText(/09:15.*America\/New_York/)).toBeVisible();
    expect(await screen.findByText(/no longer available/)).toBeVisible();
    expect(screen.getByText('Approve')).toBeDisabled();
    expect(screen.getByText('Reject')).toBeEnabled();
  });

  it('rejects a partial schedule even when its ID matches', async () => {
    insightsService.mailBriefings.mockResolvedValueOnce({ items: [{ id, provider: 'google' }] });
    show(request('cancel_mail_tracking', { id, type: 'briefing' }));
    expect(await screen.findByText(/Couldn’t verify/)).toBeVisible();
    expect(screen.getByText('Approve')).toBeDisabled();
    expect(screen.getByText('Reject')).toBeEnabled();
  });

  it('does not carry a verified schedule into another approval for the same target', async () => {
    insightsService.mailFollowUps.mockResolvedValueOnce({ items: [{ ...follow, id }] }).mockRejectedValueOnce(new Error('offline'));
    const approval = request('cancel_mail_tracking', { id, type: 'followUp' });
    const content = (pendingApproval: PendingRunApproval) => <ToolApprovalMessage pendingApproval={pendingApproval}
      decisionInFlight={null} onApprovalDecision={vi.fn()} />;
    const view = render(content(approval));
    expect(await screen.findByText(/sam@example.org/)).toBeVisible();
    expect(screen.getByText('Approve')).toBeEnabled();
    view.rerender(content({ ...approval, approvalRequestId: 'replacement' }));
    expect(screen.getByText('Approve')).toBeDisabled();
    expect(await screen.findByText(/Couldn’t verify/)).toBeVisible();
    expect(screen.getByText('Approve')).toBeDisabled();
    expect(screen.getByText('Reject')).toBeEnabled();
  });

  it.each([
    ['schedule_mail_briefing', { ...briefing, weekdaysOnly: null }],
    ['schedule_mail_briefing', { ...briefing, extra: true }],
    ['track_mail_reply', { ...follow, timeZone: 'Invalid zone' }],
    ['track_mail_reply', { ...follow, version: '' }],
    ['track_mail_reply', { ...follow, dueAt: '2030-02-31T15:00:00Z' }],
    ['track_mail_reply', { ...follow, messageId: '..' }],
    ['track_mail_reply', { ...follow, expectedEmail: 'sam@' }],
    ['cancel_mail_tracking', { id, type: 'unknown' }],
  ] as const)('disables incomplete chat and voice approvals for %s', (name, payload) => {
    const approval = request(name, payload);
    show(approval);
    expect(reviewableTools(approval).canApprove).toBe(false);
    expect(screen.getByText('Approve')).toBeDisabled();
    expect(screen.getByText('Reject')).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('exact mail settings');
  });
});
