import { countLabel } from './workflowGraph';
import { useRef, useState } from 'react';
import FileOpenOutlined from '@mui/icons-material/FileOpenOutlined';
import ContentPasteOutlined from '@mui/icons-material/ContentPasteOutlined';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import { Alert, Button, Modal } from 'react-bootstrap';
import type { WorkflowTemplate } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { messageOf, useWorkflowAction } from './useWorkflowAction';
import { WorkflowPreview } from './WorkflowPreview';
import {
  checkExchangeSize,
  fileSizeError,
  readTemplate,
  templateBindings,
  templateBlob,
  templateFileLimit,
} from './workflowTemplateFile';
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
  const url = URL.createObjectURL(templateBlob(template));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = (template.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80) || 'workflow') + '.workflow.json';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ImportProps {
  close: () => void;
  opened: (id: string) => void;
}

export function WorkflowTemplateImport({ close, opened }: Readonly<ImportProps>) {
  const { theme } = useTheme();
  const [template, setTemplate] = useState<WorkflowTemplate>();
  const action = useWorkflowAction();

  return (
    <Modal
      centered
      scrollable
      show
      onHide={() => {
        if (!action.busy) close();
      }}
      data-bs-theme={theme}
      aria-labelledby="wf-template-title"
      contentClassName="wf-template-modal"
    >
      <Modal.Header closeButton={!action.busy}>
        <Modal.Title id="wf-template-title">Create from template</Modal.Title>
      </Modal.Header>
      {template ? (
        <TemplateDraft
          template={template}
          back={() => {
            action.clearError();
            setTemplate(undefined);
          }}
          action={action}
          opened={opened}
          close={close}
        />
      ) : (
        <TemplateSource select={setTemplate} close={close} />
      )}
    </Modal>
  );
}

function TemplateSource({ select, close }: Readonly<{ select: (value: WorkflowTemplate) => void; close: () => void }>) {
  const file = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');

  async function preview(source: File | string) {
    setReading(true);
    try {
      if (typeof source !== 'string' && source.size > templateFileLimit) throw new Error(fileSizeError);
      select(readTemplate(typeof source === 'string' ? source : await source.text()));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setReading(false);
    }
  }

  return (
    <>
      <Modal.Body>
        <p>Start a new draft from a GAIA template. You can review every step before publishing.</p>
        <input
          ref={file}
          type="file"
          hidden
          aria-label="Template file"
          accept=".json,application/json"
          onChange={(event) => {
            const item = event.target.files?.[0];
            event.target.value = '';
            if (item) void preview(item);
          }}
        />
        <div className="wf-template-options">
          <Button variant="outline-secondary" disabled={reading} onClick={() => file.current?.click()}>
            <FileOpenOutlined />
            <span>Open JSON file<small>GAIA .workflow.json · Version 1</small></span>
          </Button>
          <Button
            variant="outline-secondary"
            disabled={reading}
            aria-expanded={paste}
            onClick={() => {
              setError('');
              setPaste(!paste);
            }}
          >
            <ContentPasteOutlined />
            <span>Paste JSON<small>Use a template from another app or the SDK</small></span>
          </Button>
          {paste && (
            <div>
              <Field label="Template JSON">
                <textarea
                  className="wf-code"
                  spellCheck={false}
                  rows={6}
                  value={text}
                  onChange={(event) => {
                    setError('');
                    setText(event.target.value);
                  }}
                />
              </Field>
              <Button disabled={reading || !text.trim()} onClick={() => void preview(text)}>
                Preview template
              </Button>
            </div>
          )}
          <Button variant="outline-secondary" disabled={reading} onClick={() => select(approval)}>
            <FactCheckOutlined />
            <span>Use review template<small>Try a three-step approval with two outcomes</small></span>
          </Button>
        </div>
        {reading && <p role="status">Reading template…</p>}
        {error && <Alert className="mt-3 mb-0" variant="danger">{error}</Alert>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={close}>Cancel</Button>
      </Modal.Footer>
    </>
  );
}

function TemplateDraft({ template, back, opened, close, action }: ImportProps & {
  template: WorkflowTemplate;
  back: () => void;
  action: ReturnType<typeof useWorkflowAction>;
}) {
  const { workflowsService: api } = useServices();
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState(template.name);
  const [project, setProject] = useState('');
  const { busy, act, error } = action;

  function changeProject(next: string) {
    setProject(next);
    const retained = template.slots.filter(
      (slot) => !['workflowId', 'version'].includes(slot.path.at(-1) ?? '')
        && !['function', 'accountSlot', 'tools', 'teamId', 'teamRevision'].includes(slot.path[2]),
    );
    setValues((current) => Object.fromEntries(retained.map((slot) => [slot.id, current[slot.id] ?? ''])));
  }

  async function create() {
    const payload = {
      template,
      bindings: templateBindings(template, values),
      name: name.trim(),
      ...(project.trim() && { projectId: project.trim() }),
    };
    checkExchangeSize(payload);
    const workflow = await api.importTemplate(payload);
    opened(workflow.id);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void act('import', create);
      }}
    >
      <Modal.Body>
        <fieldset disabled={busy}>
          <TemplateSummary template={template} />
          <Field label="New workflow name">
            <input required value={name} maxLength={160} onChange={(event) => setName(event.target.value)} />
          </Field>
          <WorkflowProjectField value={project} change={changeProject} />
          {template.slots.length > 0 && (
            <>
              <h3>Replacement values</h3>
              <p className="wf-muted">Choose local resources and enter the missing values. Keep credentials in Integrations.</p>
              <WorkflowTemplateFields template={template} project={project} values={values} change={setValues} />
            </>
          )}
        </fieldset>
      </Modal.Body>
      <Modal.Footer>
        {error && <Alert className="w-100 mb-2" variant="danger">{error}</Alert>}
        <Button variant="outline-secondary" className="me-auto" disabled={busy} onClick={back}>Back</Button>
        <Button variant="outline-secondary" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create draft'}</Button>
      </Modal.Footer>
    </form>
  );
}

function TemplateSummary({ template }: Readonly<{ template: WorkflowTemplate }>) {
  const [review, setReview] = useState(false);
  return (
    <>
      <div className="wf-template-summary">
        <span aria-hidden="true"><WorkflowPreview graph={template.definition} /></span>
        <div>
          <h3>{template.name}</h3>
          <span className="wf-muted">
            {countLabel(template.definition.nodes.length, 'step')} · {countLabel(template.slots.length, 'replacement value')}
          </span>
        </div>
      </div>
      <p className="wf-muted">Creates a separate draft. Triggers, connections and execution history stay with the original.</p>
      <details className="mb-3" onToggle={(event) => setReview(event.currentTarget.open)}>
        <summary>Review template definition</summary>
        {review && <pre className="wf-result">{JSON.stringify(template.definition, null, 2)}</pre>}
      </details>
    </>
  );
}
