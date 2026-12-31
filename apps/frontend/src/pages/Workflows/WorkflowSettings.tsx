import { useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import type { Workflow, WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import type { WorkflowAction } from './useWorkflowAction';
import { Field, JsonField } from './WorkflowFields';
import { downloadTemplate } from './WorkflowTemplates';

export default function WorkflowSettings({
  record,
  graph,
  dirty,
  busy,
  act,
  setRecord,
  restore,
}: Readonly<{
  record: Workflow;
  graph: WorkflowDefinition;
  dirty: boolean;
  busy: boolean;
  act: WorkflowAction;
  setRecord: (workflow: Workflow) => void;
  restore: (graph: WorkflowDefinition) => void;
}>) {
  const { workflowsService: api } = useServices();
  const id = record.id;
  const [editName, setEditName] = useState(record.name);
  const [archive, setArchive] = useState(false);
  return (
    <details className="wf-panel">
      <summary>Definition and settings</summary>
      <Button
        size="sm"
        variant="outline-secondary"
        className="mb-2"
        disabled={busy || dirty}
        onClick={() =>
          void act('template-draft', async () => {
            downloadTemplate(await api.exportTemplate(id));
          })
        }
      >
        Export saved draft as template
      </Button>
      <p className="wf-muted">
        {dirty ? 'Save your changes before exporting. ' : ''}
        Templates keep names, labels and layout. Review the JSON before sharing it.
      </p>
      <Field label="Workflow name">
        <input value={editName} onChange={(e) => setEditName(e.target.value)} />
      </Field>
      <Button
        size="sm"
        variant="outline-secondary"
        disabled={busy || editName.trim() === record.name || !editName.trim()}
        onClick={() =>
          void act('rename', async () => {
            setRecord(await api.update(id, { name: editName.trim() }, record.revision));
          })
        }
      >
        Rename workflow
      </Button>
      <JsonField
        label="Workflow definition"
        value={graph}
        change={(value) => {
          if (
            !value ||
            value.schemaVersion !== 1 ||
            typeof value.entry !== 'string' ||
            !Array.isArray(value.nodes) ||
            !Array.isArray(value.edges)
          )
            throw new Error('Invalid graph.');
          void act('import', async () => {
            await api.validate(id, value);
            restore(value);
          });
        }}
      />
      <button className="wf-link-button" onClick={() => setArchive(true)}>
        Archive workflow
      </button>
      {archive && (
        <Alert variant="warning">
          Archive this workflow and stop new executions?
          <div className="wf-row">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() =>
                void act('archive', async () => {
                  setRecord(await api.update(id, { status: 'archived' }, record.revision));
                  setArchive(false);
                })
              }
            >
              Confirm archive
            </Button>
            <Button size="sm" variant="outline-secondary" onClick={() => setArchive(false)}>
              Keep workflow
            </Button>
          </div>
        </Alert>
      )}
    </details>
  );
}
