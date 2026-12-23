import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { MessageMoreActions } from '../MessageMoreActions';
import { RunStatusRow } from './RunStatusRow';
import { RunInspector } from './RunInspector';

const service = vi.hoisted(() => ({ getRunInspection: vi.fn(), getRunEvaluationSample: vi.fn(), rateRun: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ runChatService: service }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

const at = '2026-12-12T13:54:10.250Z';
const end = '2026-12-12T13:54:13.250Z';
const example: RunInspection = {
  status: 'completed', runId: 'private-run', createdAt: at, completedAt: end, model: 'private-model',
  admissionTraceId: 'a'.repeat(32),
  context: { availableTools: 4, memoryClaims: 2, compactions: 1, contextCountingSkips: 0 },
  timeline: [
    { kind: 'state', state: 'created', at },
    { kind: 'tool', name: 'private_tool', status: 'completed', at },
    { kind: 'reservation', usage: { inputTokens: 3, outputTokens: 2 }, at },
    { kind: 'approval', status: 'approved', at, decidedAt: end },
    { kind: 'subagent', status: 'failed', runId: 'private-child', at },
  ],
  usage: { reservations: 1, inputTokens: 3, outputTokens: 2, missingTokenReports: 0, unpriced: 0, estimatedCostMicroUnits: 42 },
  gaps: [],
};

describe('Run inspector', () => {
  beforeEach(() => {
    service.getRunEvaluationSample.mockReset();
    service.getRunInspection.mockReset().mockResolvedValue(example);
  });

  it('connects retries to the exact worker, preserving retrieval and missing usage distinctions', async () => {
    const user = userEvent.setup();
    const attempts = ['unavailable', 'owned'].map((childRunId, index) => ({
      childRunId, status: 'completed', attempt: index + 1, role: 'analyst', worker: 2,
      admittedAt: at, completedAt: end, revisionRequested: index === 1,
    }));
    const parent = {
      ...example,
      tree: { nodes: [example, { ...example, runId: 'owned', parentRunId: example.runId }], usage: example.usage, partial: true },
      team: {
        status: 'complete', tasks: 1, attempts: 2, accepted: 1, partial: true,
        allowances: [{ resource: 'requests', limit: 5, used: 1, remaining: 4 }],
        assignments: [{ key: 'Check', role: 'analyst', dependsOn: ['Plan'], state: 'accepted', attempts }],
        messages: [{ senderRunId: 'unavailable', recipientRunId: 'owned', queuedAt: at, status: 'unretrieved' }],
      },
    };
    service.getRunInspection.mockResolvedValueOnce(parent).mockResolvedValueOnce({ ...example, runId: 'owned' })
      .mockResolvedValueOnce(parent);

    render(<RunInspector runId="private-run" onClose={vi.fn()} />);
    await user.click(await screen.findByText('Check'));
    expect(screen.getByText('Depends on Plan')).toBeVisible();
    expect(screen.getByText('Child run unavailable')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Inspect attempt 1' })).toBeNull();

    await user.click(screen.getByText('Usage and allowances'));
    expect(screen.getByText('Worker 2')).toBeVisible();
    expect(screen.getByText('1 of 5 · 4 left')).toBeVisible();
    await user.click(screen.getByText(/Peer messages/));
    expect(screen.getByText(/unretrieved/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Inspect attempt 2' }));
    expect(service.getRunInspection).toHaveBeenLastCalledWith('owned', expect.any(AbortSignal));

    await user.click(await screen.findByRole('button', { name: 'Back to parent run' }));
    expect(await screen.findByRole('button', { name: 'Inspect attempt 2' })).toHaveFocus();
    expect(screen.getByText('Worker 2')).toBeVisible();
    expect(screen.getByText(/unretrieved/)).toBeVisible();
  });

  it('explains overlapping operations, distinguishes retry wait and submits fixed feedback', async () => {
    const user = userEvent.setup();
    service.getRunInspection.mockResolvedValueOnce({
      ...example, feedbackEnabled: true,
      diagnostics: {
        operations: [
          { kind: 'tool', name: 'other', durationMs: 55, status: 'failed', at },
          { kind: 'retry', waitMs: 22, retries: 1, status: 'success', at },
        ],
        warnings: ['repeated_tool'], truncated: true,
      },
      tree: {
        nodes: [
          { ...example },
          { ...example, runId: 'child', parentRunId: 'private-run', model: 'Worker' },
        ],
        usage: example.usage, partial: true,
      },
    });
    render(<RunInspector runId="private-run" onClose={vi.fn()} />);
    await user.click(await screen.findByText('Execution timing'));
    expect(screen.getByText(/possible loop/)).toBeVisible();
    await user.click(screen.getByText('Retry'));
    expect(screen.getByText(/Backoff 22 ms/)).toBeVisible();
    await user.click(screen.getByText(/Agent tree/));
    expect(screen.getByRole('button', { name: 'Worker' })).toBeVisible();
    expect(screen.getByText(/Partial tree/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'No' }));
    await user.click(screen.getByRole('button', { name: 'Wrong tool' }));
    expect(await screen.findByText('Saved')).toBeVisible();
    expect(service.rateRun).toHaveBeenCalledWith('private-run', {
      rating: 'negative', reason: 'wrong_tool',
    }, expect.any(AbortSignal));

    await user.click(screen.getByRole('button', { name: 'No' }));
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wrong tool' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('loads on demand through the assistant menu, supports child navigation and restores focus', async () => {
    const user = userEvent.setup();
    service.getRunInspection.mockResolvedValueOnce(example).mockResolvedValueOnce({
      ...example, model: 'child-model', runId: 'private-child', status: 'failed', timeline: [],
    });

    render(<MessageMoreActions runId="private-run" />);

    expect(service.getRunInspection).not.toHaveBeenCalled();
    const opener = screen.getByRole('button', { name: 'More' });
    await user.click(opener);
    await user.click(screen.getByRole('menuitem', { name: 'Inspect run' }));
    expect(await screen.findByRole('dialog', { name: 'Run inspector' })).toHaveClass('dark');
    expect(await screen.findByText('Approved after 3 s')).toBeVisible();
    expect(screen.getByText('private_tool')).toBeVisible();
    expect(screen.getByText('private_tool').closest('li')).toHaveTextContent('Completed');

    await user.click(screen.getByText('Usage and cost'));
    expect(screen.getByText('42')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Inspect subagent' }));
    expect(await screen.findByText('child-model')).toBeVisible();
    expect(screen.queryByText('private-model')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to parent run' }));
    expect(await screen.findByText('private-model')).toBeVisible();
    expect(service.getRunInspection.mock.calls.map(args => args[0])).toEqual(['private-run', 'private-child', 'private-run']);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it('aborts pending exports on close and never falls back to local evidence on failure', async () => {
    service.getRunEvaluationSample.mockRejectedValueOnce(new Error('private')).mockImplementation(() => new Promise(() => {}));
    const { unmount } = render(<RunInspector runId={example.runId} onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Export evaluation sample' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText('Could not export this sample.')).toBeVisible();
    fireEvent.click(button);
    expect(button).toBeDisabled();
    unmount();
    expect(service.getRunEvaluationSample.mock.calls[1][1].aborted).toBe(true);
  });

  it('copies only the selected ID and downloads a sanitized server sample', async () => {
    service.getRunEvaluationSample.mockResolvedValueOnce({
      version: 1, status: 'completed', durationMs: 3000, partial: false, approvals: [], children: [],
      tools: [{ tool: 'custom_1', status: 'completed', input: 'private' }],
    });
    const user = userEvent.setup();
    const clipboard = vi.spyOn(navigator.clipboard, 'writeText');
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sample');

    render(<RunInspector runId="private-run" onClose={vi.fn()} />);
    await user.click(await screen.findByText('Context and identifiers'));
    await user.click(screen.getByRole('button', { name: 'Copy admission trace ID' }));
    expect(clipboard).toHaveBeenCalledWith(example.admissionTraceId);
    expect(screen.getByText('Copied')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Copy Loki query' }));
    expect(clipboard).toHaveBeenLastCalledWith('{service_name=~".+"} | gaia_run_id = "private-run"');
    await user.click(screen.getByRole('button', { name: 'Export evaluation sample' }));
    expect(service.getRunEvaluationSample).toHaveBeenCalledWith(example.runId, expect.any(AbortSignal));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    const sample = await (url.mock.calls[0][0] as Blob).text();
    expect(sample).not.toContain('private');
    expect(sample).not.toContain(example.admissionTraceId);
    expect(JSON.parse(sample)).toMatchObject({ durationMs: 3000, tools: [{ tool: 'custom_1', status: 'completed' }] });
    vi.restoreAllMocks();
  });

  it('handles missing data, retries and cancels requests when the panel closes', async () => {
    service.getRunInspection.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce({
      ...example, timeline: [], gaps: ['snapshot_unavailable'], usage: { reservations: 0 },
    });

    render(<RunStatusRow run={{ id: 'private-run', conversationId: 'chat', status: 'failed' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect run' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Inspection is unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Partial history/)).toBeVisible();
    expect(screen.getByText(/No model usage/)).toBeVisible();

    service.getRunInspection.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh run details' }));
    const signal = service.getRunInspection.mock.calls.at(-1)?.[1];
    expect(signal.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(signal.aborted).toBe(true);
  });

  it('keeps expanded sections on refresh and clears stale data on loss of access', async () => {
    const user = userEvent.setup();

    service.getRunInspection.mockResolvedValueOnce(example)
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ status: 404 });

    render(<RunInspector runId="private-run" onClose={vi.fn()} />);
    await user.click(await screen.findByText('Usage and cost'));
    await user.click(screen.getByRole('button', { name: 'Refresh run details' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed');
    expect(screen.getByText('42')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Export evaluation sample' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('private-model')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('unavailable');
  });

  it('shows the final outcome in a collapsed timeline and marks unavailable pricing', async () => {
    const user = userEvent.setup();
    const timeline = [
      ...Array.from({ length: 13 }, (_, i) => ({ kind: 'tool', status: 'completed', name: 'lookup_' + i, at })),
      { kind: 'state', state: 'cancelled', at: end },
    ];

    service.getRunInspection.mockResolvedValueOnce({
      ...example, timeline, status: 'cancelled', usage: { reservations: 1, unpriced: 1, missingTokenReports: 1 },
    });

    render(<RunInspector runId="private-run" onClose={vi.fn()} />);
    await user.click(await screen.findByText('Usage and cost'));

    expect(screen.getByText(/Pricing unavailable/)).toBeVisible();
    expect(screen.getAllByText('Cancelled')).toHaveLength(2);
    expect(screen.queryByText('lookup_12')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all 14 events' }));
    expect(screen.getByText('lookup_12')).toBeVisible();

    const toggle = screen.getByRole('button', { name: 'Show fewer events' });
    expect(toggle).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('lookup_12')).not.toBeInTheDocument();
  });
});
