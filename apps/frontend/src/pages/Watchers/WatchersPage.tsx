import { useCallback, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ScheduleIcon from '@mui/icons-material/Schedule';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import RefreshIcon from '@mui/icons-material/Refresh';
import SensorsIcon from '@mui/icons-material/Sensors';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import type { Watcher } from '@gaia-framework/browser-sdk';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import ItemActionsMenu from '../../components/Layout/ItemActionsMenu';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useWatcherList } from './useWatcherList';
import WatcherDetails from './WatcherDetails';
import WatcherEditor from './WatcherEditor';
import { describeSchedule, describeSource, displayTime, ruleEditorUrl, statusLabel } from './watcherPresentation';
import '../Tasks/TasksPage.css';
import './WatchersPage.css';

const filters = ['all', 'active', 'paused', 'completed', 'needs_attention'] as const;
type Action = 'pause' | 'resume' | 'delete';
type Editor = { mode: 'new' } | { mode: 'edit' | 'again'; watcher: Watcher };
const confirmations = { pause: 'Watcher paused.', resume: 'Watcher resumed.', delete: 'Watcher deleted.' };

export default function WatchersPage() {
  const { currentUser } = useAuth();
  return <OwnedWatchersPage key={currentUser?.id ?? 'signed-out'} />;
}

function OwnedWatchersPage() {
  const { watchersService } = useServices();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const read = useCallback((signal: AbortSignal) => watchersService.list({ signal }), [watchersService]);
  const { items, loading, error, status, refresh } = useWatcherList(read);
  const unavailable = status === 403 || status === 404;
  const [filter, setFilter] = useState<typeof filters[number]>('all');
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<Watcher | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const processing = useRef(false);
  const details = items.find(watcher => watcher.id === params.get('watcher'));
  const query = search.trim().toLowerCase();
  const visible = items.filter(watcher =>
    (filter === 'all' || watcher.status === filter) &&
    [watcher.name, watcher.instruction, describeSource(watcher)].some(value => value?.toLowerCase().includes(query)));

  function setDetailsId(id: string | null) {
    setParams(current => {
      const next = new URLSearchParams(current);
      next.delete('check');
      if (id) next.set('watcher', id);
      else next.delete('watcher');
      return next;
    }, { replace: true });
  }

  function editWatcher(watcher: Watcher) {
    if (watcher.observe.kind === 'device_rule') navigate(ruleEditorUrl(watcher.id));
    else setEditor({ mode: 'edit', watcher });
  }

  async function act(watcher: Watcher, action: Action) {
    if (processing.current) return;
    processing.current = true;
    setBusy(true);
    setActionError('');

    try {
      await watchersService[action](watcher.id);
      setDeleteCandidate(null);
      setNotice(confirmations[action]);
      await refresh();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Unable to update the watcher.');
    } finally {
      processing.current = false;
      setBusy(false);
    }
  }

  return (
    <main className={`tasks-page watchers-page workspace-page-scroll ${theme}`} data-bs-theme={theme} aria-labelledby="watchers-title">
      <div className="workspace-page-body">
        <WorkspacePageHeader
          title="Watchers"
          id="watchers-title"
          icon={<VisibilityOutlinedIcon fontSize="inherit" />}
          description="Choose what to monitor and when GAIA should notify you or start a run."
        >
          {!unavailable && <Button onClick={() => setEditor({ mode: 'new' })}><AddIcon fontSize="small" /> New watcher</Button>}
        </WorkspacePageHeader>

        <div className="tasks-toolbar">
          <fieldset className="tasks-filters">
            <legend className="visually-hidden">Filter watchers</legend>
            {filters.map(value => (
              <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {statusLabel(value)} <span>{value === 'all' ? items.length : items.filter(item => item.status === value).length}</span>
              </button>
            ))}
          </fieldset>
          <div className="tasks-search-row">
            <div className="watcher-search">
              <SearchIcon fontSize="small" />
              <Form.Control type="search" aria-label="Search watchers" placeholder="Search watchers" value={search}
                onChange={event => setSearch(event.target.value)} />
            </div>
            <Button variant="outline-secondary" onClick={() => void refresh()} aria-label="Refresh watchers"><RefreshIcon fontSize="small" /></Button>
          </div>
        </div>

        <WatcherListFeedback
          notice={notice}
          onDismissNotice={() => setNotice('')}
          error={error}
          status={status}
          actionError={deleteCandidate ? '' : actionError}
          missing={Boolean(missingLinkedWatcher(params, items, loading, error))}
          loading={loading}
          totalCount={items.length}
          visibleCount={visible.length}
          onRetry={refresh}
          onClearFilters={() => {
            setFilter('all');
            setSearch('');
          }}
        />

        <ul className="tasks-list">
          {visible.map(watcher => (
            <li className="task-card" key={watcher.id}>
              <div className="task-card__icon">{watcher.observe.kind === 'tool' ? <VisibilityOutlinedIcon /> : <SensorsIcon />}</div>
              <WatcherCardSummary watcher={watcher} onOpen={() => setDetailsId(watcher.id)} />
              <div className="watcher-card-actions">
                  {watcher.status === 'completed' && watcher.observe.kind !== 'device_rule' && (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditor({ mode: 'again', watcher })}>Watch again</Button>
                  )}
                  <Button size="sm" variant="secondary" disabled={busy}
                    onClick={() => editWatcher(watcher)}>
                    {watcher.observe.kind === 'device_rule' ? 'Edit rule' : 'Edit'}
                  </Button>
                  {watcher.status === 'active' && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(watcher, 'pause')}>Pause</Button>}
                  {(watcher.status === 'paused' || watcher.status === 'needs_attention') && (
                    <Button size="sm" variant="secondary" className="watcher-resume" disabled={busy} onClick={() => void act(watcher, 'resume')}>Resume</Button>
                  )}
                  <ItemActionsMenu name={watcher.name || watcher.instruction} actions={[
                    { label: 'Details & history', onSelect: () => setDetailsId(watcher.id) },
                    { label: 'Edit', disabled: busy, onSelect: () => editWatcher(watcher) },
                    { label: 'Delete', danger: true, disabled: busy, onSelect: () => { setActionError(''); setDeleteCandidate(watcher); } },
                  ]} />
              </div>
            </li>
          ))}
        </ul>
      </div>

      {editor && !unavailable && (
        <WatcherEditor watcher={editor.mode === 'new' ? undefined : editor.watcher} watchAgain={editor.mode === 'again'} onClose={() => setEditor(null)}
          onCreate={async input => {
            await watchersService.create(input);
            setFilter('all');
            setSearch('');
            setNotice('Watcher created.');
            await refresh();
          }}
          onUpdate={async input => {
            if (editor.mode !== 'edit') return;
            await watchersService.update(editor.watcher.id, input);
            setNotice('Watcher updated.');
            await refresh();
          }} />
      )}
      {details && <WatcherDetails key={details.id} watcher={details} checkId={params.get('check')}
        onShowRecent={() => setDetailsId(details.id)} onClose={() => setDetailsId(null)}
        onEdit={() => {
          setDetailsId(null);
          setEditor({ mode: 'edit', watcher: details });
        }}
        onWatchAgain={() => {
          setDetailsId(null);
          setEditor({ mode: 'again', watcher: details });
        }} />}
      {deleteCandidate && !unavailable && (
        <Modal show centered onHide={() => { if (!busy) setDeleteCandidate(null); }} data-bs-theme={theme} aria-labelledby="delete-watcher-title">
          <Modal.Header closeButton={!busy}><Modal.Title id="delete-watcher-title">Delete watcher?</Modal.Title></Modal.Header>
          <Modal.Body>
            <p>Delete {deleteCandidate.name || deleteCandidate.instruction} and its history?</p>
            {actionError && <Alert variant="danger">{actionError}</Alert>}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline-secondary" disabled={busy} onClick={() => setDeleteCandidate(null)}>Keep watcher</Button>
            <Button variant="danger" disabled={busy} onClick={() => void act(deleteCandidate, 'delete')}>Delete watcher</Button>
          </Modal.Footer>
        </Modal>
      )}
    </main>
  );
}

function WatcherCardSummary({ watcher, onOpen }: Readonly<{ watcher: Watcher; onOpen: () => void }>) {
  return (
    <div className="task-card__body">
      <div className="watcher-heading">
        <button className="task-card__title" onClick={onOpen}>{watcher.name || watcher.instruction}</button>
        <span>{watcher.observe.kind === 'tool' ? 'Tool observation' : watcher.observe.kind === 'device_rule' ? 'Device rule' : 'Device event'}</span>
        <span className={`task-status task-status--${watcher.status === 'needs_attention' ? 'failed' : watcher.status}`}>{statusLabel(watcher.status)}</span>
      </div>
      {watcher.name && watcher.name !== watcher.instruction && <p className="watcher-card-instruction">{watcher.instruction}</p>}
      <div className="watcher-timing">
        <span><ScheduleIcon /> {describeSchedule(watcher.schedule)}</span>
        {watcher.nextCheckAt && <time dateTime={watcher.nextCheckAt}>Next check {displayTime(watcher.nextCheckAt)}</time>}
        <span>{describeSource(watcher)}</span>
      </div>
      {watcher.lastError && <p className="text-danger">{watcher.lastError}</p>}
    </div>
  );
}

function missingLinkedWatcher(params: URLSearchParams, items: Watcher[], loading: boolean, error: string) {
  const id = params.get('watcher');
  return id && !loading && !error && !items.some(item => item.id === id);
}

interface WatcherListFeedbackProps {
  notice: string;
  onDismissNotice: () => void;
  error: string;
  status?: number;
  actionError: string;
  missing: boolean;
  loading: boolean;
  totalCount: number;
  visibleCount: number;
  onRetry: () => void;
  onClearFilters: () => void;
}

function WatcherListFeedback({
  notice, onDismissNotice, error, status, actionError, missing, loading,
  totalCount, visibleCount, onRetry, onClearFilters,
}: Readonly<WatcherListFeedbackProps>) {
  return (
    <>
      {notice && <Alert variant="success" role="status" dismissible onClose={onDismissNotice}>{notice}</Alert>}
      {error && (
        <Alert variant={status === 403 || status === 404 ? 'secondary' : 'danger'}>
          {status === 404 ? 'Watchers are unavailable on this server.' : error}
          {' '}<Button variant="link" onClick={onRetry}>Retry</Button>
        </Alert>
      )}
      {actionError && <Alert variant="danger">{actionError}</Alert>}
      {missing && <Alert variant="warning">This Watcher is unavailable.</Alert>}
      {loading && <output className="tasks-empty d-block"><Spinner size="sm" /> Loading watchers…</output>}
      {!loading && !error && visibleCount === 0 && (
        <div className="tasks-empty">
          <VisibilityOutlinedIcon />
          {totalCount > 0 ? (
            <>
              <h2>No matching watchers</h2>
              <Button variant="link" onClick={onClearFilters}>Clear filters</Button>
            </>
          ) : (
            <>
              <h2>No watchers yet</h2>
              <p>Ask GAIA to watch for a change, or create a watcher here.</p>
            </>
          )}
        </div>
      )}
    </>
  );
}
