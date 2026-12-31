import { occurrenceKeys, ModelPicker, PullLink, useCodeReasoning, scrollRegion } from '@gaia-framework/code-preview-client/react';
import { CheckBatch } from '../review/CheckBatch';
import { failuresFirst } from '../review/verification';
import { taskStateLabel } from '../../state/taskStatus';
import { useEffect, useRef, useState } from 'react';
import { FiArrowRight, FiRefreshCw, FiX } from 'react-icons/fi';
import type {
  CodeCapabilities,
  CodeClient,
  CodeSession,
  CodeSummary,
  Organization,
} from '@gaia-framework/code-preview-client';
import { available, candidates, plan, runLinked, type Operation, type Result } from './linked';
import { useWorktreeState, worktreeIssue } from '../repository/LocalCheckout';
import './linked.css';

interface Props {
  api: CodeClient;
  caps: CodeCapabilities;
  rows: CodeSummary[];
  current: string;
  close: () => void;
  open: (id: string) => void;
  refresh: () => void;
}

const messages = {
  accepted: 'Accepted. Refresh to check progress.',
  uncertain: 'No confirmation. Retry the same request or refresh to check progress.',
  denied: 'Task unavailable. Check your access.',
  outdated: 'Task changed. Refresh and review before trying again.',
  rejected: 'Request declined. Refresh to check the task.',
};

export default function LinkedTasks(props: Readonly<Props>) {
  const { api, rows, current, close } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [warning, setWarning] = useState('');
  const [org, setOrg] = useState<Organization | null>();
  const [project, setProject] = useState('');
  const [ids, setIds] = useState([current, '']);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let mounted = true;
    api.organization().then(
      (r) => {
        if (mounted) setOrg(r);
      },
      () => {
        if (mounted) setOrg(null);
      },
    );
    return () => {
      mounted = false;
      element.close();
    };
  }, [api]);
  function leave() {
    if (!busy && (!editing || window.confirm('Discard the handoff draft?'))) close();
  }
  const choices = org ? candidates(rows, org, project) : [];
  return (
    <dialog
      className="linked"
      ref={dialog}
      aria-labelledby="linked-title"
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <div className="link-actions">
        <h2 id="linked-title">Linked tasks</h2>
        <button className="icon" disabled={busy} aria-label="Close linked tasks" onClick={leave}>
          <FiX />
        </button>
      </div>
      <p>
        Compare two worktrees or check several tasks together. Each agent works independently. Only approved
        handoff instructions go to another task.
      </p>
      {!org ? (
        <div><output>{org === null ? 'Projects unavailable. Reopen to retry.' : 'Loading projects…'}</output></div>
      ) : (
        <>
          {warning && <p role="alert">{warning}</p>}
          {props.caps.linkedChecks && org.linkedChecks?.length === 2 && (
            <div className="link-actions">
              <button
                disabled={busy || editing}
                onClick={() => {
                  setProject('');
                  setIds(org.linkedChecks!.map((item) => item.sessionId));
                }}
              >
                Open last check pair
              </button>
              <button
                disabled={busy || editing}
                onClick={async () => {
                  try {
                    setOrg(await api.organization({ action: 'unlinkChecks', version: org.version }));
                    setWarning('');
                  } catch {
                    setWarning('Could not forget this pair. Reopen to refresh.');
                  }
                }}
              >
                Forget pair
              </button>
            </div>
          )}
          <label>
            Code project{' '}
            <select
              disabled={busy || editing}
              value={project}
              onChange={(e) => {
                setProject(e.target.value);
                setIds(['', '']);
              }}
            >
              <option value="">All active tasks</option>
              {org.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {props.caps.checkBatches && (
            <CheckBatch
              key={project}
              api={api}
              caps={props.caps}
              org={org}
              rows={choices}
              open={props.open}
              busy={busy || editing}
              setBusy={setBusy}
              loaded={setOrg}
              refresh={props.refresh}
            />
          )}
          <div className="link-grid">
            {['first', 'second'].map((slot, i) => {
              const id = ids[i];
              return (
                <label key={slot}>
                  Task {i + 1}
                  <select
                    disabled={busy || editing}
                    value={id}
                    onChange={(e) => setIds(ids.map((v, n) => (n === i ? e.target.value : v)))}
                  >
                    <option value="">Choose a task</option>
                    {choices
                      .filter((r) => r.id !== ids[1 - i])
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.repository} · {r.title} · {r.branch}
                        </option>
                      ))}
                    {id && !choices.some((r) => r.id === id) && <option value={id}>Current task</option>}
                  </select>
                </label>
              );
            })}
          </div>
          {choices.length < 2 && <p>Choose a project with two tasks or use all active tasks.</p>}
          {ids.every(Boolean) && (
            <Pair
              api={api}
              caps={props.caps}
              open={props.open}
              refresh={props.refresh}
              key={ids.join(':')}
              ids={ids}
              org={org}
              loaded={setOrg}
              warn={setWarning}
              busy={busy}
              setBusy={setBusy}
              editing={editing}
              edit={setEditing}
            />
          )}
        </>
      )}
    </dialog>
  );
}

type PairProps = Pick<Props, 'api' | 'caps' | 'open' | 'refresh'> & {
  ids: string[];
  org: Organization;
  loaded: (org: Organization) => void;
  warn: (error: string) => void;
  busy: boolean;
  setBusy: (v: boolean) => void;
  editing: boolean;
  edit: (v: boolean) => void;
};

function Pair({ api, caps, ids, busy, setBusy, editing, edit, open, refresh, org, loaded, warn }: Readonly<PairProps>) {
  const [data, setData] = useState<Record<string, CodeSession>>({});
  const [results, setResults] = useState<Record<string, Result>>({});
  const [loading, setLoading] = useState(true);
  const [generation, setGeneration] = useState(0);
  const [draft, setDraft] = useState<{ id: string; prompt: string; model: string }>();
  // Selection is immutable for this mounted pair. Capture the two IDs as primitives
  // so a background sidebar refresh cannot overwrite a newer response.
  const [one, two] = ids;
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void Promise.allSettled([one, two].map((id) => api.get(id, { signal }))).then((items) => {
      if (signal.aborted) return;
      const next: Record<string, CodeSession> = {};
      items.forEach((item, i) => {
        if (item.status === 'fulfilled' && item.value.id === [one, two][i]) next[item.value.id] = item.value;
      });
      setData(next);
      setLoading(false);
    });
    return () => controller.abort();
  }, [api, one, two, generation]);

  const sending = useRef(false);
  async function send(ops: Operation[], save = false) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      warn('');
      if (save && caps.linkedChecks) {
        const current = await api.organization({
          version: org.version,
          action: 'linkChecks',
          sessionIds: ids,
        });
        loaded(current);
        const saved = current.linkedChecks;
        if (
          saved?.length !== 2 ||
          !ops.every(
            (op, i) =>
              op.kind === 'checks' &&
              saved[i].sessionId === op.id &&
              op.version === saved[i].version &&
              op.revision === saved[i].revision,
          )
        ) {
          warn('The pair changed. Refresh both reviews before running checks.');
          return;
        }
        ops = ops.map((op, i) => ({ ...op, requestId: saved[i].requestId }));
      }
      const updates = await runLinked(api, ops);
      const next = { ...data },
        out = { ...results };
      updates.forEach((result, i) => {
        const id = ops[i].id;
        out[id] = result;
        if (result.state === 'accepted') next[id] = result.session;
        else if (result.state !== 'uncertain') delete next[id];
      });
      setData(next);
      setResults(out);
      setDraft(undefined);
      edit(false);
      refresh();
    } catch {
      warn('Could not confirm the saved pair. Reopen linked tasks to check it before retrying.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const canCheck = (id: string) =>
    data[id] && available(data[id], caps).checks && results[id]?.state !== 'uncertain';
  const recover = org.linkedChecks?.every((s, i) => s.sessionId === ids[i])
    ? org.linkedChecks.flatMap((entry) => {
        const row = data[entry.sessionId];
        return row &&
          caps.linkedChecks &&
          row.version === entry.version &&
          row.review?.revision === entry.revision &&
          canCheck(row.id)
          ? [
              {
                id: row.id,
                version: row.version,
                kind: 'checks' as const,
                revision: entry.revision,
                requestId: entry.requestId,
                targetId: row.targetId!,
              },
            ]
          : [];
      })
    : [];
  if (loading) return <p><output>Loading reviews…</output></p>;
  return (
    <>
      <div className="link-actions">
        <button
          disabled={busy || editing}
          onClick={() => {
            setLoading(true);
            setResults({});
            setGeneration(generation + 1);
          }}
        >
          <FiRefreshCw /> Refresh
        </button>
        <button
          disabled={busy || editing || !ids.every(canCheck)}
          onClick={() =>
            send(
              ids.map((id) => plan(data[id], caps)),
              true,
            )
          }
        >
          Rerun both checks
        </button>
        {recover.length > 0 && (
          <button disabled={busy || editing} onClick={() => send(recover)}>
            Resume pending checks ({recover.length})
          </button>
        )}
      </div>
      <div className="link-grid">
        {ids.map((id, index) => {
          const session = data[id],
            peer = data[ids[1 - index]],
            result = results[id];
          const retry = result?.state === 'uncertain' ? result.retry : undefined;
          return (
            <article key={id} aria-label={'Review ' + (index + 1)}>
              {result && <div><output>{messages[result.state]}</output></div>}
              {!session ? (
                !result && <p role="alert">Couldn’t load this task. Refresh or check access.</p>
              ) : (
                <>
                  <strong>{session.repository}</strong>
                  <small>
                    {session.host} · {session.branch}
                  </small>
                  {session.github && <PullLink session={session} />}
                  <div>{session.title}</div>
                  <small>
                    {session.model} · {taskStateLabel(session.state)}
                  </small>
                  {session.message && <p>{session.message}</p>}
                  {session.history?.at(-1)?.summary &&
                    session.history.at(-1)?.summary !== session.message && (
                      <details>
                        <summary>Last agent summary</summary>
                        <p>{session.history.at(-1)?.summary}</p>
                      </details>
                    )}
                  {session.review && <Evidence session={session} />}
                  <div className="link-actions">
                    <button disabled={busy || editing || !!retry} onClick={() => open(id)}>
                      Open task
                    </button>
                    {retry ? (
                      <button disabled={busy || editing} onClick={() => send([retry])}>
                        Retry request
                      </button>
                    ) : (
                      <button
                        disabled={busy || editing || !canCheck(id)}
                        onClick={() => send([plan(session, caps)])}
                      >
                        Rerun checks
                      </button>
                    )}
                  </div>
                  {peer &&
                    !retry &&
                    results[peer.id]?.state !== 'uncertain' &&
                    available(session, caps).handoff && (
                      <Handoff
                        api={api}
                        caps={caps}
                        session={session}
                        peer={peer}
                        busy={busy}
                        editing={editing}
                        draft={draft?.id === id ? draft : undefined}
                        change={(v) => {
                          setDraft(v ? { ...v, id } : undefined);
                          edit(!!v);
                        }}
                        submit={(op) => send([op])}
                      />
                    )}
                </>
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}

function Evidence({ session }: Readonly<{ session: CodeSession }>) {
  const checkKey = occurrenceKeys();
  const review = session.review!;
  return (
    <div className="link-evidence">
      <small>
        Saved review · {review.revision.slice(0, 10)}
        {review.truncated ? ' · Incomplete' : ''}
      </small>
      {review.files?.length ? (
        <details>
          <summary>Changed files ({review.files.length})</summary>
          {review.files.map((f) => (
            <div key={f.path}>
              {f.status} · {f.path}
            </div>
          ))}
        </details>
      ) : null}
      {review.checks.length === 0 && <small>No check results for this revision</small>}
      {failuresFirst(review.checks).map((check) => (
        <details key={checkKey(check.name)}>
          <summary>
            <b data-check={check.status}>{check.status}</b> · {check.name}
          </summary>
          <section aria-label={'Check output for ' + check.name}>
            <pre ref={scrollRegion}>
              {check.output.length > 8000
                ? '…' + check.output.slice(-8000)
                : check.output || 'No output recorded.'}
            </pre>
          </section>
        </details>
      ))}
    </div>
  );
}

type Draft = { prompt: string; model: string };

function Handoff({
  api,
  caps,
  session,
  peer,
  busy,
  editing,
  draft,
  change,
  submit,
}: Pick<PairProps, 'api' | 'caps' | 'busy' | 'editing'> & {
  session: CodeSession;
  peer: CodeSession;
  draft?: Draft;
  change: (v?: Draft) => void;
  submit: (op: Operation) => void;
}) {
  const local = available(session, caps).local;
  const state = useWorktreeState(
    api,
    session.id,
    local && draft ? session.review?.revision : undefined,
    0,
    session.version,
    caps.worktreeStatus,
  );
  const models = caps.turnModels && caps.models?.length ? caps.models : [session.model];
  const reasoning = useCodeReasoning(caps, draft?.model, session);
  const summary = peer.history?.at(-1)?.summary;
  if (!draft)
    return (
      <button disabled={busy || editing} onClick={() => change({ prompt: '', model: session.model })}>
        <FiArrowRight /> Prepare handoff here
      </button>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (state === 'current' && draft.prompt.trim() && models.includes(draft.model))
          submit(plan(session, caps, { ...draft, reasoningEffort: reasoning.requested }));
      }}
    >
      <strong>
        Send to {session.repository} · {session.branch}
      </strong>
      <label>
        Instructions{' '}
        <textarea
          rows={5}
          required
          maxLength={4000}
          value={draft.prompt}
          disabled={busy}
          onChange={(e) => change({ ...draft, prompt: e.target.value })}
        />
      </label>
      {peer.state === 'review' && summary && (
        <button
          type="button"
          disabled={busy || !!draft.prompt || summary.length > 4000}
          onClick={() => change({ ...draft, prompt: summary })}
        >
          Insert other task’s summary
        </button>
      )}
      <ModelPicker
        model={draft.model}
        models={models}
        reasoning={reasoning}
        disabled={busy}
        onModel={(model) => change({ ...draft, model })}
      />
      <p>
        Review for private details. This starts a new turn that can edit the destination worktree and run
        checks.
      </p>
      {state !== 'current' && <p><output>{worktreeIssue(state)?.[1] ?? 'Checking worktree…'}</output></p>}
      <div className="link-actions">
        <button type="button" disabled={busy} onClick={() => change()}>
          Cancel
        </button>
        <button type="submit"
          className="primary"
          disabled={busy || state !== 'current' || !draft.prompt.trim() || !models.includes(draft.model)}
        >
          Send handoff
        </button>
      </div>
    </form>
  );
}
