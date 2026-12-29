import { Component, useState } from 'react';
import type { ReactNode } from 'react';
import type { WorkflowNode } from '@gaia-framework/browser-sdk';
import { stepKinds } from './workflowGraph';

interface Props {
  node: WorkflowNode;
  replace: (value: WorkflowNode) => void;
  children: ReactNode;
}

/** Drafts may originate on newer clients and can contain partially configured fields. */
export class WorkflowStepGuard extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed && Object.hasOwn(stepKinds, this.props.node.kind)) return this.props.children;
    return (
      <RepairStep
        node={this.props.node}
        apply={(node) => {
          this.props.replace(node);
          this.setState({ failed: false });
        }}
      />
    );
  }
}

function RepairStep({ node, apply }: Readonly<{ node: WorkflowNode; apply: (value: WorkflowNode) => void }>) {
  const [value, setValue] = useState(() => JSON.stringify(node, null, 2));
  const [error, setError] = useState('');
  function repair() {
    try {
      const next = JSON.parse(value);
      if (next?.id !== node.id || typeof next.kind !== 'string' || !next.kind.trim())
        throw new Error('Keep the original step ID and provide a step type.');
      apply(next);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invalid JSON');
    }
  }
  return (
    <aside className="wf-inspector">
      <h3>Step settings</h3>
      <p>This step needs settings that the form cannot display. You can edit its definition here.</p>
      <label>
        {"Step definition (JSON)"}
        <textarea rows={12} value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={repair}>
        Apply step settings
      </button>
    </aside>
  );
}
