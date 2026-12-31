import { Advice, type AdviceContext } from './Advice';
import { useEffect, useState, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert } from 'react-bootstrap';
import type {
  ActivityContinuity,
  ActivityAction,
  ActivityDestination,
  Delegation,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { Objectives, Preview, type Act, type PlanEdits } from './Planner';
import { Assistance, Results, RoutineEditor } from './Assistance';
import { Delivery, type DeliveryDraft } from './Delivery';
import { Choices } from './Destinations';
import { canLeaveBriefing, useBriefingEdits } from './useBriefingEdits';
import './Briefing.css';

const planningConflict =
  'The briefing changed before your preferences were saved. Review your choices and try again.';

const alertConflict = 'Activity changed before your preferences were saved. Review alerts and learning and try again.';

function conflictMessage(action: ActivityAction['action']) {
  switch (action) {
    case 'settings':
      return alertConflict;
    case 'planning':
      return planningConflict;
    case 'routine':
      return 'Check whether the routine was already saved or the assignment outcome changed.';
    case 'restoreRoutine':
    case 'editRoutine':
    case 'deleteRoutine':
      return 'The routine has changed. Review its latest version before continuing.';
    default:
      return 'The assignment or draft changed. Review the latest version before continuing.';
  }
}

function Library({
  context,
  state,
  act,
  save,
  onEdit,
  editing,
}: Readonly<{
  context?: AdviceContext;
  editing: Map<string, number>;
  onEdit: (id: string, dirty: boolean) => void;
  state: ActivityContinuity;
  act: Act;
  save: (id: string, title: string) => void;
}>) {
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
          {context && r.enabled !== false && (
            <Advice
              key={JSON.stringify([context, r.id, r.version])}
              context={context}
              act={act}
              routineId={r.id}
            />
          )}
          <details className="routine-steps">
            <summary>
              {r.steps.length} {r.steps.length === 1 ? 'step' : 'steps'}
            </summary>
            <ol>
              {r.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </details>
          {state.planning && (
            <RoutineEditor routine={r} act={act} key={editing.get(r.id) ?? r.version ?? 1} onEdit={onEdit} />
          )}
          <div className="briefing-actions">
            {!state.planning && r.enabled !== false && (
              <button onClick={() => void act({ action: 'plan', routineId: r.id })}>Preview checklist</button>
            )}
            <button
              className="routine-delete"
              disabled={editing.has(r.id)}
              onClick={() => {
                if (window.confirm('Delete “' + r.title + '”? Existing assignments will stay.'))
                  void act({ action: 'deleteRoutine', routineId: r.id });
              }}
            >
              Delete routine
            </button>
            {editing.has(r.id) && <small>Save or discard edits before deleting.</small>}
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

interface Props {
  update: number;
  onDirtyChange?: (dirty: boolean) => void;
  assignment?: Delegation;
  scope: ActivityDestination;
  destination: (r: ActivityContinuity['items'][number] & ActivityDestination) => string;
}

export default function Briefing({ assignment, scope, update, destination, onDirtyChange }: Readonly<Props>) {
  const { activityService: api } = useServices();
  const [state, setState] = useState<ActivityContinuity>();
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState<PlanEdits>();
  const [planning, setPlanning] = useState(false);
  const [routine, setRoutine] = useState<{ id: string; title: string }>();
  const [delivery, setDelivery] = useState<DeliveryDraft>();
  const [preferences, setPreferences] = useState<string>();
  const [editing, setEditing] = useState(new Map<string, number>());
  const onEdit = (id: string, dirty: boolean) =>
    setEditing((current) => {
      const next = new Map(current);
      if (dirty) next.set(id, current.get(id) ?? state?.routines.find((r) => r.id === id)?.version ?? 1);
      else next.delete(id);
      return next;
    });
  const dirty = !!(edits || planning || delivery || preferences || routine || editing.size);
  useBriefingEdits(dirty, onDirtyChange);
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
        if ([401, 403, 404].includes(status)) {
          setState(undefined);
          setEdits(undefined);
          setPlanning(false);
          setDelivery(undefined);
          setPreferences(undefined);
          setEditing(new Map());
          setRoutine(undefined);
        }
      });
    return () => controller.abort();
  }, [api, projectId, assistantId, update, busy]);
  const act: Act = async (action) => {
    if (!state || busy || loadError !== undefined) return false;
    if (
      action.action === 'plan' &&
      (state.plan || edits) &&
      !window.confirm('Replace the current draft in this destination?')
    )
      return false;
    if (
      action.action === 'propose' &&
      !canLeaveBriefing(planning || !!delivery || !!preferences || !!routine || !!editing.size)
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
      if (action.action === 'discard' || action.action === 'plan') setEdits(undefined);
      if (action.action === 'deleteRoutine') onEdit(action.routineId, false);
      if (!result.planning) setPreferences(undefined);
      setState(result);
      setNotice(action.action === 'plan' ? 'Plan ready for review.' : 'Changes saved.');
      if (action.action === 'plan') requestAnimationFrame(() => preview.current?.focus());
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(
        status === 409
          ? conflictMessage(action.action)
          : status === 400
            ? 'Check the steps, timing and permission level. Choose distinct steps.'
            : 'Couldn’t complete this action. Check access and review the latest state.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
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
      {error && (error !== planningConflict || preferences === JSON.stringify(state.planning)) && (
        <Alert variant="warning">{error}</Alert>
      )}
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
            {"Routine name"}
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
          {assignment.status === 'completed' && !assignment.needsYou && (
            <button onClick={() => save(assignment.id, assignment.title)}>Save as routine</button>
          )}
        </div>
      ) : (
        <section className="activity-card">
          <Choices scope={scope} dirty={dirty} />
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
              {state.total > 3 ? 'Mark all ' + state.total + ' reviewed' : 'Mark reviewed'}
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
          <Results state={state} act={act} />
          {state.planning && (
            <Assistance
              key={preferences ?? JSON.stringify(state.planning)}
              options={state.planning}
              act={act}
              onEdit={(base) => {
                setPreferences(base);
                if (error === planningConflict) setError('');
              }}
            />
          )}
          <Delivery
            draft={delivery}
            onChange={(draft) => {
              if (error === alertConflict) setError('');
              setDelivery(draft);
            }}
            state={state}
            act={act}
            scope={assistantId ? 'assistant' : projectId ? 'project' : 'personal'}
          />
        </section>
      )}
      <div className="briefing-preview" tabIndex={-1} ref={preview}>
        <Preview
          context={state.contextualAdvice ? { ...scope, revision: state.revision } : undefined}
          plan={!assignment || state.plan?.sourceId === assignment.id ? state.plan : undefined}
          act={act}
          edits={edits}
          onChange={setEdits}
        />
      </div>
      {!assignment && (
        <div className="activity-detail">
          <Objectives links={state.linkableGoals} goals={state.goals} act={act} onDirty={setPlanning} />
          <Library
            context={state.contextualAdvice ? { ...scope, revision: state.revision } : undefined}
            editing={editing}
            onEdit={onEdit}
            state={state}
            act={act}
            save={save}
          />
        </div>
      )}
    </fieldset>
  );
}
