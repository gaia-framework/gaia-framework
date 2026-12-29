import { useEffect, useId, useRef, useState } from 'react';
import type { CodeCapabilities, CodeClient, CodeRoutine, CodeSession, HostedChecks } from './CodeClient';
import { WorkflowPanel } from './workflow/WorkflowPanel';
import './code-actions.css';

export { scrollRegion, useScrollRegion } from './accessibility/scrollRegion';
export { QuestionCard } from './questions/QuestionCard';
export { clearQuestionDrafts } from './questions/answers';
export { ApprovalCard } from './requests/ApprovalCard';
export { TaskRequests } from './requests/TaskRequests';
export { TurnPopover, ModelPicker } from './models/ModelPicker';
export { TurnActivity, TurnText, Inspector as RunInspector } from './activity/TurnActivity';
export { useCodeReasoning, reasoningLabel } from './models/Reasoning';
export { ContextMeter } from './models/ContextMeter';
export { useTurnPages } from './history/useTurnPages';

export function Routines({
  api,
  capabilities,
  onStarted,
  integrations,
  onClose,
}: {
  api: CodeClient;
  capabilities: CodeCapabilities;
  integrations?: (routine: CodeRoutine) => React.ReactNode;
  onStarted: (task: CodeSession) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [items, list] = useState<CodeRoutine[]>(),
    [choice, select] = useState(''),
    [notice, notify] = useState(''),
    [busy, sending] = useState(false);
  const [workflow, showWorkflow] = useState(false);
  const [mode, setMode] = useState<'once' | 'schedule' | 'cancel'>('once');
  const [intervalMinutes, interval] = useState(1440),
    [limit, count] = useState(5);
  const [load, reload] = useState(0);
  const ticket = useRef<{ key: string; id: string } | undefined>(undefined);
  const pending = useRef(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    api
      .routines()
      .then((response) => {
        if (active) list(response.routines);
      })
      .catch(() => {
        if (active) notify('Routines unavailable. Refresh to try again.');
      });
    return () => {
      active = false;
    };
  }, [api, load]);
  const routine = items?.find((r) => r.id === choice) ?? items?.[0];
  const target = capabilities.targets.find((t) => t.id === routine?.targetId);
  function refresh() {
    list(undefined);
    notify('');
    setMode('once');
    reload((n) => n + 1);
  }
  async function openRun(id: string) {
    if (pending.current) return;
    pending.current = true;
    sending(true);
    notify('');
    try {
      onStarted(await api.get(id));
    } catch {
      notify('This run is unavailable. Refresh the list and try again.');
    } finally {
      pending.current = false;
      sending(false);
    }
  }
  async function decide() {
    if (!routine || !target || pending.current) return;
    const schedule = routine.schedule;
    if (mode === 'cancel' && !schedule) return;
    const key = JSON.stringify([routine.id, routine.revision, mode, schedule?.id, intervalMinutes, limit]);
    if (ticket.current?.key !== key) ticket.current = { key, id: crypto.randomUUID() };
    pending.current = true;
    sending(true);
    notify('');
    try {
      if (mode === 'once') {
        onStarted(await api.runRoutine(routine, ticket.current.id));
        return;
      }
      const result = await api.scheduleRoutine(
        routine,
        ticket.current.id,
        mode === 'cancel' ? { cancel: schedule!.id } : { intervalMinutes, limit },
      );
      list(result.routines);
      notify(mode === 'cancel' ? 'Schedule cancelled.' : 'Schedule saved.');
      setMode('once');
      ticket.current = undefined;
    } catch {
      notify('Couldn’t confirm this action. Check recent tasks and refresh before trying again.');
    } finally {
      pending.current = false;
      sending(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={heading}
      className="gc-routines"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!workflow) void decide();
        }}
      >
        <div className="gc-bar">
          <h2 id={heading}>Routines</h2>
          <button type="button" aria-label="Close routines" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>
        {capabilities.workflows && !!items?.length && (
          <div className="gc-switch">
            <button
              type="button"
              disabled={busy}
              aria-pressed={!workflow}
              onClick={() => showWorkflow(false)}
            >
              Single routine
            </button>
            <button type="button" disabled={busy} aria-pressed={workflow} onClick={() => showWorkflow(true)}>
              Workflow
            </button>
          </div>
        )}
        {workflow && items ? (
          <WorkflowPanel
            api={api}
            items={items}
            caps={capabilities}
            open={onStarted}
            busy={busy}
            sending={sending}
          />
        ) : (
          <>
            <div className="gc-body">
              {!items && !notice && <p role="status">Loading routines…</p>}
              {items && !items.length && <p>No routines are enabled for your repositories.</p>}
              {routine && (
                <>
                  <label>
                    Approved routine
                    <select
                      value={routine.id}
                      disabled={busy}
                      onChange={(e) => {
                        select(e.target.value);
                        setMode('once');
                        notify('');
                      }}
                    >
                      {items?.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="gc-brief">
                    <strong>{target ? target.name + ' / ' + target.branch : 'Repository unavailable'}</strong>
                    <span>
                      {target?.host} ·{' '}
                      {routine.kind === 'checks'
                        ? 'Checks only · No AI usage'
                        : (routine.kind === 'review' ? 'Read-only review' : 'Maintenance') +
                          ' · ' +
                          routine.model}
                    </span>
                    <p>{routine.prompt}</p>
                    {routine.requiresPassing && (
                      <p>
                        Prerequisite · {routine.requiresPassing} ·{' '}
                        {routine.prerequisiteMet ? 'Passed' : 'Waiting for a passing check'}
                      </p>
                    )}
                  </div>
                  <p>Each run uses a separate checkout. Publishing changes requires your approval.</p>
                  {!!routine.recentRuns?.length && (
                    <details className="gc-history" key={routine.revision}>
                      <summary>Recent runs ({routine.recentRuns.length})</summary>
                      {routine.recentRuns.map((run) => (
                        <button
                          key={run.id}
                          type="button"
                          disabled={busy}
                          onClick={() => void openRun(run.id)}
                        >
                          <span>
                            {run.state === 'review'
                              ? run.savedChecks === 'unknown'
                                ? 'Ready for review'
                                : 'Checks ' + run.savedChecks
                              : run.state}
                          </span>
                          <time dateTime={run.updatedAt}>{new Date(run.updatedAt).toLocaleString()}</time>
                        </button>
                      ))}
                    </details>
                  )}
                  {mode === 'once' && capabilities.statusTools && integrations?.(routine)}
                  {routine.schedule && (
                    <p>
                      Next run {new Date(routine.schedule.nextAt).toLocaleString()} ·{' '}
                      {routine.schedule.remaining} remaining · Every {routine.schedule.intervalMinutes}{' '}
                      minutes
                    </p>
                  )}
                  {capabilities.canPair && (
                    <label className="gc-choice">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={mode !== 'once'}
                        onChange={(e) =>
                          setMode(e.target.checked ? (routine.schedule ? 'cancel' : 'schedule') : 'once')
                        }
                      />
                      {routine.schedule ? 'Cancel future runs' : 'Schedule recurring runs'}
                    </label>
                  )}
                  {mode === 'schedule' && (
                    <div className="gc-fields">
                      <label>
                        Repeat
                        <select
                          disabled={busy}
                          value={intervalMinutes}
                          onChange={(e) => interval(Number(e.target.value))}
                        >
                          <option value="60">Hourly</option>
                          <option value="1440">Daily</option>
                          <option value="10080">Weekly</option>
                        </select>
                      </label>
                      <label>
                        Number of runs
                        <input
                          disabled={busy}
                          type="number"
                          min={1}
                          max={30}
                          required
                          value={limit || ''}
                          onChange={(e) => count(Number(e.target.value))}
                        />
                      </label>
                      <p>
                        First run in{' '}
                        {intervalMinutes === 60
                          ? 'one hour'
                          : intervalMinutes === 1440
                            ? 'one day'
                            : 'one week'}
                        . Overlapping runs are skipped.
                      </p>
                    </div>
                  )}
                </>
              )}
              {notice && <p role="status">{notice}</p>}
            </div>
            <div className="gc-bar">
              <button type="button" disabled={busy} onClick={refresh}>
                Refresh
              </button>
              <button
                className="gc-primary"
                type="submit"
                disabled={!target || busy || (mode === 'once' && routine?.prerequisiteMet === false)}
              >
                {busy
                  ? 'Working…'
                  : mode === 'once'
                    ? 'Run once'
                    : mode === 'cancel'
                      ? 'Cancel schedule'
                      : 'Create schedule'}
              </button>
            </div>
          </>
        )}
      </form>
    </dialog>
  );
}

export function Checks({ api, session }: { api: CodeClient; session: CodeSession }) {
  const [report, update] = useState<HostedChecks>(),
    [state, status] = useState(''),
    busy = useRef(false);
  async function check() {
    if (!session.pushed || busy.current) return;
    busy.current = true;
    status('Checking…');
    update(undefined);
    try {
      update(await api.hostedChecks(session.id, session.pushed));
      status('');
    } catch {
      status('Couldn’t verify this commit. Refresh the task and retry.');
    } finally {
      busy.current = false;
    }
  }
  return (
    <div className="gc-ci">
      <div className="gc-bar">
        <strong>GitHub checks · {session.pushed?.slice(0, 8)}</strong>
        <button disabled={state === 'Checking…'} type="button" onClick={check}>
          {report ? 'Refresh' : 'Check status'}
        </button>
      </div>
      <div role="status">
        {state || report?.state}
        {report?.truncated ? ' · Results incomplete' : ''}
      </div>
      {report?.checks.map((item, i) => (
        <div key={i} className="gc-bar">
          <span>{item.name}</span>
          <span>{item.status}</span>
        </div>
      ))}
    </div>
  );
}
