import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { TeamDetails } from './TeamDetails';

const start = '2026-01-02T00:00:00Z';
const end = '2026-01-02T00:00:03Z';
const usage = { inputTokens: 8, outputTokens: 2, reservations: 1, missingTokenReports: 0, unpriced: 0 };
const lead = { runId: 'lead', status: 'completed' as const, createdAt: start, usage };
const child = { ...lead, runId: 'first', parentRunId: 'lead', usage: { ...usage, reportedCostMicroUnits: 0 } };
const retry = { ...child, runId: 'retry', usage: { ...usage, estimatedCostMicroUnits: 7 } };
const first = {
  attempt: 1, childRunId: 'first', status: 'completed', admittedAt: start, completedAt: end,
  decision: 'revise', decidedAt: end, revisionRequested: false,
};
const task = {
  key: 'poem', role: 'writer', dependsOn: [], state: 'accepted',
  attempts: [first, { ...first, childRunId: 'retry', attempt: 2, decision: 'accept', revisionRequested: true }],
};
const team = {
  status: 'complete', tasks: 1, accepted: 1, attempts: 2, partial: false,
  assignments: [task], messages: [], allowances: [],
};
const data: RunInspection = {
  ...lead, context: {}, timeline: [], gaps: [],
  tree: {
    nodes: [lead, child, retry, { ...child, runId: 'other' }],
    partial: false, usage: { ...usage, inputTokens: 32 },
  },
};

describe('Team details', () => {
  it('groups legacy attempts by task and keeps worker totals separate from all descendants', async () => {
    const user = userEvent.setup();
    render(<TeamDetails team={team} data={data} inspectChild={vi.fn()} />);
    await user.click(screen.getByText('poem'));
    expect(screen.getByText('Task total · 16 in · 4 out · 0 reported · 7 estimated')).toBeVisible();
    const history = screen.getByRole('list', { name: 'Review history' });
    expect(history).toHaveTextContent('Revision requested');
    expect(history).toHaveTextContent('Accepted');
    await user.click(screen.getByText('Usage and allowances'));
    expect(screen.getByText('Task poem').closest('div')).toHaveTextContent('16 in · 4 out');
    expect(screen.getByText('All workers').nextElementSibling).toHaveTextContent('16 in · 4 out');
    expect(screen.getByText('Revisions only').nextElementSibling).toHaveTextContent('8 in · 2 out · 7 estimated');
    expect(screen.getByText('All runs').nextElementSibling).toHaveTextContent('32 in');
  });

  it('offers direct access to the right retry from the timeline, with approvals visible when collapsed', async () => {
    const user = userEvent.setup();
    const inspect = vi.fn();
    const pending = { ...task.attempts[1], pendingApproval: true, status: 'running', completedAt: undefined };
    const active = { ...team, status: 'active', assignments: [{ ...task, state: 'assigned', attempts: [first, pending] }] };

    render(<TeamDetails team={active} data={data} inspectChild={inspect} />);

    expect(screen.getByText('Awaiting approval')).toBeVisible();
    expect(screen.getByText('writer · 2 attempts')).toBeVisible();
    await user.click(screen.getByText('Worker timeline'));
    await user.click(screen.getByRole('button', { name: 'Inspect poem · Attempt 2' }));
    expect(inspect).toHaveBeenCalledWith('retry');
  });

  it('shows decisions in order, including multiple decisions per attempt and unassigned reviews', async () => {
    const user = userEvent.setup();
    const reviews = [
      { decision: 'revise', attempt: 1, actor: 'lead', decidedAt: end },
      { decision: 'block', attempt: 1, actor: 'user', decidedAt: start },
      { decision: 'abandon', actor: 'user', decidedAt: end },
    ];
    const history = { ...team, assignments: [{ ...task, reviews }] };
    render(<TeamDetails team={history} data={data} inspectChild={vi.fn()} />);
    await user.click(screen.getByText('poem'));
    const items = within(screen.getByRole('list', { name: 'Review history' })).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Attempt 1 · Blocked · user');
    expect(items[0].querySelector('time')).toHaveAttribute('datetime', start);
    expect(items[1]).toHaveTextContent('Attempt 1 · Revision requested · lead');
    expect(items[2]).toHaveTextContent('Abandoned · user');
    expect(items[2]).not.toHaveTextContent('Attempt');
  });

  it('never assigns usage or child links to ambiguous, nested, or lead matches', async () => {
    const user = userEvent.setup();
    const attempts = ['first', 'first', 'lead', 'nested', 'retry'].map((childRunId, index) =>
      ({ ...first, childRunId, attempt: index + 1 }));
    const snapshot = { ...team, attempts: attempts.length, assignments: [{ ...task, attempts }] };
    const nodes = [lead, child, { ...child, runId: 'nested', parentRunId: 'first' }, retry, retry];
    render(<TeamDetails team={snapshot} data={{ ...data, tree: { nodes, usage, partial: false } }} inspectChild={vi.fn()} />);
    await user.click(screen.getByText('poem'));
    expect(screen.getByText(/Totals may be incomplete/)).toBeVisible();
    expect(screen.getByText('Task total · Usage unavailable')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Inspect attempt/ })).toBeNull();
  });

  it('keeps running attempts in the timeline without inventing end times or hiding allowances', async () => {
    const user = userEvent.setup();
    const attempts = [{ attempt: 1, childRunId: 'first', admittedAt: start, revisionRequested: false, status: 'running' }];
    const active = {
      ...team, status: 'active', accepted: 0, attempts: 1, startedAt: start, assignments: [{ ...task, attempts }],
      allowances: [{ resource: 'requests', limit: 3, used: 1, remaining: 2 }],
    };
    render(<TeamDetails team={active} data={{ ...data, tree: undefined }} inspectChild={vi.fn()} />);
    await user.click(screen.getByText('Worker timeline'));
    const entry = screen.getByText('poem · Attempt 1').closest('li');
    expect(entry).toHaveTextContent('running · +0 ms · —');
    expect(entry?.querySelector('.team-detail__track')).toBeNull();
    await user.click(screen.getByText('Usage and allowances'));
    expect(screen.getByText('1 of 3 · 2 left')).toBeVisible();
    expect(screen.getByText('All runs').nextElementSibling).toHaveTextContent('Usage unavailable');
  });
});
