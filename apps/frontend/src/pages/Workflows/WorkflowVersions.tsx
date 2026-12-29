import { useState } from 'react';
import { Button } from 'react-bootstrap';
import type {
  Workflow,
  WorkflowDefinition,
  WorkflowResourceBindings,
  WorkflowVersion,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import type { WorkflowAction } from './useWorkflowAction';
import { Field } from './WorkflowFields';
import { downloadTemplate } from './WorkflowTemplates';
import VersionDifference from './WorkflowVersionDifference';

export default function WorkflowVersions({
  record,
  graph,
  resources,
  versions,
  dirty,
  busy,
  isSupported,
  act,
  restore,
  publish,
}: Readonly<{
  record: Workflow;
  graph: WorkflowDefinition;
  resources: WorkflowResourceBindings;
  versions: WorkflowVersion[];
  dirty: boolean;
  busy: boolean;
  isSupported: boolean;
  act: WorkflowAction;
  publish: () => void;
  restore: (graph: WorkflowDefinition, bindings?: WorkflowResourceBindings) => void;
}>) {
  const { workflowsService: api } = useServices();
  const id = record.id;
  const [compare, setCompare] = useState<number>();
  const previous = versions.find((item) => item.version === (compare || record.publishedVersion));
  return (
    <section className="wf-panel">
      <h3>Published versions</h3>
      {!versions.length ? (
        <div>
          <p>No published versions yet.</p>
          <p className="wf-muted">
            Publishing saves a snapshot that runs and triggers can use. You can keep editing the draft afterward.
          </p>
          {isSupported && (
            <Button disabled={busy} onClick={publish}>
              Publish version 1
            </Button>
          )}
        </div>
      ) : (
        <>
          <Field label="Compare draft with version">
            <select
              value={compare || record.publishedVersion || ''}
              onChange={(e) => setCompare(Number(e.target.value))}
            >
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  Version {v.version}
                </option>
              ))}
            </select>
          </Field>
          {previous && (
            <>
              <p className="wf-muted">Published {new Date(previous.createdAt).toLocaleString()}</p>
              <VersionDifference
                previous={previous.definition}
                draft={graph}
                beforeLabel={'Version ' + previous.version}
                publishedResources={previous.resourceBindings}
                resources={resources}
              />
              <p className="wf-muted">
                Export version {previous.version} as a JSON template. Review names, labels and field names before sharing.
              </p>
              <div className="wf-row">
                <Button
                  variant="outline-secondary"
                  disabled={busy}
                  onClick={() =>
                    void act('template:' + previous.version, async () => {
                      downloadTemplate(await api.exportTemplate(id, previous.version));
                    })
                  }
                >
                  Export version as template
                </Button>
                <Button
                  variant="outline-secondary"
                  disabled={busy || !isSupported}
                  onClick={() => {
                    if (!dirty || window.confirm('Replace unsaved changes with this version?'))
                      restore(previous.definition, previous.resourceBindings ?? {});
                  }}
                >
                  Restore to draft
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
