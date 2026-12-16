import { useEffect, useState, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from 'react-bootstrap';
import type {
  ActivityContinuity,
  AssignmentAlerts,
  ActivityDestination,
  Delegation,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { Objective, Planner, Preview, type Act } from './Planner';
import './Briefing.css';

function Delivery({ state, act, assistant }: { state: ActivityContinuity; act: Act; assistant: boolean }) {
  const [alerts, setAlerts] = useState(state.alerts);
  const [learning, setLearning] = useState(state.learning);
  return (
    <details className="briefing-options">
      <summary>Alerts and learning</summary>
      <label>
        Assignment alerts
        <select
          value={alerts}
          onChange={(e) => setAlerts(e.target.value as AssignmentAlerts)}
          disabled={assistant}
        >
          <option value="inbox">Inbox only</option>
          <option value="important">Decisions and issues</option>
          <option value="all">Decisions, issues and completions</option>
        </select>
      </label>
      <p>
        {assistant
          ? 'Assistant updates stay in your inbox.'
          : 'Enable push in Insights for device alerts. Projects also need source access and project alerts. Personal calls require voice and spoken briefings. Quiet hours, availability and daily limits apply.'}{' '}
        <Link to="/insights?view=settings">Insights settings</Link>
      </p>
      <label className="briefing-check">
        <input type="checkbox" checked={learning} onChange={(e) => setLearning(e.target.checked)} />
        Learn from future assignments here
      </label>
      <p>
        {!learning && state.learning
          ? 'Saving will clear lessons and suggestions. Your saved routines stay.'
          : 'Use outcomes and feedback to suggest steps and routines in this destination. Permissions stay unchanged.'}
      </p>
      <button
        disabled={alerts === state.alerts && learning === state.learning}
        onClick={() => void act({ action: 'settings', alerts, learning })}
      >
        Save preferences
      </button>
    </details>
  );
}

function Library({
  state,
  act,
  save,
}: {
  state: ActivityContinuity;
  act: Act;
  save: (id: string, title: string) => void;
}) {
  return (
    <section className="activity-card">
      <h2>Routines</h2>
      {!state.routines.length && (
        <p>Save a successful assignment as a starting point. Every run needs a new review.</p>
      )}
      {state.routines.map((r) => (
        <details key={r.id}>
          <summary>
            {r.title} · {r.uses} {r.uses === 1 ? 'proposal' : 'proposals'}
          </summary>
          <ol>
            {r.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          <div className="briefing-actions">
            <button onClick={() => void act({ action: 'plan', routineId: r.id })}>Use routine</button>
            <button
              onClick={() => {
                if (window.confirm('Delete this routine? Existing assignments will stay.'))
                  void act({ action: 'deleteRoutine', routineId: r.id });
              }}
            >
              Delete
            </button>
          </div>
        </details>
      ))}
      {state.suggestions.map((s) => (
        <article key={s.assignmentId}>
          <Link to={'/activity/' + s.assignmentId}>{s.title}</Link>
          <p>{s.detail}</p>
          <button onClick={() => save(s.assignmentId, s.title)}>Save routine</button>
        </article>
      ))}
      {state.learning && (
        <details>
          <summary>Lessons from outcomes ({state.lessons.length})</summary>
          {!state.lessons.length && <p>Lessons appear after you finish new assignments here.</p>}
          {state.lessons.map((l) => (
            <article key={l.id}>
              <Link to={'/activity/' + l.assignmentId}>{l.title}</Link>
              <p>{l.detail}</p>
              <small>{new Date(l.createdAt).toLocaleString()}</small>{' '}
              <button onClick={() => void act({ action: 'forget', lessonId: l.id })}>Forget lesson</button>
            </article>
          ))}
        </details>
      )}
    </section>
  );
}

function Choices({ scope, refresh }: { scope: ActivityDestination; refresh: number }) {
  const { insightsService } = useServices();
  const [unavailable, setUnavailable] = useState(false);
  const [sources, setSources] = useState<{ id: string; label: string; kind: string }[]>([]);
  const [params, update] = useSearchParams();
  useEffect(() => {
    const controller = new AbortController();
    void insightsService
      .sources({ destinationsOnly: true, signal: controller.signal })
      .then(({ sources }) => {
        if (controller.signal.aborted) return;
        setUnavailable(false);
        setSources(sources);
      })
      .catch(() => {
        if (!controller.signal.aborted) setUnavailable(true);
      });
    return () => controller.abort();
  }, [insightsService, refresh]);
  const select = (kind: 'project' | 'assistant', value?: string) => {
    const options = sources.filter((s) => s.kind === kind);
    if (!options.length && !value) return null;
    return (
      <label>
        {kind === 'project' ? 'Project' : 'Assistant'}
        <select
          value={value ?? ''}
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set(kind + 'Id', e.target.value);
            else next.delete(kind + 'Id');
            update(next);
          }}
        >
          <option value="">{kind === 'project' ? 'Personal' : 'Built-in GAIA'}</option>
          {value && !options.some((s) => s.id === kind + ':' + value) && (
            <option value={value}>Current {kind}</option>
          )}
          {options.map((option) => (
            <option key={option.id} value={option.id.slice(kind.length + 1)}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  };
  if (unavailable) return <small>Couldn’t load the destination list. Refresh Activity to try again.</small>;
  if (!sources.length && !scope.projectId && !scope.assistantId) return null;
  return (
    <div className="briefing-actions">
      {select('project', scope.projectId)}
      {select('assistant', scope.assistantId)}
    </div>
  );
}

interface Props {
  update: number;
  assignment?: Delegation;
  scope: ActivityDestination;
  destination: (r: ActivityContinuity['items'][number] & ActivityDestination) => string;
}

export default function Briefing({ assignment, scope, update, destination }: Props) {
  const { activityService: api } = useServices();
  const [state, setState] = useState<ActivityContinuity>();
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const [loadError, setLoadError] = useState<number>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const navigate = useNavigate();
  const preview = useRef<HTMLDivElement>(null);
  const { projectId, assistantId } = scope;
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  useEffect(() => {
    if (busy) return;
    const run = ++request.current;
    const controller = new AbortController();
    void api
      .continuity({ projectId, assistantId }, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted && request.current === run) {
          setLoadError(undefined);
          setState(value);
        }
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted || request.current !== run) return;
        const status = (e as { status?: number }).status ?? 0;
        setLoadError(status);
        if ([401, 403, 404].includes(status)) setState(undefined);
      });
    return () => controller.abort();
  }, [api, projectId, assistantId, update, busy]);
  const act: Act = async (action) => {
    if (!state || busy || loadError !== undefined) return false;
    if (
      action.action === 'plan' &&
      state.plan &&
      !window.confirm('Replace the current draft in this destination?')
    )
      return false;
    setBusy(true);
    setError('');
    setNotice('');
    const run = ++request.current;
    try {
      const result = await api.updateContinuity({ ...scope, revision: state.revision, ...action });
      if (run !== request.current) return false;
      if (result.proposalId) {
        navigate('/activity/' + result.proposalId);
        return true;
      }
      setState(result);
      setNotice(action.action === 'plan' ? 'Plan ready for review.' : 'Changes saved.');
      if (action.action === 'plan') requestAnimationFrame(() => preview.current?.focus());
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(
        status === 409
          ? action.action === 'routine'
            ? 'Check whether the routine was already saved or the assignment outcome changed.'
            : 'The assignment or draft changed. Review the latest version before continuing.'
          : status === 400
            ? 'Check the steps, timing and permission level. Choose distinct steps.'
            : 'Couldn’t complete this action. Check access and review the latest state.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  const [routine, setRoutine] = useState<{ id: string; title: string }>();
  const routineName = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (routine?.id) routineName.current?.focus();
  }, [routine?.id]);
  const save = (id: string, title: string) => setRoutine({ id, title: title.slice(0, 200) });
  const confirmRoutine = async () => {
    if (!routine) return;
    try {
      const a = assignment ?? (await api.get(routine.id));
      if (
        await act({
          action: 'routine',
          title: routine.title.trim(),
          assignmentId: a.id,
          assignmentRevision: a.revision,
        })
      )
        setRoutine(undefined);
    } catch {
      setError('The source is unavailable.');
    }
  };
  if (!state) {
    if (assignment && loadError === 404) return null;
    if (loadError === undefined) return <p role="status">Loading briefing…</p>;
    return (
      <Alert variant="warning">
        {loadError === 404
          ? 'This briefing is unavailable. Check the server version and your access to this destination.'
          : 'Couldn’t load this briefing. Check your access or refresh Activity.'}{' '}
        <Link to="/activity">View current activity</Link>
      </Alert>
    );
  }
  return (
    <fieldset className="briefing" disabled={busy || loadError !== undefined} aria-busy={busy}>
      {loadError !== undefined && (
        <Alert variant="warning">Showing the last update. Refresh Activity to resume editing.</Alert>
      )}
      {error && <Alert variant="warning">{error}</Alert>}
      {notice && loadError === undefined && <p role="status">{notice}</p>}
      {routine && (
        <form
          className="activity-card"
          onSubmit={(e) => {
            e.preventDefault();
            void confirmRoutine();
          }}
        >
          <label>
            Routine name
            <input
              ref={routineName}
              maxLength={200}
              required
              value={routine.title}
              onChange={(e) => setRoutine({ ...routine, title: e.target.value })}
            />
          </label>
          <p>Only the steps are reusable. Check current targets and permissions each time.</p>
          <div className="briefing-actions">
            <button type="submit" className="activity-primary" disabled={!routine.title.trim()}>
              Create routine
            </button>
            <button type="button" onClick={() => setRoutine(undefined)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {assignment ? (
        <div className="briefing-actions">
          <button
            onClick={() =>
              void act({
                action: 'plan',
                assignmentId: assignment.id,
                assignmentRevision: assignment.revision,
              })
            }
          >
            Replan
          </button>
          {assignment.status === 'completed' && (
            <button onClick={() => save(assignment.id, assignment.title)}>Save as routine</button>
          )}
        </div>
      ) : (
        <section className="activity-card">
          <Choices scope={scope} refresh={update} />
          <div className="briefing-heading">
            <div>
              <h2>{state.since ? 'Since your last check' : 'Your first briefing'}</h2>
              <small>
                {!projectId && !assistantId && 'Personal · '}
                {state.since && new Date(state.since).toLocaleString() + ' · '}
                {state.total} {state.total === 1 ? 'update' : 'updates'} ·{' '}
                {assistantId || state.alerts === 'inbox'
                  ? 'Inbox only'
                  : state.alerts === 'important'
                    ? 'Decisions and issues'
                    : 'All assignment alerts'}
              </small>
            </div>
            <button
              disabled={!!state.partial.length || !state.total}
              onClick={() => void act({ action: 'seen', asOf: state.asOf })}
            >
              Mark reviewed
            </button>
          </div>
          {!!state.partial.length && (
            <Alert variant="warning">
              Missing updates from {state.partial.map((s) => (s === 'insight' ? 'Insights' : s)).join(', ')}.{' '}
              {state.partial.includes('insight') && (
                <>
                  Check your sources in <Link to="/insights?view=settings">Insights settings</Link>.{' '}
                </>
              )}
              Refresh before marking reviewed.
            </Alert>
          )}
          {!state.total && !state.partial.length && (
            <p>No new activity in this destination. Decisions stay here until resolved.</p>
          )}
          {state.items.map((r) => (
            <Link className="briefing-item" key={r.id} to={destination({ ...r, ...scope })}>
              <span className="activity-type">
                {r.source === 'delegation' ? 'Assignment' : r.source} · {r.reason}
              </span>
              <strong>{r.title}</strong>
              <time dateTime={r.updatedAt}>{new Date(r.updatedAt).toLocaleString()}</time>
              <p>{r.detail}</p>
            </Link>
          ))}
          {state.total > state.items.length && (
            <small>Showing three highlights. Review the remaining updates in Activity and Insights.</small>
          )}
          <Delivery
            key={String(state.learning) + state.alerts}
            state={state}
            act={act}
            assistant={!!assistantId}
          />
        </section>
      )}
      <div className="briefing-preview" tabIndex={-1} ref={preview}>
        {state.plan && (!assignment || state.plan.sourceId === assignment.id) && (
          <Preview key={state.plan.id} plan={state.plan} act={act} />
        )}
      </div>
      {!assignment && (
        <div className="activity-detail">
          <div>
            {state.goals.map((g) => (
              <Objective key={g.id} goal={g} act={act} />
            ))}
            <Planner act={act} />
          </div>
          <Library state={state} act={act} save={save} />
        </div>
      )}
    </fieldset>
  );
}
