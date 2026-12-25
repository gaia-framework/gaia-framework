import { useEffect, useState } from 'react';
import type {
  CodeCapabilities,
  CodeClient,
  CodeRoutine,
  CodeSession,
  CodeWorkflow,
  WorkflowStep,
} from './CodeClient';

interface Props {
  api: CodeClient;
  items: CodeRoutine[];
  caps: CodeCapabilities;
  open: (task: CodeSession) => void;
  busy: boolean;
  sending: (value: boolean) => void;
}

export function WorkflowPanel({ api, items, caps, open, busy, sending }: Props) {
  const [current, setCurrent] = useState<CodeWorkflow>();
  const [steps, setSteps] = useState<WorkflowStep[]>([]);
  const [selected, select] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, notify] = useState('');
  const [generation, refresh] = useState(0);
  const [confirming, confirm] = useState(false);
  const [unknown, uncertain] = useState(false);
  const running = current?.state === 'running';
  const lookup = (id: string) => items.find((r) => r.id === id);
  const remaining = items.filter((item) => !steps.some((s) => s.id === item.id));
  const next = remaining.find((item) => item.id === selected) ?? remaining[0];
  const prerequisite = next?.requiresPassing;
  const needs = prerequisite && !steps.some((step) => step.id === prerequisite);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api.workflow();
        if (!active) return;
        setCurrent(result.workflow);
        uncertain(false);
        if (result.workflow?.state === 'running') timer = setTimeout(load, 4000);
      } catch {
        if (active) {
          notify('Workflow unavailable. Refresh to check the server before submitting.');
          uncertain(true);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    if (!busy) void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, generation, busy]);

  async function perform(
    input: { cancel: string } | { steps: WorkflowStep[]; requestId: string } | { taskId: string },
  ) {
    if (busy || loading) return;
    sending(true);
    notify('');
    try {
      if ('taskId' in input) {
        open(await api.get(input.taskId));
        return;
      }
      const result = await api.workflow(input);
      setCurrent(result.workflow);
      confirm(false);
      setSteps([]);
      select('');
    } catch {
      notify('Request unconfirmed. Review the latest workflow and tasks before retrying.');
      uncertain(true);
      confirm(false);
    } finally {
      sending(false);
    }
  }

  return (
    <>
      <section className="gc-body gc-flow" aria-label="Workflow setup">
        {loading && <p role="status">Loading workflow…</p>}
        {current && (
          <div className="gc-brief">
            <strong>
              {current.state === 'running' ? 'Running on server' : 'Last workflow · ' + current.state}
            </strong>
            {current.steps.map((step) => (
              <div className="gc-flow-row" key={step.id}>
                <span>
                  {lookup(step.id)?.name ?? step.id} · {step.state}
                </span>
                {step.taskId && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void perform({ taskId: step.taskId! })}
                  >
                    Open task
                  </button>
                )}
              </div>
            ))}
            {current.state === 'cancelled' && (
              <p>Pending starts were cancelled. Open accepted tasks for current results.</p>
            )}
          </div>
        )}
        {running ? (
          <p>
            Closing this window keeps work running. Cancelling prevents new starts. Stop accepted tasks
            individually.
          </p>
        ) : (
          !loading &&
          !unknown && (
            <>
              <p>
                Choose 2–8 routines. Each runs in a separate checkout. Up to two run together. A failed check
                blocks only its dependents.
              </p>
              {steps.map((step, index) => {
                const item = lookup(step.id)!;
                const target = caps.targets.find((t) => t.id === item.targetId);
                return (
                  <div key={step.id} className="gc-brief">
                    <strong>
                      {index + 1}. {item.name}
                    </strong>
                    <span>
                      {target?.name} / {target?.branch} · {target?.host}
                    </span>
                    <span>
                      {item.kind === 'checks'
                        ? 'Checks only'
                        : (item.kind === 'maintenance' ? 'Can edit files' : 'Read-only review') +
                          ' · ' +
                          item.model}
                    </span>
                    <p>{item.prompt}</p>
                    {index > 0 && !confirming && (
                      <fieldset>
                        <legend>Wait for passing checks</legend>
                        {steps.slice(0, index).map((prev) => (
                          <label key={prev.id} className="gc-choice">
                            <input
                              type="checkbox"
                              checked={step.after.includes(prev.id)}
                              disabled={busy || item.requiresPassing === prev.id}
                              onChange={(e) =>
                                setSteps(
                                  steps.map((s) =>
                                    s !== step
                                      ? s
                                      : {
                                          ...s,
                                          after: e.target.checked
                                            ? [...s.after, prev.id]
                                            : s.after.filter((id) => id !== prev.id),
                                        },
                                  ),
                                )
                              }
                            />
                            {lookup(prev.id)?.name}
                            {item.requiresPassing === prev.id ? ' (required)' : ''}
                          </label>
                        ))}
                      </fieldset>
                    )}
                    {confirming && (
                      <small>
                        {step.after.length
                          ? 'After ' + step.after.map((id) => lookup(id)?.name).join(', ')
                          : 'Independent'}
                      </small>
                    )}
                  </div>
                );
              })}
              {!confirming && (
                <>
                  {next && steps.length < 8 && (
                    <>
                      <label>
                        Next routine
                        <select disabled={busy} value={next.id} onChange={(e) => select(e.target.value)}>
                          {remaining.map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {needs && <p>Add {lookup(prerequisite)?.name ?? prerequisite} first.</p>}
                    </>
                  )}
                  <div className="gc-flow-row">
                    {next && steps.length < 8 && (
                      <button
                        type="button"
                        disabled={busy || !!needs}
                        onClick={() => {
                          setSteps([
                            ...steps,
                            {
                              id: next.id,
                              revision: next.revision,
                              after: prerequisite ? [prerequisite] : [],
                            },
                          ]);
                          select('');
                        }}
                      >
                        Add routine
                      </button>
                    )}
                    {!!steps.length && (
                      <button type="button" disabled={busy} onClick={() => setSteps(steps.slice(0, -1))}>
                        Remove last
                      </button>
                    )}
                  </div>
                </>
              )}
              {confirming && (
                <p>
                  Approve these exact instructions and model choices. The server may start tasks for up to one
                  hour while your pairing remains valid. Publication is separate.
                </p>
              )}
            </>
          )
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
      <div className="gc-bar">
        {confirming ? (
          <button type="button" disabled={busy} onClick={() => confirm(false)}>
            Edit plan
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => {
              notify('');
              setLoading(true);
              refresh(generation + 1);
            }}
          >
            Refresh
          </button>
        )}
        {current && running ? (
          <button type="button" disabled={busy} onClick={() => void perform({ cancel: current.id })}>
            Cancel pending
          </button>
        ) : (
          <button
            type="button"
            className="gc-primary"
            disabled={busy || loading || unknown || steps.length < 2}
            onClick={() =>
              confirming ? void perform({ steps, requestId: crypto.randomUUID() }) : confirm(true)
            }
          >
            {confirming ? 'Start workflow' : 'Review workflow'}
          </button>
        )}
      </div>
    </>
  );
}
