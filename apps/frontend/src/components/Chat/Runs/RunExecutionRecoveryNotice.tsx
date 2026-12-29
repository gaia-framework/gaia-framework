import type { RunDto } from '@gaia-framework/browser-sdk';

export function RunExecutionRecoveryNotice({ run }: Readonly<{ run: RunDto }>) {
  if (run.status !== 'running' || !['waiting_for_recovery', 'waiting_for_budget'].includes(run.statusDetail ?? '')) return null;
  if (run.statusDetail === 'waiting_for_budget') return <div className="run-failure-notice" role="status" aria-live="polite" data-run-id={run.id}>
    <div className="run-failure-notice__content"><strong>Run paused for budget</strong>
      <span>Saved work is retained. The owner can review and extend the configured execution budget, then resume this Run. Reconnecting does not increase its budget.</span></div>
  </div>;

  let explanation = 'This Run paused because its saved execution state needs review before it can safely continue. Recorded work has been retained. Verify any unresolved action outcomes before resuming.';
  if (run.errorCode === 'workspace_command_recovery_required') {
    explanation = 'This Run paused because GAIA could not verify a workspace command outcome from the executor journal. Recorded work and files are retained. Restore the workspace connection and reconcile the unresolved command before resuming; the uncertain action has not been automatically repeated.';
  } else if (run.errorCode === 'context_management_failed') {
    explanation = 'This Run paused because its next model context could not be prepared safely. Saved messages and recorded work remain available. Resolve the context problem before resuming; reconnecting alone will not resume execution.';
  } else if (run.errorCode === 'run_continuation_unavailable') {
    explanation = 'This Run cannot safely resume because its saved model continuation is unavailable. Saved messages and recorded work remain available. Restore the continuation before resuming, or review retained work before starting a new Run.';
  }

  return <div className="run-failure-notice" role="status" aria-live="polite" data-run-id={run.id}>
    <div className="run-failure-notice__content"><strong>Run paused for recovery</strong><span>{explanation}</span></div>
  </div>;
}
