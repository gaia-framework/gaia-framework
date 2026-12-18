import { useInsightRefresh } from './useInsightRefresh';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import TipsAndUpdatesOutlinedIcon from '@mui/icons-material/TipsAndUpdatesOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import { Alert, Button, Modal, Spinner } from 'react-bootstrap';
import useMediaQuery from '@mui/material/useMediaQuery';
import type {
  InsightPreferences,
  InsightStatus,
  InsightSource,
  InsightPage,
  InsightCatchUp,
  InsightQuiet,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useAuth } from '../../hooks/useAuth';
import { useTheme } from '../../hooks/useTheme';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { automaticSources } from './settings/setup';
import InsightSettings from './InsightSettings';
import GoalsView from './continuity/GoalsView';
import type { InsightContinuity, InsightContinuityChange } from '@gaia-framework/browser-sdk';
import InsightCard from './InsightCard';
import { CatchUp, QuietView } from './VisitViews';
import InsightHistory from './InsightHistory';
import '../Tasks/TasksPage.css';
import './Insights.css';

const views = {
  inbox: 'Inbox',
  'catch-up': 'Since my last visit',
  briefing: 'Briefing',
  goals: 'Goals & learning',
  history: 'History',
  settings: 'Settings',
};

function InsightViews({
  view,
  review,
  goals,
  choose,
}: Readonly<{ view: string; review: boolean; goals: boolean; choose: (key: string) => void }>) {
  const compact = useMediaQuery('(max-width: 38rem)');
  const options = Object.entries(views)
    .filter(([key]) => key !== 'goals' || goals || view === 'goals')
    .filter(([key]) => key !== 'catch-up' || review || view === 'catch-up');
  if (compact) {
    return (
      <label className="insight-view-select">
        View
        <select aria-label="Insight view" value={view} onChange={(event) => choose(event.target.value)}>
          {options.map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
          {view === 'quiet' && <option value="quiet">Why was GAIA quiet?</option>}
        </select>
      </label>
    );
  }
  return (
    <nav className="tasks-filters" aria-label="Insight views">
      {options.map(([key, title]) => (
        <button
          type="button"
          key={key}
          className={'insight-view-' + key}
          aria-pressed={view === key}
          onClick={() => choose(key)}
        >
          {title}
        </button>
      ))}
    </nav>
  );
}

type Data = {
  settingsOffline?: boolean;
  continuity?: InsightContinuity;
  status: InsightStatus;
  prefs: InsightPreferences;
  sources: InsightSource[];
  page: InsightPage;
  catchUp?: InsightCatchUp;
  quiet?: InsightQuiet;
};

function historicalDestination(data: Data, project?: string, assistant?: string) {
  const { prefs, status, sources } = data;
  if (!status.available || status.shadow || !prefs.enabled || prefs.paused) return;
  if (
    !prefs.categories.includes('commitment') ||
    !prefs.sources.some((id) => id === 'memory' || id === 'learned')
  )
    return;
  const label = (id: string) => prefs.sources.includes(id) && sources.find((s) => s.id === id)?.label;
  const projectName = project ? label('project:' + project) : 'Personal';
  const assistantName = assistant ? label('assistant:' + assistant) : 'GAIA';
  return projectName && assistantName ? projectName + ' · ' + assistantName : undefined;
}
function missingSetup({ prefs, sources }: Data) {
  if (!automaticSources(prefs.sources, sources).length) return 'sources';
  if (!prefs.categories.length) return 'topics';
}

function Health({ data }: { data: Data }) {
  const { status, prefs } = data;
  if (!status.available) return <p>Insights are unavailable on this server.</p>;
  if (status.shadow)
    return (
      <p>
        {status.serverShadow === false ? 'Preview only is on.' : 'Evaluation mode is on.'} No suggestions or
        alerts are delivered.
      </p>
    );
  if (!prefs.enabled) return <p>Insights are off. Choose the sources you want GAIA to check in Settings.</p>;
  if (prefs.paused) return <p>Checks are paused. You can resume them in Settings.</p>;
  const missing = missingSetup(data);
  if (missing)
    return (
      <p role="status">
        {missing === 'sources'
          ? 'Choose a source to start automatic checks.'
          : 'Choose a topic to start automatic checks.'}
      </p>
    );
  if (!status.running) return <p role="status">Waiting for the background worker. Updates may be delayed.</p>;
  return (
    <p className="insight-muted insight-health" role="status">
      Checks are running
      {status.oldestDueSeconds ? ' · Oldest check waiting ' + status.oldestDueSeconds + 's' : ''}
    </p>
  );
}
export default function InsightsPage() {
  const { currentUser } = useAuth();
  const { id } = useParams();
  const [query] = useSearchParams();
  const back = useRef<ReturnPoint | null>(null);
  return (
    <OwnedInsights
      key={[currentUser?.id, id, query.toString()].join('/')}
      id={id}
      params={query}
      back={back}
    />
  );
}

type ReturnPoint = { owner?: string; query: string; item: string; offset: number };

function returnQuery(params: URLSearchParams, item?: InsightPage['items'][number]) {
  // Push links carry only a card ID. Resolve their destination after the
  // authenticated read. In-app links retain the original review and cursor.
  if (!item || params.has('view') || params.has('projectId') || params.has('assistantId'))
    return params.toString();
  const back = new URLSearchParams(params);
  back.delete('notificationId');
  if (item.projectId) back.set('projectId', item.projectId);
  if (item.assistantId) back.set('assistantId', item.assistantId);
  return back.toString();
}

function useEvidenceReturn(
  back: RefObject<ReturnPoint | null>,
  loaded: boolean,
  owner: string | undefined,
  query: string,
  id?: string,
) {
  const container = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (id || !loaded) return;
    const saved = back.current;
    back.current = null;
    const page = container.current;
    if (!page || !saved || saved.owner !== owner || saved.query !== query) return;
    const link = Array.from(page.querySelectorAll<HTMLAnchorElement>('a[data-insight-detail]')).find(
      (node) => node.dataset.insightDetail === saved.item,
    );
    if (!link) return;
    const evidence = link.closest('details');
    if (evidence) evidence.open = true;
    page.scrollTop = saved.offset;
    link.focus({ preventScroll: true });
    const rect = link.getBoundingClientRect();
    const viewport = page.getBoundingClientRect();
    if (rect.top < viewport.top || rect.bottom > viewport.bottom) link.scrollIntoView({ block: 'center' });
  }, [back, loaded, owner, query, id]);
  function remember(e: React.MouseEvent<HTMLElement>) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const item =
      e.target instanceof Element &&
      e.target.closest<HTMLAnchorElement>('a[data-insight-detail]')?.dataset.insightDetail;
    if (item) back.current = { owner, query, item, offset: e.currentTarget.scrollTop };
  }
  return { ref: container, onClickCapture: remember };
}

function OwnedInsights({
  id,
  params,
  back,
}: {
  id?: string;
  params: URLSearchParams;
  back: RefObject<ReturnPoint | null>;
}) {
  const { insightsService: api, activityService } = useServices();
  const [canDelegate, setCanDelegate] = useState(false);
  const { theme } = useTheme();
  const [data, setData] = useState<Data>();
  const { currentUser } = useAuth();
  useEffect(() => {
    setCanDelegate(false);
    if (!activityService || !currentUser) return;
    const controller = new AbortController();
    void activityService.capabilities({ signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setCanDelegate(result.enabled); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activityService, currentUser]);
  const [error, setError] = useState('');
  const [message, notify] = useState('');
  const [busy, setBusy] = useState(false);
  const saveWarning = useRef<HTMLDivElement>(null);
  const [editingRevision, setEditingRevision] = useState<number>();
  const [pendingView, setPendingView] = useState<URLSearchParams>();
  useEffect(() => {
    if (editingRevision === undefined) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [editingRevision]);
  const [clearing, setClearing] = useState(false);
  const returnPoint = useEvidenceReturn(back, !!data, currentUser?.id, params.toString(), id);
  const [, navigate] = useSearchParams();
  const view = id ? 'detail' : (params.get('view') ?? 'inbox');
  const projectId = params.get('projectId') || undefined,
    assistantId = params.get('assistantId') || undefined;
  const cursor = params.get('after') || undefined;
  const scope = { projectId, assistantId };
  const { changed, reload, update } = useInsightRefresh(currentUser?.id, view === 'settings');
  useEffect(() => {
    const controller = new AbortController(),
      opts = { signal: controller.signal };
    const filter = { projectId, assistantId, after: cursor, history: view === 'history' };
    async function load() {
      const status = await api.status(opts);
      const prefs = await api.preferences(opts);
      const catalog = view === 'settings' ? await api.sources(opts) : { sources: [] };
      if (
        view !== 'settings' &&
        prefs.sources.some((id) => id.startsWith('assistant:') || id.startsWith('project:'))
      ) {
        const { sources } = await api.sources({ ...opts, destinationsOnly: true });
        catalog.sources = sources.filter((s) => s.kind === 'project' || s.kind === 'assistant');
      }
      let page: InsightPage = { items: [], nextCursor: null };
      const destination = { projectId, assistantId };
      const catchUp =
        view === 'catch-up' && status.reviewEnabled ? await api.catchUp(destination, opts) : undefined;
      const quiet = view === 'quiet' && status.reviewEnabled ? await api.quiet(destination, opts) : undefined;
      const continuity =
        view === 'goals' &&
        status.continuityEnabled &&
        status.available &&
        prefs.enabled &&
        !prefs.paused &&
        !status.shadow
          ? await api.continuity(destination, opts)
          : undefined;
      if (id) page.items = [await api.get(id, opts)];
      else if (view === 'briefing') page = await api.briefing(filter, opts);
      else if (!['goals', 'settings', 'catch-up', 'quiet'].includes(view))
        page = await api.list(filter, opts);
      if (!controller.signal.aborted) {
        setError('');
        setData({ status, prefs, sources: catalog.sources, page, catchUp, quiet, continuity });
      }
    }
    void load().catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        // Keep this owner's in-progress form mounted on a failed background
        // refresh. A new successful read must reconcile its revision before save.
        if (view === 'settings' && reason instanceof TypeError) {
          setData((previous) => previous && { ...previous, settingsOffline: true });
          setError('Could not refresh settings. Reconnect and reload before saving.');
          return;
        }
        setData(undefined);
        setEditingRevision(undefined);
        setError(
          id
            ? 'This item is no longer available.'
            : 'Insights could not be loaded. Check your connection and server version.',
        );
      }
    });
    return () => controller.abort();
  }, [api, projectId, assistantId, view, id, update, cursor]);
  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    notify('');
    try {
      notify(await work());
      changed();
    } catch {
      setError('Unable to save this change. Reload to review the current settings.');
      requestAnimationFrame(() => saveWarning.current?.focus());
    } finally {
      setBusy(false);
    }
  }
  async function saveContinuity(action: InsightContinuityChange, revision = data?.continuity?.revision) {
    if (busy || revision === undefined) return false;
    setBusy(true);
    setError('');
    try {
      const current = await api.updateContinuity({ ...scope, ...action, revision });
      setData(
        (previous) =>
          previous && {
            ...previous,
            continuity: current,
            prefs: {
              ...previous.prefs,
              revision: current.revision,
              timeZone: current.timeZone ?? previous.prefs.timeZone,
            },
          },
      );
      // Continuity saves also advance the account preferences revision.
      changed(true);
      return true;
    } catch {
      setError(
        action.action === 'settings' && action.timeZone
          ? 'Could not save working hours. Check the time zone or reload if another device made changes.'
          : 'Unable to save. Check the tracking format and permissions. Reload before retrying if another device made changes.',
      );
      reload();
      return false;
    } finally {
      setBusy(false);
    }
  }
  function filter(name: string, value: string, section?: string) {
    if (name === 'view' && value === view && !section) return;
    const next = new URLSearchParams(params);
    if (section) next.set('section', section);
    else next.delete('section');
    next.delete('after');
    if (value) next.set(name, value);
    else next.delete(name);
    if (editingRevision !== undefined) {
      if (!busy) setPendingView(next);
      return;
    }
    navigate(next);
  }
  const destinations = (kind: string) =>
    data?.sources.filter((s) => s.kind === kind && data.prefs.sources.includes(s.id)) ?? [];
  function choose(kind: 'project' | 'assistant', value?: string) {
    const sources = destinations(kind);
    if (!sources.length) return null;
    return (
      <select
        aria-label={kind === 'project' ? 'Project' : 'Assistant'}
        value={value ?? ''}
        onChange={(e) => filter(kind + 'Id', e.target.value)}
      >
        <option value="">{kind === 'project' ? 'Personal' : 'GAIA'}</option>
        {sources.map((s) => (
          <option key={s.id} value={s.id.slice(kind.length + 1)}>
            {s.label}
          </option>
        ))}
      </select>
    );
  }
  const setup = data && missingSetup(data);
  const cardOptions = {
    learning: data?.prefs.reliability?.learnOutcomes,
    reminderZone: data?.status.timedReminders ? data.prefs.timeZone : undefined,
  };
  const canCheck = data?.prefs.enabled && !data.prefs.paused && data.status.available && !data.status.shadow;
  const fromView = Object.entries(views).find(([key]) => key === params.get('view'))?.[1];
  const ungranted =
    data &&
    ((projectId && !destinations('project').some((s) => s.id === 'project:' + projectId)) ||
      (assistantId && !destinations('assistant').some((s) => s.id === 'assistant:' + assistantId)));
  const historical = data && view === 'history' && historicalDestination(data, projectId, assistantId);
  return (
    <main
      {...returnPoint}
      className={'tasks-page insights-page workspace-page-scroll ' + theme}
      data-bs-theme={theme}
      aria-labelledby="insights-title"
    >
      <div className="workspace-page-body">
        <WorkspacePageHeader
          id="insights-title"
          title="Insights"
          icon={<TipsAndUpdatesOutlinedIcon />}
          description="Your private inbox for follow-ups, upcoming commitments and suggestions."
        >
          {data?.status.reviewEnabled && !id && view !== 'quiet' && (
            <button type="button" onClick={() => filter('view', 'quiet')}>
              Why was GAIA quiet?
            </button>
          )}
          {canCheck && !setup && view !== 'settings' && view !== 'quiet' && (
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await api.refresh(scope);
                  return r.queued
                    ? 'Check requested. New items appear after processing.'
                    : 'A recent check was already requested.';
                })
              }
            >
              <RefreshIcon fontSize="small" /> Check now
            </button>
          )}
        </WorkspacePageHeader>
        {id ? (
          <Link
            className="insight-return"
            to={{ pathname: '/insights', search: returnQuery(params, data?.page.items[0]) }}
          >
            <ArrowBackOutlined fontSize="small" />
            {fromView === 'Since my last visit'
              ? 'Back to updates'
              : fromView && fromView !== 'Inbox'
                ? 'Back to ' + fromView
                : 'Back to inbox'}
          </Link>
        ) : (
          <div className="insight-toolbar">
            <InsightViews
              view={view}
              goals={!!(canCheck && data?.status.continuityEnabled)}
              review={!!data?.status.reviewEnabled}
              choose={(key) => filter('view', key)}
            />
            {view !== 'settings' &&
              (destinations('project').length > 0 || destinations('assistant').length > 0) && (
                <div className="insight-actions">
                  {choose('project', projectId)}
                  {choose('assistant', assistantId)}
                </div>
              )}
          </div>
        )}
        {pendingView && (
          <Modal
            show
            centered
            className={'tasks-dialog ' + theme}
            data-bs-theme={theme}
            onHide={() => setPendingView(undefined)}
            aria-labelledby="insight-discard-title"
          >
            <Modal.Header closeButton>
              <Modal.Title id="insight-discard-title">Discard unsaved settings?</Modal.Title>
            </Modal.Header>
            <Modal.Body>Your previous settings will stay in effect if you leave this view.</Modal.Body>
            <Modal.Footer>
              <Button variant="outline-secondary" onClick={() => setPendingView(undefined)}>
                Keep editing
              </Button>
              <Button variant="danger" onClick={() => navigate(pendingView)}>
                Discard changes
              </Button>
            </Modal.Footer>
          </Modal>
        )}
        {error && (
          <Alert ref={saveWarning} tabIndex={-1} variant="warning">
            {error} <button onClick={reload}>Reload</button>
            {cursor && !id && !data && (
              <button type="button" onClick={() => filter('after', '')}>
                First page
              </button>
            )}
          </Alert>
        )}
        {message && <p role="status">{message}</p>}
        {!data && !error && <Spinner size="sm" role="status" aria-label="Loading insights" />}
        {data && (
          <>
            {view !== 'settings' && <Health data={data} />}
            {ungranted && view !== 'settings' && !id && (
              <p role="status">
                This destination is unavailable or has no access.{' '}
                <button onClick={() => filter('view', 'settings')}>Review source access</button>
              </p>
            )}
            {view === 'goals' ? (
              data.continuity && !ungranted ? (
                <GoalsView
                  scope={scope}
                  canDelegate={canDelegate}
                  data={data.continuity}
                  voiceAvailable={data.status.voiceEnabled !== false && data.status.notificationCeiling !== 0}
                  prefs={data.prefs}
                  onChange={saveContinuity}
                  busy={busy}
                  settings={(section) => filter('view', 'settings', section)}
                />
              ) : (
                <p>Enable Insights for this destination to manage goals.</p>
              )
            ) : view === 'settings' ? (
              <InsightSettings
                api={api}
                key={editingRevision ?? data.prefs.revision}
                onEdit={setEditingRevision}
                initial={data.prefs}
                saving={busy}
                offline={!!data.settingsOffline}
                sources={data.sources}
                status={data.status}
                save={(settings) =>
                  void run(async () => {
                    const saved = await api.update(
                      settings.enabled ? settings : { revision: settings.revision, enabled: false },
                    );
                    setEditingRevision(undefined);
                    if (saved) setData((current) => current && { ...current, prefs: saved });
                    return 'Settings saved.';
                  })
                }
              />
            ) : ungranted && (data.quiet || data.catchUp) ? null : data.quiet ? (
              <QuietView
                key={data.prefs.revision}
                api={api}
                scope={scope}
                prefs={data.prefs}
                ceiling={data.status.notificationCeiling}
                current={data.quiet}
                settings={() => filter('view', 'settings')}
              />
            ) : data.catchUp && (!canCheck || setup) ? (
              <section className="insight-empty">
                <TipsAndUpdatesOutlinedIcon />
                <h2>Review unavailable</h2>
                <p>Updates appear here when Insights is active and has access to a source.</p>
                <button onClick={() => filter('view', 'settings', canCheck ? setup : undefined)}>
                  Manage settings
                </button>
              </section>
            ) : data.catchUp ? (
              <CatchUp
                api={api}
                scope={scope}
                page={data.catchUp}
                changed={changed}
                cardOptions={cardOptions}
              />
            ) : ['catch-up', 'quiet'].includes(view) ? (
              <p>This server doesn’t support this review yet.</p>
            ) : (
              <div className="insight-feed">
                {historical && !cursor && (
                  <InsightHistory
                    key={data.prefs.revision}
                    api={api}
                    query={{ ...scope, revision: data.prefs.revision }}
                    destination={historical}
                    changed={changed}
                  />
                )}
                {data.page.items.map((item) => (
                  <InsightCard
                    canDelegate={canDelegate}
                    key={item.id + ':' + item.revision}
                    api={api}
                    item={item}
                    changed={changed}
                    {...cardOptions}
                  />
                ))}
                {!ungranted && !data.page.items.length && (
                  <section className="insight-empty">
                    <TipsAndUpdatesOutlinedIcon />
                    <h2>
                      {view === 'history'
                        ? 'No past items'
                        : canCheck && data.status.running && !setup
                          ? 'No new updates'
                          : 'Choose your updates'}
                    </h2>
                    <p>
                      {view === 'history'
                        ? 'Dismissed, resolved and snoozed items with current evidence appear here.'
                        : 'Updates appear here without starting a chat. Choose your sources and how GAIA can reach you in Settings.'}
                    </p>
                    <button onClick={() => filter('view', 'settings', canCheck ? setup : undefined)}>
                      Manage settings
                    </button>
                  </section>
                )}
                {cursor && <button onClick={() => filter('after', '')}>First page</button>}
                {data.page.nextCursor && (
                  <button onClick={() => filter('after', data.page.nextCursor!)}>Next page</button>
                )}
                {view === 'history' &&
                  data.prefs.enabled &&
                  (!clearing ? (
                    <button onClick={() => setClearing(true)}>Clear history</button>
                  ) : (
                    <div className="insight-panel">
                      <p>
                        Clear dismissed, resolved, expired and withdrawn items in all destinations, including
                        their ranking feedback? Active items, snoozes and source memories will stay in place.
                      </p>
                      <div className="insight-actions">
                        <button
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              const r = await api.clear();
                              setClearing(false);
                              return 'Cleared ' + r.cleared + ' items.';
                            })
                          }
                        >
                          Clear all history
                        </button>
                        <button onClick={() => setClearing(false)}>Cancel</button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
