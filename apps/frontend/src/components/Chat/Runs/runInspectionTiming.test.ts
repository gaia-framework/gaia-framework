import { describe, expect, it } from 'vitest';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { approvalTiming, duration, elapsed } from './runInspectionTiming';

const time = (ms: number) => new Date(ms).toISOString();
const run: RunInspection = {
  createdAt: time(0), completedAt: time(10000), runId: 'example', status: 'completed', gaps: [],
  context: {}, usage: { reservations: 0, unpriced: 0, missingTokenReports: 0 },
  timeline: [
    { kind: 'approval', at: time(2500), decidedAt: time(6000), status: 'approved' },
    { kind: 'approval', at: time(1000), decidedAt: time(3500), status: 'approved' },
    { kind: 'approval', at: time(8000), decidedAt: time(9000), status: 'rejected' },
  ],
};

describe('Inspector timing', () => {
  it('accounts for overlapping approvals once, regardless of ordering', () => {
    expect(approvalTiming(run)).toEqual({ waiting: 6000, other: 4000, total: 10000 });
  });

  it('omits the breakdown for partial, absent or inconsistent wait intervals', () => {
    expect(approvalTiming({ ...run, gaps: ['records_limited'] })).toBeUndefined();
    expect(approvalTiming({ ...run, completedAt: undefined })).toBeUndefined();
    expect(approvalTiming({ ...run, completedAt: time(3000) })).toBeUndefined();
    expect(approvalTiming({ ...run, timeline: [] })).toBeUndefined();
    expect(approvalTiming({ ...run, timeline: [
      { kind: 'approval', at: time(5), status: 'expired' },
    ] })).toBeUndefined();
  });

  it('distinguishes zero, unavailable, invalid and long durations', () => {
    expect(duration(0)).toBe('0 ms');
    expect(duration(elapsed(time(1), time(0)))).toBe('—');
    expect(duration(elapsed('invalid', time(0)))).toBe('—');
    expect(duration(60000)).toBe('1m 0s');
    expect(duration(3660000)).toBe('1h 1m');
  });
});
