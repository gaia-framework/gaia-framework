import { useEffect, useId, useRef, useState } from 'react';
import type { CodeCapabilities, CodeClient, CodeRoutine, CodeSession, HostedChecks } from './CodeClient';
import { occurrenceKeys } from './occurrenceKeys';
import { WorkflowPanel } from './workflow/WorkflowPanel';
import './code-actions.css';

export { occurrenceKeys };
export { WindowSplitter } from './accessibility/WindowSplitter';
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

const actionLabels = { once: 'Run once', cancel: 'Cancel schedule', schedule: 'Create schedule' };

function firstRun(minutes: number) {
  if (minutes === 60) return 'one hour';
  return minutes === 1440 ? 'one day' : 'one week';
}

function routineDescription(routine: CodeRoutine) {
  if (routine.kind === 'checks') return 'Checks only · No AI usage';
  const label = routine.kind === 'review' ? 'Read-only review' : 'Maintenance';
  return label + ' · ' + routine.model;
}

function runState(run: NonNullable<CodeRoutine['recentRuns']>[number]) {
  if (run.state !== 'review') return run.state;
  return run.savedChecks === 'unknown' ? 'Ready for review' : 'Checks ' + run.savedChecks;
}

function RoutineDetails({ routine, target, busy, openRun }: Readonly<{
  routine: CodeRoutine;
  target?: CodeCapabilities['targets'][number];
  busy: boolean;
  openRun: (id: string) => Promise<void>;
}>) {
  return (
    <>
      <div className="gc-brief">
        <strong>{target ? target.name + ' / ' + target.branch : 'Repository unavailable'}</strong>
        <span>
          {target?.host} ·{' '}
          {routineDescription(routine)}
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
                {runState(run)}
              </span>
              <time dateTime={run.updatedAt}>{new Date(run.updatedAt).toLocaleString()}</time>
            </button>
          ))}
        </details>
      )}
    </>
  );
}

export function Routines({
  api,
  capabilities,
  onStarted,
  integrations,
  onClose,
}: Readonly<{
  api: CodeClient;
  capabilities: CodeCapabilities;
  integrations?: (routine: CodeRoutine) => React.ReactNode;
  onStarted: (task: CodeSession) => void;
  onClose: () => void;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [items, setItems] = useState<CodeRoutine[]>(),
    [choice, setChoice] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const [workflow, setWorkflow] = useState(false);
  const [mode, setMode] = useState<'once' | 'schedule' | 'cancel'>('once');
  const [intervalMinutes, setIntervalMinutes] = useState(1440),
    [limit, setLimit] = useState(5);
  const [load, setLoad] = useState(0);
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
        if (active) setItems(response.routines);
      })
      .catch(() => {
        if (active) setNotice('Routines unavailable. Refresh to try again.');
      });
    return () => {
      active = false;
    };
  }, [api, load]);
  const routine = items?.find((r) => r.id === choice) ?? items?.[0];
  const scheduleMode = routine?.schedule ? 'cancel' : 'schedule';
  const target = capabilities.targets.find((t) => t.id === routine?.targetId);
  function refresh() {
    setItems(undefined);
    setNotice('');
    setMode('once');
    setLoad((n) => n + 1);
  }
  async function openRun(id: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      onStarted(await api.get(id));
    } catch {
      setNotice('This run is unavailable. Refresh the list and try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function decide() {
    if (!routine || !target || pending.current) return;
    const schedule = routine.schedule;
    if (mode === 'cancel' && !schedule) return;
    const key = JSON.stringify([routine.id, routine.revision, mode, schedule?.id, intervalMinutes, limit]);
    if (ticket.current?.key !== key) ticket.current = { key, id: crypto.randomUUID() };
    pending.current = true;
    setBusy(true);
    setNotice('');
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
      setItems(result.routines);
      setNotice(mode === 'cancel' ? 'Schedule cancelled.' : 'Schedule saved.');
      setMode('once');
      ticket.current = undefined;
    } catch {
      setNotice('Couldn’t confirm this action. Check recent tasks and refresh before trying again.');
    } finally {
      pending.current = false;
      setBusy(false);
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
              onClick={() => setWorkflow(false)}
            >
              Single routine
            </button>
            <button type="button" disabled={busy} aria-pressed={workflow} onClick={() => setWorkflow(true)}>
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
            sending={setBusy}
          />
        ) : (
          <>
            <div className="gc-body">
              {!items && !notice && <output>Loading routines…</output>}
              {items && !items.length && <p>No routines are enabled for your repositories.</p>}
              {routine && (
                <>
                  <label>
                    Approved routine{' '}
                    <select
                      value={routine.id}
                      disabled={busy}
                      onChange={(e) => {
                        setChoice(e.target.value);
                        setMode('once');
                        setNotice('');
                      }}
                    >
                      {items?.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <RoutineDetails routine={routine} target={target} busy={busy} openRun={openRun} />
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
                          setMode(e.target.checked ? scheduleMode : 'once')
                        }
                      />
                      {routine.schedule ? 'Cancel future runs' : 'Schedule recurring runs'}
                    </label>
                  )}
                  {mode === 'schedule' && (
                    <div className="gc-fields">
                      <label>
                        Repeat{' '}
                        <select
                          disabled={busy}
                          value={intervalMinutes}
                          onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                        >
                          <option value="60">Hourly</option>
                          <option value="1440">Daily</option>
                          <option value="10080">Weekly</option>
                        </select>
                      </label>
                      <label>
                        Number of runs{' '}
                        <input
                          disabled={busy}
                          type="number"
                          min={1}
                          max={30}
                          required
                          value={limit || ''}
                          onChange={(e) => setLimit(Number(e.target.value))}
                        />
                      </label>
                      <p>
                        First run in{' '}
                        {firstRun(intervalMinutes)}
                        . Overlapping runs are skipped.
                      </p>
                    </div>
                  )}
                </>
              )}
              {notice && <output>{notice}</output>}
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
                {busy ? 'Working…' : actionLabels[mode]}
              </button>
            </div>
          </>
        )}
      </form>
    </dialog>
  );
}

export function Checks({ api, session }: Readonly<{ api: CodeClient; session: CodeSession }>) {
  const [report, setReport] = useState<HostedChecks>(),
    [state, setState] = useState(''),
    busy = useRef(false);
  async function check() {
    if (!session.pushed || busy.current) return;
    busy.current = true;
    setState('Checking…');
    setReport(undefined);
    try {
      setReport(await api.hostedChecks(session.id, session.pushed));
      setState('');
    } catch {
      setState('Couldn’t verify this commit. Refresh the task and retry.');
    } finally {
      busy.current = false;
    }
  }
  const checkKey = occurrenceKeys();
  return (
    <div className="gc-ci">
      <div className="gc-bar">
        <strong>GitHub checks · {session.pushed?.slice(0, 8)}</strong>
        <button disabled={state === 'Checking…'} type="button" onClick={check}>
          {report ? 'Refresh' : 'Check status'}
        </button>
      </div>
      <output>
        {state || report?.state}
        {report?.truncated ? ' · Results incomplete' : ''}
      </output>
      {report?.checks.map((item) => (
        <div key={checkKey(item.name)} className="gc-bar">
          <span>{item.name}</span>
          <span>{item.status}</span>
        </div>
      ))}
    </div>
  );
}
