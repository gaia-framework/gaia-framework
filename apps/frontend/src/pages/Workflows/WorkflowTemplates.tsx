import { countLabel } from './workflowGraph';
import { useState } from 'react';
import { Alert, Button, Modal } from 'react-bootstrap';
import type { WorkflowTemplate, WorkflowValue } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useWorkflowAction } from './useWorkflowAction';
import { WorkflowTemplateFields } from './WorkflowTemplateFields';
import { WorkflowProjectField } from './WorkflowProjectField';
import { Field } from './WorkflowFields';

const approval: WorkflowTemplate = {
  format: 'gaia.workflow.template',
  formatVersion: 1,
  name: 'Review an input',
  definition: {
    schemaVersion: 1,
    entry: 'review',
    nodes: [
      { id: 'review', kind: 'decision', label: 'Review', prompt: 'unbound' },
      { id: 'approved', kind: 'output', label: 'Approved input', value: { from: 'input' } },
      { id: 'rejected', kind: 'output', label: 'Rejected' },
    ],
    edges: [
      { id: 'approved-path', from: 'review', outcome: 'approve', to: 'approved' },
      { id: 'rejected-path', from: 'review', outcome: 'reject', to: 'rejected' },
    ],
    layout: { review: { x: 32, y: 116 }, approved: { x: 300, y: 54 }, rejected: { x: 300, y: 194 } },
  },
  slots: [{ id: 'slot-1', label: 'Review · prompt', type: 'string', path: ['nodes', '0', 'prompt'] }],
};

export function downloadTemplate(template: WorkflowTemplate) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = (template.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80) || 'workflow') + '.workflow.json';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function WorkflowTemplateImport({ close, opened }: { close: () => void; opened: (id: string) => void }) {
  const { workflowsService: api } = useServices();
  const { theme } = useTheme();
  const [template, setTemplate] = useState<WorkflowTemplate>(approval);
  const [values, setValues] = useState<Record<string, string>>({ 'slot-1': '' });
  const [fileError, setFileError] = useState('');
  const [name, setName] = useState(approval.name);
  const [project, setProject] = useState('');
  const { act, busy, error } = useWorkflowAction();
  function select(value: unknown) {
    const t = value as WorkflowTemplate;
    if (
      !t ||
      t.format !== 'gaia.workflow.template' ||
      t.formatVersion !== 1 ||
      typeof t.name !== 'string' ||
      !t.definition ||
      !Array.isArray(t.definition.nodes) ||
      !Array.isArray(t.slots) ||
      t.slots.length > 512 ||
      !t.slots.every(
        (s) =>
          s &&
          typeof s.id === 'string' &&
          typeof s.label === 'string' &&
          ['json', 'string', 'number'].includes(s.type) &&
          Array.isArray(s.path) &&
          s.path.length >= 3 &&
          s.path.every((part) => typeof part === 'string'),
      )
    )
      throw new Error('Choose a GAIA workflow template, format version 1.');
    setTemplate(t);
    setName(t.name);
    setValues({});
    setFileError('');
  }
  async function read(file?: File) {
    if (!file) return;
    try {
      if (file.size > 512 * 1024) throw new Error('Choose a template smaller than 512 KiB.');
      select(JSON.parse(await file.text()));
    } catch (cause) {
      setFileError(cause instanceof Error ? cause.message : 'Unable to read template.');
    }
  }
  return (
    <Modal
      centered
      scrollable
      show
      onHide={() => {
        if (!busy) close();
      }}
      data-bs-theme={theme}
      aria-labelledby="wf-template-title"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void act('import', async () => {
            const bindings = Object.fromEntries(
              template.slots.map((slot) => {
                const raw = values[slot.id] ?? '';
                if (!raw.trim()) throw new Error('Supply a replacement for ' + slot.label + '.');
                let value: WorkflowValue = raw;
                if (slot.type === 'number') value = Number(raw);
                if (slot.type === 'json') {
                  try {
                    value = JSON.parse(raw);
                  } catch {
                    throw new Error('Enter a JSON value for ' + slot.label + '.');
                  }
                }
                return [slot.id, value];
              }),
            );
            const workflow = await api.importTemplate({
              template,
              bindings,
              name,
              ...(project.trim() && { projectId: project.trim() }),
            });
            opened(workflow.id);
          });
        }}
      >
        <Modal.Header closeButton={!busy}>
          <Modal.Title id="wf-template-title">Create from template</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {(error || fileError) && <Alert variant="danger">{fileError || error}</Alert>}
          <Field label="Template file">
            <input
              type="file"
              accept=".json,application/json"
              onChange={(event) => void read(event.target.files?.[0])}
            />
          </Field>
          <button type="button" className="wf-link-button" onClick={() => select(approval)}>
            Use review template
          </button>
          <h3 className="mt-3">{template.name}</h3>
          <p className="wf-muted">
            {countLabel(template.definition.nodes.length, 'step')} ·{' '}
            {countLabel(template.slots.length, 'replacement value')}
          </p>
          <Field label="New workflow name">
            <input required value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
          </Field>
          <WorkflowProjectField
            value={project}
            change={(next) => {
              setProject(next);
              setValues((current) =>
                Object.fromEntries(
                  template.slots
                    .filter(
                      (s) =>
                        !['workflowId', 'version'].includes(s.path.at(-1) ?? '') &&
                        !['function', 'accountSlot', 'tools'].includes(s.path[2]),
                    )
                    .map((s) => [s.id, current[s.id] ?? '']),
                ),
              );
            }}
          />
          <WorkflowTemplateFields template={template} project={project} values={values} change={setValues} />
          <details>
            <summary>Review template definition</summary>
            <pre className="wf-result">{JSON.stringify(template.definition, null, 2)}</pre>
          </details>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim() || Boolean(fileError)}>
            Create draft
          </Button>
        </Modal.Footer>
      </form>
    </Modal>
  );
}
