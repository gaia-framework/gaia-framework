import { useCallback, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import type { WorkflowExecution } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { Field } from './WorkflowFields';
import { useWorkflowPages } from './useWorkflowPages';
import { readable } from './workflowGraph';

const statuses: WorkflowExecution['status'][] = [
  'pending',
  'running',
  'waiting',
  'cancelling',
  'needs_attention',
  'completed',
  'failed',
  'cancelled',
];

export default function WorkflowRunList({
  workflowId,
  parentExecutionId,
}: Readonly<{
  workflowId?: string;
  parentExecutionId?: string;
}>) {
  const { workflowsService: api } = useServices();
  const [status, setStatus] = useState<WorkflowExecution['status'] | ''>('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const fetchPage = useCallback(
    async (cursor: string | undefined, signal: AbortSignal) => {
      const page = await api.executionPage(
        {
          workflowId,
          parentExecutionId,
          limit: 25,
          cursor,
          status: status || undefined,
          since: since ? new Date(since).toISOString() : undefined,
          until: until ? new Date(until).toISOString() : undefined,
        },
        { signal },
      );
      return { items: page.executions, nextCursor: page.nextCursor };
    },
    [api, workflowId, parentExecutionId, status, since, until],
  );
  const page = useWorkflowPages(fetchPage);
  return (
    <section className="wf-panel">
      <h3>{parentExecutionId ? 'Child executions' : 'Executions'}</h3>
      <div className="wf-row">
        <Field label="Execution status">
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="">All statuses</option>
            {statuses.map((value) => (
              <option key={value} value={value}>
                {readable(value)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Started after">
          <input
            type="datetime-local"
            value={since}
            max={until || undefined}
            onChange={(e) => setSince(e.target.value)}
          />
        </Field>
        <Field label="Started before">
          <input
            type="datetime-local"
            value={until}
            min={since || undefined}
            onChange={(e) => setUntil(e.target.value)}
          />
        </Field>
      </div>
      {page.error && (
        <Alert variant="danger">
          {page.error}{' '}
          <button className="wf-link-button" onClick={page.retry}>
            Retry
          </button>
        </Alert>
      )}
      {page.busy && <p role="status">Loading executions…</p>}
      {page.items?.length === 0 && (
        <p className="wf-muted">{status || since || until ? 'No matching executions.' : 'No executions yet.'}</p>
      )}
      <ul className="wf-history">
        {page.items?.map((run) => (
          <li key={run.id}>
            <Link to={'/workflow-executions/' + encodeURIComponent(run.id)}>
              {new Date(run.createdAt).toLocaleString()}
            </Link>
            <span className={'wf-status wf-status-' + run.status}>{readable(run.status)}</span>
            <p className="wf-muted">
              Version {run.version} · {run.runtimeProfile}
            </p>
          </li>
        ))}
      </ul>
      {page.cursor && (
        <Button variant="outline-secondary" onClick={() => void page.more()} disabled={page.busy}>
          Load more executions
        </Button>
      )}
    </section>
  );
}
