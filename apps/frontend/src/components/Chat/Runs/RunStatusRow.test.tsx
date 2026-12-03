import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunDto } from '@gaia-framework/browser-sdk';
import { RunStatusRow, runElapsedSeconds, runStatusLabel } from './RunStatusRow';

const run: RunDto = { id: 'run', conversationId: 'chat', status: 'running', createdAt: '2026-10-20T12:00:00Z' };

afterEach(() => vi.useRealTimers());

describe('Run status row', () => {
  it('ticks from the backend creation time and freezes at backend completion, including historical hydration', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-20T12:01:02Z'));
    const view = render(<RunStatusRow run={run} />);

    expect(screen.getByRole('group', { name: 'Run status' })).toHaveTextContent('Running·1m 02s');
    act(() => vi.advanceTimersByTime(3000));

    expect(screen.getByText('1m 05s')).toBeVisible();
    view.rerender(<RunStatusRow run={{ ...run, status: 'completed', completedAt: '2026-10-20T12:01:04Z' }} />);
    act(() => vi.advanceTimersByTime(60_000));

    expect(screen.getByText('1m 04s')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Completed');
    view.unmount();
    render(<RunStatusRow run={{ ...run, status: 'completed', completedAt: '2026-10-20T12:01:04Z' }} />);

    expect(screen.getByText('1m 04s')).toBeVisible();
  });

  it('shows the recorded duration of a historical deadline including its approval wait', () => {
    render(<RunStatusRow run={{ ...run, status: 'failed', errorCode: 'execution_deadline_exceeded',
      completedAt: null, updatedAt: '2026-10-20T12:14:21Z' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Timed out');
    expect(screen.getByText('14m 21s')).toBeVisible();
  });

  it('uses no local registration time or terminal guesses when backend timestamps are absent', () => {
    expect(runElapsedSeconds({ ...run, createdAt: undefined }, Date.now())).toBeUndefined();
    expect(runElapsedSeconds({ ...run, status: 'failed', completedAt: undefined }, Date.now())).toBeUndefined();
    expect(runElapsedSeconds({ ...run, createdAt: 'invalid' }, Date.now())).toBeUndefined();
    render(<RunStatusRow run={{ ...run, status: 'cancelled', completedAt: null }} />);

    expect(screen.getByText('Duration unavailable')).toBeVisible();
  });

  it('hydrates and freezes failed-run duration from its saved update when completion is absent', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'));
    const failed: RunDto = { ...run, status: 'failed', createdAt: '2026-10-31T22:20:28.266Z',
      updatedAt: '2026-10-31T22:20:37.884Z', completedAt: null };
    const view = render(<RunStatusRow run={failed} />);

    expect(screen.getByRole('status')).toHaveTextContent('Failed');
    expect(screen.getByText('9s')).toBeVisible();
    expect(screen.getByTitle(/Time to the last saved update/)).toHaveTextContent('9s');
    act(() => vi.advanceTimersByTime(60_000));

    expect(screen.getByText('9s')).toBeVisible();
    view.unmount();
    render(<RunStatusRow run={failed} />);

    expect(screen.getByText('9s')).toBeVisible();
  });

  it('prefers completion and never uses stale updates for active, successful or cancelled runs', () => {
    const updatedAt = '2026-10-20T12:01:40Z';

    expect(runElapsedSeconds({ ...run, status: 'failed', updatedAt, completedAt: '2026-10-20T12:00:10Z' }, Date.now())).toBe(10);
    expect(runElapsedSeconds({ ...run, updatedAt }, Date.parse('2026-10-20T12:02:00Z'))).toBe(120);

    for (const status of ['completed', 'cancelled'] as const) {
      expect(runElapsedSeconds({ ...run, status, updatedAt }, Date.now())).toBeUndefined();
    }

    for (const updated of [undefined, 'invalid', '2026-10-20T11:59:59Z']) {
      expect(runElapsedSeconds({ ...run, status: 'failed', updatedAt: updated }, Date.now())).toBeUndefined();
    }

    expect(runElapsedSeconds({ ...run, status: 'failed', updatedAt, completedAt: 'invalid' }, Date.now())).toBeUndefined();
  });

  it.each([
    ['queued', undefined, 'Queued'], ['running', 'waiting_for_approval', 'Waiting for approval'],
    ['running', 'waiting_for_recovery', 'Paused for recovery'], ['running', 'cancelling', 'Cancelling'],
    ['running', 'waiting_for_budget', 'Paused for budget'],
    ['running', 'waiting_for_workspace', 'Preparing workspace'],
    ['cancelled', undefined, 'Cancelled'], ['failed', undefined, 'Failed'],
  ] as const)('labels %s / %s explicitly', (status, statusDetail, expected) => {
    expect(runStatusLabel({ ...run, status, statusDetail })).toBe(expected);
  });
});
