import { useContext, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { WorkflowExpression, WorkflowNode } from '@gaia-framework/browser-sdk';

import { workflowFieldPaths } from '@gaia-framework/browser-sdk';
import { SourceFields } from './workflowSourceFields';

export function Field({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <label className="wf-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function JsonField<T>({ label, value, change }: Readonly<{ label: string; value: T; change: (value: T) => void }>) {
  const formatted = JSON.stringify(value, null, 2);
  const [text, setText] = useState(formatted);
  const [error, setError] = useState('');
  useEffect(() => {
    setText(formatted);
    setError('');
  }, [formatted]);
  const id = useId();
  function apply() {
    try {
      change(JSON.parse(text));
      setError('');
    } catch {
      setError('Enter valid JSON before applying this field.');
    }
  }
  return (
    <div className="wf-json">
      <Field label={label}>
        <textarea
          className="wf-code"
          rows={4}
          value={text}
          aria-describedby={error ? id : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setError('');
          }}
        />
      </Field>
      {text !== formatted && (
        <button type="button" className="wf-link-button" onClick={apply}>
          Apply {label.toLowerCase()}
        </button>
      )}
      {error && (
        <p role="alert" id={id}>
          {error}
        </p>
      )}
    </div>
  );
}

type ValueMode = 'text' | 'number' | 'boolean' | 'input' | 'step' | 'advanced';
function modeOf(expr: WorkflowExpression): ValueMode {
  if ('from' in expr) return expr.from;
  if ('literal' in expr) {
    if (typeof expr.literal === 'string') return 'text';
    if (typeof expr.literal === 'number') return 'number';
    if (typeof expr.literal === 'boolean') return 'boolean';
  }
  return 'advanced';
}

interface ExpressionProps {
  schema?: Record<string, unknown>;
  label: string;
  value: WorkflowExpression;
  nodes: WorkflowNode[];
  change: (next: WorkflowExpression) => void;
}

export function ExpressionField({ label, value, nodes, change, schema }: Readonly<ExpressionProps>) {
  const [advanced, setAdvanced] = useState(false);
  const mode = advanced ? 'advanced' : modeOf(value);
  function choose(next: ValueMode) {
    setAdvanced(next === 'advanced');
    if (next === 'advanced') return;
    if (next === 'input') change({ from: 'input' });
    if (next === 'step') change({ from: 'step', nodeId: nodes[0]?.id || '' });
    if (next === 'text') change({ literal: '' });
    if (next === 'number') change({ literal: 0 });
    if (next === 'boolean') change({ literal: false });
  }
  return (
    <fieldset className="wf-expression">
      <legend>{label}</legend>
      <Field label={label + ' source'}>
        <select value={mode} onChange={(e) => choose(e.target.value as ValueMode)}>
          <option value="text">Text</option>
          <option value="number">Number</option>
          <option value="boolean">Boolean</option>
          <option value="input">Workflow input</option>
          <option value="step" disabled={!nodes.length}>
            Step output
          </option>
          <option value="advanced">Expression JSON</option>
        </select>
      </Field>
      <ExpressionValue schema={schema} mode={mode} label={label} value={value} nodes={nodes} change={change} />
      {mode === 'advanced' && <JsonField label={label + ' expression'} value={value} change={change} />}
    </fieldset>
  );
}

function ExpressionValue({ mode, label, value, nodes, change, schema }: ExpressionProps & { mode: ValueMode }) {
  const fields = useContext(SourceFields);
  if (mode === 'advanced') return null;
  if ('literal' in value)
    return <LiteralValue schema={schema} mode={mode} label={label} value={value} change={change} />;
  if (!('from' in value)) return null;
  const descriptor = value.from === 'input' ? fields.input : fields.outputs.get(value.nodeId);
  const paths = workflowFieldPaths(descriptor);
  return (
    <>
      {value.from === 'step' && (
        <Field label="Source step">
          <select value={value.nodeId} onChange={(e) => change({ from: 'step', nodeId: e.target.value })}>
            {nodes.map((node) => (
              <option key={node.id} value={node.id}>
                {node.label || node.id}
              </option>
            ))}
          </select>
        </Field>
      )}
      {paths.length > 0 && (
        <Field label="Available fields">
          <select
            value={JSON.stringify(value.path ?? [])}
            onChange={(event) => change({ ...value, path: JSON.parse(event.target.value) })}
          >
            <option value="[]">Entire value · {descriptor?.type}</option>
            {paths.map((item) => (
              <option key={JSON.stringify(item.path)} value={JSON.stringify(item.path)}>
                {item.path.join('.')} · {item.type}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Field path">
        <input
          value={value.path?.join('.') ?? ''}
          placeholder="Entire value"
          onChange={(e) => change({ ...value, path: e.target.value ? e.target.value.split('.') : [] })}
        />
      </Field>
    </>
  );
}

function LiteralValue({
  schema,
  mode,
  label,
  value,
  change,
}: Omit<ExpressionProps, 'nodes' | 'value'> & {
  mode: ValueMode;
  value: Extract<WorkflowExpression, { literal: unknown }>;
}) {
  const text = String(value.literal);
  if (Array.isArray(schema?.enum) && schema.enum.length) {
    const choices = schema.enum;
    return (
      <Field label={label + ' value'}>
        <select
          value={JSON.stringify(value.literal)}
          onChange={(event) => change({ literal: JSON.parse(event.target.value) })}
        >
          {!choices.some((option) => option === value.literal) && (
            <option value={JSON.stringify(value.literal)}>{text || 'Choose a value'}</option>
          )}
          {choices.map((option) => (
            <option key={JSON.stringify(option)} value={JSON.stringify(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  if (mode === 'text')
    return (
      <Field label={label + ' text'}>
        <textarea rows={2} value={text} onChange={(e) => change({ literal: e.target.value })} />
      </Field>
    );
  if (mode === 'number')
    return (
      <Field label={label + ' number'}>
        <input type="number" value={text} onChange={(e) => change({ literal: Number(e.target.value) })} />
      </Field>
    );
  return (
    <Field label={label + ' value'}>
      <select value={text} onChange={(e) => change({ literal: e.target.value === 'true' })}>
        <option value="false">False</option>
        <option value="true">True</option>
      </select>
    </Field>
  );
}
