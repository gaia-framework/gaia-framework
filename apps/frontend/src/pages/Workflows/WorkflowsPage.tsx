import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal } from 'react-bootstrap';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import SearchIcon from '@mui/icons-material/Search';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { WorkflowPreview } from './WorkflowPreview';
import AddIcon from '@mui/icons-material/Add';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { useServices } from '../../hooks/useServices';
import { useAuth } from '../../hooks/useAuth';
import { useTheme } from '../../hooks/useTheme';
import WorkflowDesigner from './WorkflowDesigner';
import WorkflowExecutionView from './WorkflowExecutionView';
import { WorkflowProjectField } from './WorkflowProjectField';
import { Field } from './WorkflowFields';
import { useWorkflowAction } from './useWorkflowAction';
import { useWorkflowPages } from './useWorkflowPages';
import WorkflowRunList from './WorkflowRunList';
import { startGraph } from './workflowGraph';
import { WorkflowTemplateImport } from './WorkflowTemplates';
import '../Tasks/TasksPage.css';
import './Workflows.css';

export default function WorkflowsPage() {
  const { currentUser } = useAuth();
  const { theme } = useTheme();
  const { workflowId, executionId } = useParams();
  const [query] = useSearchParams();
  return (
    <main
      className={'tasks-page wf-page workspace-page-scroll ' + theme}
      data-bs-theme={theme}
      key={currentUser?.id || 'signed-out'}
    >
      {executionId ? (
        <WorkflowExecutionView key={executionId} id={executionId} />
      ) : workflowId ? (
        <WorkflowDesigner key={workflowId} id={workflowId} />
      ) : query.get('view') === 'executions' ? (
        <div className="workspace-page-body">
          <Link className="wf-back" to="/workflows">
            ← Workflows
          </Link>
          <WorkflowRunList />
        </div>
      ) : (
        <WorkflowLibrary />
      )}
    </main>
  );
}

function useLibraryFilters() {
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const status = params.get('status');
  const filter = status === 'archived' || status === 'all' ? status : 'active';
  const [query, setQuery] = useState(search.trim());

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  function updateFilter(key: 'search' | 'status', value: string) {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  }

  return { search, query, filter, params, updateFilter } as const;
}

function WorkflowLibrary() {
  const { workflowsService: api } = useServices();
  const navigate = useNavigate();
  const { search, query, filter, params, updateFilter } = useLibraryFilters();
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const fetchPage = useCallback(
    async (cursor: string | undefined, signal: AbortSignal) => {
      const result = await api.listPage(
        { limit: 25, cursor, search: query || undefined, status: filter === 'all' ? undefined : filter },
        { signal },
      );
      return { items: result.workflows, nextCursor: result.nextCursor };
    },
    [api, filter, query],
  );
  const page = useWorkflowPages(fetchPage);
  const { items, error } = page;
  return (
    <div className="workspace-page-body">
      <WorkspacePageHeader
        title="Workflows"
        icon={<AccountTreeOutlinedIcon fontSize="inherit" />}
        description="Build reusable workflows and track each run."
      >
        <Link className="btn btn-outline-secondary" to="?view=executions">
          All executions
        </Link>
        <Button variant="outline-secondary" onClick={() => setImporting(true)}>
          Use template
        </Button>
        <Button onClick={() => setCreating(true)}>
          <AddIcon fontSize="small" /> New workflow
        </Button>
      </WorkspacePageHeader>
      {importing && (
        <WorkflowTemplateImport
          close={() => setImporting(false)}
          opened={(id) => navigate('/workflows/' + encodeURIComponent(id))}
        />
      )}
      {error && (
        <Alert variant="danger">
          {error}{' '}
          <button className="wf-link-button" onClick={page.retry}>
            Retry
          </button>
        </Alert>
      )}
      <div className="wf-library-toolbar">
        <div className="wf-toggle" aria-label="Filter workflows">
          {(['active', 'archived', 'all'] as const).map((status) => (
            <button
              key={status}
              aria-pressed={filter === status}
              onClick={() => updateFilter('status', status === 'active' ? '' : status)}
            >
              {status[0].toUpperCase() + status.slice(1)}
            </button>
          ))}
        </div>
        <div className="wf-search">
          <SearchIcon fontSize="small" />
          <input
            type="search"
            aria-label="Search workflows"
            placeholder="Search workflows"
            value={search}
            onChange={(e) => updateFilter('search', e.target.value)}
          />
        </div>
      </div>
      {!items && !error && <p role="status">Loading workflows…</p>}
      {items?.length === 0 && (
        <div className="wf-library-empty">
          <AccountTreeOutlinedIcon />
          <h2>
            {query ? 'No matching workflows' : filter === 'archived' ? 'No archived workflows' : 'No workflows yet'}
          </h2>
          {query && (
            <Button variant="outline-secondary" onClick={() => updateFilter('search', '')}>
              Clear search
            </Button>
          )}
          {!query && filter !== 'archived' && (
            <Button variant="outline-primary" onClick={() => setCreating(true)}>
              Create a workflow
            </Button>
          )}
        </div>
      )}
      <ul className="wf-grid">
        {items?.map((item) => (
          <li key={item.id}>
            <Link
              className="wf-card"
              to={'/workflows/' + encodeURIComponent(item.id)}
              state={{ librarySearch: params.toString() }}
            >
              <span className="wf-preview" aria-hidden="true">
                <WorkflowPreview graph={item.draft} />
              </span>
              <span className="wf-card-meta">
                <span className={item.status === 'active' && item.publishedVersion ? 'wf-status wf-status-completed' : 'wf-status'}>
                  {item.status === 'archived' ? 'Archived' : item.publishedVersion ? 'Published' : 'Draft'}
                </span>
                <small>Updated {new Date(item.updatedAt).toLocaleDateString()}</small>
              </span>
              <h2>{item.name}</h2>
              <p>
                {item.draft.nodes.length} {item.draft.nodes.length === 1 ? 'step' : 'steps'} ·{' '}
                {item.publishedVersion ? 'Version ' + item.publishedVersion : 'Unpublished'}
              </p>
              <ArrowForward className="wf-open" fontSize="small" />
            </Link>
          </li>
        ))}
      </ul>
      {page.cursor && (
        <Button variant="outline-secondary" disabled={page.busy} onClick={() => void page.more()}>
          Load more workflows
        </Button>
      )}
      {creating && <CreateWorkflowDialog close={() => setCreating(false)} />}
    </div>
  );
}

function CreateWorkflowDialog({ close }: Readonly<{ close: () => void }>) {
  const nameInput = useRef<HTMLInputElement>(null);
  const { theme } = useTheme();
  const { workflowsService: api } = useServices();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [project, setProject] = useState('');
  const action = useWorkflowAction();
  return (
    <Modal
      show
      onHide={() => {
        if (!action.busy) close();
      }}
      centered
      data-bs-theme={theme}
      aria-labelledby="wf-new-title"
      onEntered={() => nameInput.current?.focus()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void action.act('create', async () => {
            const workflow = await api.create({
              name: name.trim(),
              draft: startGraph(),
              ...(project.trim() && { projectId: project.trim() }),
            });
            navigate('/workflows/' + encodeURIComponent(workflow.id));
          });
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title id="wf-new-title">New workflow</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {action.error && <Alert variant="danger">{action.error}</Alert>}
          <Field label="Workflow name">
            <input ref={nameInput} required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <WorkflowProjectField value={project} change={setProject} />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" disabled={action.busy} onClick={() => close()}>
            Cancel
          </Button>
          <Button type="submit" disabled={action.busy || !name.trim()}>
            Create workflow
          </Button>
        </Modal.Footer>
      </form>
    </Modal>
  );
}
