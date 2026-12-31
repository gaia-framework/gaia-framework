import { useEffect, useState } from 'react';
import type { RunDto } from '@gaia-framework/browser-sdk';
import type { PendingConversationRun } from '../../../contexts/RunActivityContext';
import { useRunInspection } from './RunInspectionHost';
import './RunStatusRow.css';

const terminal = (run: RunDto) => ['completed', 'failed', 'cancelled'].includes(run.status);
const timestamp = (value?: string | null) => value ? Date.parse(value) : Number.NaN;
const usesFailureUpdateTime = (run: RunDto) => run.status === 'failed' && run.completedAt == null;

export function runStatusLabel(run: RunDto, pending?: PendingConversationRun): string {
  if (run.status === 'completed') return 'Completed';

  if (run.status === 'failed') return run.errorCode === 'execution_deadline_exceeded' ? 'Timed out' : 'Failed';

  if (run.status === 'cancelled') return 'Cancelled';

  if (pending?.statusDetail === 'cancelling' || run.statusDetail === 'cancelling') return 'Cancelling';

  if (pending?.pendingApproval || run.statusDetail === 'waiting_for_approval') return 'Waiting for approval';

  if (run.statusDetail === 'waiting_for_workspace') return 'Preparing workspace';

  if (run.statusDetail === 'waiting_for_voice_context') return 'Waiting for your response';

  if (run.statusDetail === 'waiting_for_recovery') return 'Paused for recovery';

  if (run.statusDetail === 'waiting_for_budget') return 'Paused for budget';

  if (pending && pending.recoveryState !== 'attached') return 'Reconnecting';

  return run.status === 'queued' ? 'Queued' : 'Running';
}

export function runElapsedSeconds(run: RunDto, now: number): number | undefined {
  const start = timestamp(run.createdAt);
  // Some failure paths persist the terminal transition in updatedAt only.
  const finishedAt = usesFailureUpdateTime(run) ? run.updatedAt : run.completedAt;
  const end = terminal(run) ? timestamp(finishedAt) : now;

  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.floor((end - start) / 1000) : undefined;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;

  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;

  return `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}m`;
}

export function InspectRunButton({ runId }: Readonly<{ runId: string }>) {
  const { inspect, dialog, trigger } = useRunInspection(runId);

  return <>
    <button ref={trigger} className="run-status-row__inspect" type="button"
      onClick={() => inspect(runId)}>Inspect run</button>
    {dialog}
  </>;
}

export function RunStatusRow({ run, pending, showInspect = !run.resultMessageId }: Readonly<{
  run: RunDto; pending?: PendingConversationRun; showInspect?: boolean;
}>) {
  const [now, setNow] = useState(Date.now);
  const active = !terminal(run) && Number.isFinite(timestamp(run.createdAt));

  useEffect(() => {
    if (!active) return;

    const timer = setInterval(() => setNow(Date.now()), 1000);

    return () => clearInterval(timer);
  }, [active, run.id]);

  const elapsed = runElapsedSeconds(run, now);
  const label = runStatusLabel(run, pending);

  return (
    <div
      className={`run-status-row${active ? ' run-status-row--active' : ''}`}
      role="group"
      aria-label="Run status"
      data-run-id={run.id}
    >
      <span className={`run-status-row__dot run-status-row__dot--${run.status}`} aria-hidden="true" />
      <span role="status">{label}</span>
      <span className="run-status-row__separator" aria-hidden="true">·</span>
      <span className="run-status-row__time" title={usesFailureUpdateTime(run)
        ? 'Time to the last saved update for this failed run, including queued time and approval waits'
        : 'Total time, including queued time and approval waits'}>
        {elapsed === undefined
          ? 'Duration unavailable'
          : <time dateTime={`PT${elapsed}S`}>{formatElapsed(elapsed)}</time>}
      </span>
      {showInspect && <InspectRunButton runId={run.id} />}
    </div>
  );
}
