import { useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import type { Workflow, WorkflowDefinition, WorkflowValidation } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import type { WorkflowAction } from './useWorkflowAction';
import VersionDifference from './WorkflowVersionDifference';

export function DraftConflict({
  record,
  graph,
  status,
  act,
  acceptServerDraft,
  keepLocal,
}: Readonly<{
  record: Workflow;
  graph: WorkflowDefinition;
  status?: number;
  act: WorkflowAction;
  acceptServerDraft: (workflow: Workflow) => void;
  keepLocal: (workflow: Workflow) => void;
}>) {
  const { workflowsService: api } = useServices();
  const id = record.id;
  const [latest, setLatest] = useState<Workflow>();
  return (
    <>
      {(status === 412 || status === 409) && !latest && (
        <Button
          variant="outline-secondary"
          onClick={() =>
            void act('compare-latest', async () => {
              setLatest(await api.get(id));
            })
          }
        >
          Compare with current server draft
        </Button>
      )}
      {latest && (
        <section className="wf-panel">
          <h3>Server draft revision {latest.revision}</h3>
          <VersionDifference previous={latest.draft} draft={graph} beforeLabel="Server draft" />
          <div className="wf-row">
            <Button
              variant="outline-secondary"
              onClick={() => {
                acceptServerDraft(latest);
                setLatest(undefined);
              }}
            >
              Use server draft
            </Button>
            <Button
              variant="outline-primary"
              onClick={() => {
                keepLocal(latest);
                setLatest(undefined);
              }}
            >
              Keep my local edits
            </Button>
          </div>
        </section>
      )}
    </>
  );
}

export function ValidationNotice({
  validation,
  select,
}: Readonly<{
  validation?: WorkflowValidation;
  select: (id: string) => void;
}>) {
  return (
    <>
      {validation && (
        <Alert variant={validation.valid ? 'success' : 'warning'}>
          {validation.valid ? (
            'Workflow is valid.'
          ) : (
            <>
              <strong>Review these fields before publishing</strong>
              <ul>
                {validation.diagnostics.map((diag, i) => (
                  <li key={i}>
                    {diag.nodeId && (
                      <button className="wf-link-button" onClick={() => select(diag.nodeId!)}>
                        {diag.nodeId}
                      </button>
                    )}{' '}
                    {diag.path} · {diag.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Alert>
      )}
    </>
  );
}
