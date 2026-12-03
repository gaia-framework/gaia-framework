import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import ToolApprovalMessage from './Tools/ToolApprovalMessage';

const preview = {
  provider: 'google',
  providerAccountId: 'account',
  accountEmail: 'calendar@example.test',
  calendarId: 'calendar',
  calendarName: 'Synthetic test calendar',
  operation: 'update',
  eventId: 'event',
  expectedVersion: 'etag',
  digest: 'a'.repeat(64),
  occurrenceScope: 'occurrence',
  sendUpdates: 'all',
  before: {
    id: 'event',
    calendarId: 'calendar',
    version: 'etag',
    title: 'Before',
    recurringEventId: 'series',
    attendees: [],
    start: { dateTime: '2026-11-01T01:00:00-04:00', timeZone: 'America/New_York' },
    end: { dateTime: '2026-11-01T04:00:00-05:00', timeZone: 'America/New_York' }
  },
  changes: {
    summary: 'After',
    start: { dateTime: '2026-11-01T02:00:00-05:00', timeZone: 'America/New_York' },
    attendees: [{ email: 'invitee@example.test' }]
  },
};

function approval(
  value: unknown,
  toolName = 'google_calendar_update',
  redactions: { path: string; reason: 'secret_field' }[] = []
): PendingRunApproval {
  return {
    approvalRequestId: 'approval',
    checkpointId: 'checkpoint',
    summary: 'Change this event?',
    status: 'pending',
    createdAt: '2026-10-23T00:00:00Z',
    gatedToolCalls: [{
      providerCallId: 'call',
      toolName,
      toolArgumentsHash: 'hash',
      summary: 'Calendar change',
      requestedPayloadPreview: value as PendingRunApproval['gatedToolCalls'][number]['requestedPayloadPreview'],
      displayArguments: {
        value: value as NonNullable<PendingRunApproval['gatedToolCalls'][number]['displayArguments']>['value'],
        redactions,
        collapsed: []
      },
    }],
  };
}

describe('calendar approval previews', () => {
  it.each(['google_calendar_update', 'microsoft_calendar_update'])('rejects a display-only %s preview', toolName => {
    const pending = approval({ ...preview, provider: toolName.startsWith('microsoft') ? 'microsoft' : 'google' }, toolName);
    pending.gatedToolCalls[0].requestedPayloadPreview = undefined;
    const decide = vi.fn();
    render(<ToolApprovalMessage pendingApproval={pending} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(decide).toHaveBeenCalledExactlyOnceWith('reject');
  });

  it('retains a provider timezone separately from the exact UTC instant', () => {
    const value = {
      ...preview,
      provider: 'microsoft',
      before: {
        ...preview.before,
        start: { dateTime: '2026-11-01T05:00:00Z', timeZone: 'UTC', originalTimeZone: 'Eastern Standard Time' },
      },
    };
    render(<ToolApprovalMessage pendingApproval={approval(value, 'microsoft_calendar_update')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByText(/Exact timestamp: 2026-11-01T05:00:00Z/)).toBeInTheDocument();
    expect(screen.getByText(/Original provider time zone: Eastern Standard Time/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it.each(['google_calendar_update', 'microsoft_calendar_update'])('shows the full frozen change and allows one explicit decision for %s', toolName => {
    const decide = vi.fn();
    render(<ToolApprovalMessage pendingApproval={approval({ ...preview, provider: toolName.startsWith('microsoft') ? 'microsoft' : 'google' }, toolName)} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByText('calendar@example.test')).toBeInTheDocument();
    expect(screen.getByText('account')).toBeInTheDocument();
    expect(screen.getByText('Synthetic test calendar')).toBeInTheDocument();
    expect(screen.getByText('This occurrence only')).toBeInTheDocument();
    expect(screen.getByText('Notify affected attendees')).toBeInTheDocument();
    expect(screen.getByText(/2026-11-01T01:00:00-04:00/)).toBeInTheDocument();
    expect(screen.getByText(/2026-11-01T02:00:00-05:00/)).toBeInTheDocument();
    expect(screen.getByText(/November 1, 2026 at 02:00:00 \(UTC-05:00; America\/New_York\)/)).toBeInTheDocument();
    expect(screen.getByText('Provider account ID')).toBeInTheDocument();
    expect(screen.getByText(/invitee@example.test/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(decide).toHaveBeenCalledOnce();
    expect(decide).toHaveBeenCalledWith('approve');
  });

  it.each(['accountEmail', 'calendarName', 'expectedVersion', 'before', 'changes'])('blocks incomplete %s but leaves rejection available', field => {
    const decide = vi.fn();
    render(<ToolApprovalMessage pendingApproval={approval({ ...preview, [field]: undefined })} decisionInFlight={null} onApprovalDecision={decide} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(decide).toHaveBeenCalledWith('reject');
  });

  it('does not approve a redacted calendar preview', () => {
    render(<ToolApprovalMessage pendingApproval={approval(preview, 'google_calendar_update', [{ path: '$.changes.description', reason: 'secret_field' }])} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('does not approve an incomplete Outlook send preview', () => {
    render(<ToolApprovalMessage pendingApproval={approval({ subject: 'Incomplete' }, 'outlook_send')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  it.each([
    [{ ...preview, provider: 'microsoft' }, 'google_calendar_update'],
    [{ ...preview, operation: 'cancel' }, 'google_calendar_update'],
    [{ ...preview, before: { ...preview.before, id: 'different-event' } }, 'google_calendar_update'],
    [{ ...preview, before: { ...preview.before, version: 'different-version' } }, 'google_calendar_update'],
    [{ ...preview, before: { ...preview.before, truncatedFields: ['description'] } }, 'google_calendar_update'],
    [{ ...preview, changes: { summary: 'After', attendees: [{}] } }, 'google_calendar_update'],
  ] as const)('blocks mismatched identity, operation or incomplete nested fields', (value, toolName) => {
    render(<ToolApprovalMessage pendingApproval={approval(value, toolName)} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  it('blocks creation with missing event times and shows full supported reminder changes', () => {
    const create = {
      ...preview,
      operation: 'create',
      occurrenceScope: undefined,
      before: undefined,
      eventId: undefined,
      expectedVersion: undefined,
      changes: { summary: 'New event', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] } }
    };
    const { rerender } = render(<ToolApprovalMessage pendingApproval={approval(create, 'google_calendar_create')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    rerender(<ToolApprovalMessage pendingApproval={approval(
      { ...create, changes: { ...create.changes, start: preview.before.start, end: preview.before.end } },
      'google_calendar_create'
    )} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.getByText(/"method": "popup"/)).toBeInTheDocument();
    expect(screen.getByText(/"minutes": 15/)).toBeInTheDocument();
  });

  it('shows Microsoft reminder changes and blocks reminder fields belonging to the other provider', () => {
    const microsoft = {
      ...preview, provider: 'microsoft', changes: { isReminderOn: true, reminderMinutesBeforeStart: 30 },
      before: { ...preview.before, reminders: { isReminderOn: false, reminderMinutesBeforeStart: 15 } }
    };
    const { rerender } = render(<ToolApprovalMessage pendingApproval={approval(microsoft, 'microsoft_calendar_update')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.getByText('Reminder Minutes Before Start')).toBeInTheDocument();
    expect(screen.getByText(/"isReminderOn": false/)).toBeInTheDocument();
    rerender(<ToolApprovalMessage pendingApproval={approval({ ...microsoft, changes: { reminders: { useDefault: true } } }, 'microsoft_calendar_update')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('blocks collapsed calendar data and creation previews carrying occurrence-only scope', () => {
    const collapsed = approval(preview);
    collapsed.gatedToolCalls[0].displayArguments!.collapsed = [{ path: '$.changes.description', reason: 'tool_display_policy' }];
    const { rerender } = render(<ToolApprovalMessage pendingApproval={collapsed} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    const create = {
      ...preview,
      operation: 'create',
      before: undefined,
      eventId: undefined,
      expectedVersion: undefined,
      changes: { summary: 'New series', start: preview.before.start, end: preview.before.end, recurrence: ['RRULE:FREQ=DAILY'] }
    };
    rerender(<ToolApprovalMessage pendingApproval={approval(create, 'google_calendar_create')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  it('labels all-day end dates as exclusive without converting to the browser time zone', () => {
    const create = {
      ...preview,
      operation: 'create',
      occurrenceScope: undefined,
      before: undefined,
      eventId: undefined,
      expectedVersion: undefined,
      changes: { summary: 'All-day event', start: { date: '2026-11-01' }, end: { date: '2026-11-02' } }
    };
    render(<ToolApprovalMessage pendingApproval={approval(create, 'google_calendar_create')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByText(/November 1, 2026 — all day/)).toBeInTheDocument();
    expect(screen.getByText(/November 2, 2026 — all day \(exclusive end; this date is not included\)/)).toBeInTheDocument();
    expect(screen.getByText(/Exact date: 2026-11-02/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('distinguishes deleting an appointment from cancelling an organizer meeting and blocks invitee cancellation', () => {
    const cancel = { ...preview, operation: 'cancel', changes: {} };
    const { rerender } = render(<ToolApprovalMessage pendingApproval={approval(cancel, 'google_calendar_cancel')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByText('Delete appointment')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    const meeting = { ...cancel, before: { ...cancel.before, attendees: [{ email: 'guest@example.test' }], organizer: { self: true } } };
    rerender(<ToolApprovalMessage pendingApproval={approval(meeting, 'google_calendar_cancel')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByText('Cancel meeting')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    rerender(<ToolApprovalMessage pendingApproval={approval({ ...meeting, before: { ...meeting.before, organizer: { self: false } } }, 'google_calendar_cancel')} decisionInFlight={null} onApprovalDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });
});
