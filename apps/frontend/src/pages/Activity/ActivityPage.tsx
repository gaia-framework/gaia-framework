import Briefing from './continuity/Briefing';
import { canLeaveBriefing } from './continuity/useBriefingEdits';
import { OwnerControls } from './OwnerControls';
import { useState, useEffect, useContext, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import TimelineOutlined from '@mui/icons-material/TimelineOutlined';
import ArrowForwardIosRounded from '@mui/icons-material/ArrowForwardIosRounded';
import Refresh from '@mui/icons-material/Refresh';
import { Alert, Spinner } from 'react-bootstrap';
import type {
  ActivityItem,
  ActivitySection,
  ActivityPage as Feed,
  DelegationCapabilities,
  Delegation,
} from '@gaia-framework/browser-sdk';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { UserEventsContext } from '../../contexts/UserEventsContext';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import Assignment from './Assignment';
import NewAssignment from './NewAssignment';
import '../Tasks/TasksPage.css';
import './Activity.css';

const sections = { now: 'Now', monitoring: 'Monitoring', history: 'History' };
function assignmentPath(params: URLSearchParams) {
  const destination = new URLSearchParams();
  for (const field of ['projectId', 'assistantId']) {
    const id = params.get(field);
    if (id) destination.set(field, id);
  }
  return destination.size ? '/activity/new?' + destination : '/activity/new';
}

function destination(
  r: Pick<ActivityItem, 'source' | 'sourceId' | 'projectId' | 'assistantId' | 'conversationId'>,
) {
  const scope = new URLSearchParams({ view: 'goals' });
  if (r.projectId) scope.set('projectId', r.projectId);
  if (r.assistantId) scope.set('assistantId', r.assistantId);
  const id = encodeURIComponent(r.sourceId);
  switch (r.source) {
    case 'task':
      return '/tasks?view=all';
    case 'watcher':
      return '/watchers?watcher=' + id;
    case 'workflow':
      return '/workflow-executions/' + id;
    case 'insight':
      return '/insights/' + id;
    case 'goal':
      return '/insights?' + scope;
    case 'run':
      return '/conversations/' + encodeURIComponent(r.conversationId ?? '');
    default:
      return '/activity/' + id;
  }
}
function ActivityList({ feed, section, more }: Readonly<{ feed: Feed; section: ActivitySection; more: () => void }>) {
  return (
    <>
      <p className="activity-muted" role="status">
        {feed.needsYou} {feed.needsYou === 1 ? 'item needs' : 'items need'} your attention · {feed.active}{' '}
        active · Updated {new Date(feed.asOf).toLocaleTimeString()}
      </p>
      {feed.partial.length > 0 && (
        <Alert variant="warning">Couldn’t refresh {feed.partial.join(', ')}. Totals may be incomplete.</Alert>
      )}
      {feed.items.length === 0 ? (
        <div className="activity-empty">
          <TimelineOutlined />
          <h2>
            {
              {
                now: 'Nothing needs attention right now',
                monitoring: 'No background checks yet',
                history: 'No finished work yet',
              }[section]
            }
          </h2>
          <p>
            {
              {
                now: 'See Monitoring for scheduled work and ongoing checks.',
                monitoring: 'Delegate a goal or set up a task or watcher.',
                history: 'Completed, stopped and failed work appears here.',
              }[section]
            }
          </p>
        </div>
      ) : (
        <ul className="activity-list">
          {feed.items.map((r) => (
            <li key={r.id}>
              <Link to={destination(r)}>
                <div>
                  <span className="activity-type">{r.source === 'delegation' ? 'Assignment' : r.source}</span>
                  <h2>{r.title}</h2>
                  <p>{r.detail}</p>
                  {r.nextCheckAt && <small>Next check {new Date(r.nextCheckAt).toLocaleString()}</small>}
                </div>
                <div className="activity-state">
                  <span data-review={r.needsYou}>{r.status.replaceAll('_', ' ')}</span>
                  {!!r.total && (
                    <small>
                      {r.done} of {r.total} steps
                    </small>
                  )}
                </div>
                <ArrowForwardIosRounded fontSize="inherit" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {feed.nextCursor && <button onClick={more}>Next page</button>}
    </>
  );
}

function Workspace({ owner, id }: Readonly<{ owner?: string; id?: string }>) {
  const { activityService: api } = useServices();
  const { theme } = useTheme();
  const [params, setParams] = useSearchParams();
  const choice = params.get('section');
  const section: ActivitySection = choice === 'history' || choice === 'monitoring' ? choice : 'now';
  const briefing = choice === 'briefing';
  const [dirty, setDirty] = useState(false);
  const choose = (key: string) => {
    if (canLeaveBriefing(dirty)) setParams({ section: key });
  };
  const cursor = params.get('cursor') || undefined;
  const [feed, setFeed] = useState<Feed>();
  const [caps, setCaps] = useState<DelegationCapabilities>();
  const [assignment, setAssignment] = useState<Delegation>();
  const [error, setError] = useState('');
  const [update, setUpdate] = useState(0);
  const [confirmUnfreeze, setConfirmUnfreeze] = useState(false);
  const [claim, setClaim] = useState(false);
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const events = useContext(UserEventsContext);
  const refresh = useCallback(() => setUpdate((n) => n + 1), []);
  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const timer = setInterval(visible, 30000);
    const unsubscribe = events?.subscribe((event) => {
      if (event.userId === owner && event.type === 'activity.changed') visible();
    });
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      unsubscribe?.();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', refresh);
    };
  }, [events, owner, refresh]);
  useEffect(() => {
    const controller = new AbortController(),
      opts = { signal: controller.signal };
    async function load() {
      const capability = await api.capabilities(opts);
      if (!controller.signal.aborted) setCaps(capability);
      if (id && id !== 'new') {
        const latest = await api.get(id, opts);
        if (!controller.signal.aborted)
          setAssignment((old) =>
            old && old.id === latest.id && old.revision > latest.revision ? old : latest,
          );
      } else if (!id && !briefing) {
        const next = await api.list(section, cursor, opts);
        if (cursor && next.nextCursor === cursor) throw new Error('Repeated activity cursor');
        if (!controller.signal.aborted) setFeed(next);
      }
      if (!controller.signal.aborted) setError('');
    }
    void load().catch(() => {
      if (!controller.signal.aborted) {
        setError('Couldn’t load this activity. Check access or refresh.');
        setAssignment(undefined);
        setFeed(undefined);
      }
    });
    return () => controller.abort();
  }, [api, section, cursor, id, update, briefing]);
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [policySaved, setPolicySaved] = useState(false);
  async function freeze() {
    if (!caps) return;
    if (caps.frozen && !confirmUnfreeze) {
      setConfirmUnfreeze(true);
      return;
    }
    try {
      const current = await api.policy(!caps.frozen, caps.policyRevision);
      setCaps(current);
      setConfirmUnfreeze(false);
      refresh();
    } catch {
      setError('Couldn’t update permissions. Refresh and check the current setting.');
    }
  }
  return (
    <main data-bs-theme={theme} className={'activity-page tasks-page workspace-page-scroll ' + theme}>
      <div className="workspace-page-body">
        {id && <Link to="/activity">← All activity</Link>}
        <WorkspacePageHeader
          title={id === 'new' ? 'Delegate a goal' : id ? 'Assignment' : 'Activity'}
          icon={<TimelineOutlined />}
          description={id ? undefined : 'See what GAIA is doing, what needs your input and what finished.'}
        >
          {!id && <Link to="/desk">Desk</Link>}
          {id !== 'new' && (
            <button onClick={refresh} aria-label="Refresh activity">
              <Refresh fontSize="small" />
            </button>
          )}
          {!id &&
            caps?.enabled &&
            caps.dailyChangeLimit != null &&
            (caps.mode === 'execute' || caps.contextAvailable) && (
              <button
                aria-expanded={editingPolicy}
                onClick={() => {
                  setEditingPolicy(!editingPolicy);
                  setPolicySaved(false);
                }}
              >
                Controls
              </button>
            )}
          {!id && caps?.mode === 'execute' && (
            <button onClick={() => void freeze()}>
              {caps.frozen ? (confirmUnfreeze ? 'Confirm unfreeze' : 'Unfreeze changes') : 'Freeze changes'}
            </button>
          )}
          {!id && caps?.context && (
            <button aria-expanded={claim} onClick={() => setClaim(!claim)}>
              Use a code
            </button>
          )}
          {!id && caps?.enabled && (
            <button
              className="activity-primary"
              onClick={() => {
                if (canLeaveBriefing(dirty)) navigate(briefing ? assignmentPath(params) : '/activity/new');
              }}
            >
              Delegate a goal
            </button>
          )}
        </WorkspacePageHeader>
        {caps?.frozen && (
          <Alert variant="warning">
            Changes are frozen across this account. Monitoring continues. Previously dispatched work can still
            finish.{' '}
            {confirmUnfreeze &&
              'Unfreezing allows you to approve new actions again. Check any waiting plans first.'}
          </Alert>
        )}
        {!id && editingPolicy && caps && (
          <OwnerControls
            caps={caps}
            saved={(next) => {
              setCaps(next);
              setEditingPolicy(false);
              setPolicySaved(true);
              setClaim(false);
              setCode('');
              refresh();
            }}
          />
        )}
        {policySaved && <p role="status">Delegation controls saved.</p>}
        {error && <Alert variant="warning">{error}</Alert>}
        {claim && caps?.context && (
          <form
            className="activity-card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!canLeaveBriefing(dirty)) return;
              void api
                .claim(code.trim())
                .then((a) => navigate('/activity/' + a.id))
                .catch(() => setError('That code is unavailable. Generate a new code on your other device.'));
            }}
          >
            <label>
              {"One-time code from another device"}
              <input required autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <button type="submit">Open assignment</button>
          </form>
        )}
        {!id && (
          <nav className="tasks-filters" aria-label="Activity views">
            {caps?.enabled && (
              <button
                aria-pressed={briefing}
                onClick={() => {
                  if (!briefing) choose('briefing');
                }}
              >
                Briefing
              </button>
            )}
            {Object.entries(sections).map(([key, name]) => (
              <button key={key} aria-pressed={!briefing && section === key} onClick={() => choose(key)}>
                {name}
              </button>
            ))}
          </nav>
        )}
        {id === 'new' && caps && <NewAssignment caps={caps} />}
        {assignment && caps && (
          <Assignment
            data={assignment}
            caps={caps}
            context={caps.context}
            update={(latest) =>
              setAssignment((old) => (old && old.revision > latest.revision ? old : latest))
            }
            refresh={refresh}
          />
        )}
        {!id && briefing && caps?.enabled && (
          <Briefing
            onDirtyChange={setDirty}
            update={update}
            destination={destination}
            scope={{
              projectId: params.get('projectId') || undefined,
              assistantId: params.get('assistantId') || undefined,
            }}
          />
        )}
        {assignment &&
          caps?.enabled &&
          ['completed', 'failed', 'expired', 'paused', 'stopped'].includes(assignment.status) && (
            <Briefing
              update={update}
              destination={destination}
              assignment={assignment}
              scope={{ projectId: assignment.projectId, assistantId: assignment.assistantId }}
            />
          )}
        {!id && briefing && caps && !caps.enabled && <p>Briefings are unavailable on this server.</p>}
        {!id && feed && (
          <ActivityList
            feed={feed}
            section={section}
            more={() => setParams({ section, cursor: feed.nextCursor! })}
          />
        )}
        {!briefing && !error && !feed && !assignment && id !== 'new' && (
          <Spinner role="status" aria-label="Loading activity" />
        )}
      </div>
    </main>
  );
}
export default function ActivityPage() {
  const { currentUser } = useAuth();
  const { id } = useParams();
  const [query] = useSearchParams();
  return (
    <Workspace key={[currentUser?.id, id, query.toString()].join('/')} id={id} owner={currentUser?.id} />
  );
}
