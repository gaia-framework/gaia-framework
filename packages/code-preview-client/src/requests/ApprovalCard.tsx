import { useState } from 'react';
import type { CodeClient, CodeSummary } from '../CodeClient';

type Props = {
  api: CodeClient;
  id: string;
  approval: NonNullable<CodeSummary['approval']>;
  refresh: () => void;
  hidden?: boolean;
  alternate?: React.ReactNode;
};

export function ApprovalCard({ api, id, approval, refresh, hidden, alternate }: Props) {
  const [pending, lock] = useState(false);
  const [message, notify] = useState('');

  async function decide(decision: 'approve' | 'reject') {
    if (hidden || pending) return;
    lock(true);
    notify('');
    try {
      await api.decideApproval(id, approval.id, decision);
      notify(decision === 'approve' ? 'Approved. Updating task…' : 'Rejected. Updating task…');
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 409) notify('This request changed. Refreshing…');
      else {
        notify(
          status === 403 || status === 401
            ? 'Reconnect to confirm your identity before approving.'
            : 'Decision unconfirmed. Check the latest request before retrying.',
        );
        lock(false);
      }
    } finally {
      refresh();
    }
  }

  return (
    <section className="agent-question code-approval" aria-label="Tool approval" hidden={hidden}>
      <div className="question-label">
        <strong role="status">Approval required</strong>
        {alternate}
      </div>
      {approval.tools.map((tool, index) => (
        <div key={index}>
          <div>{tool.summary || approval.summary}</div>
          <code>{tool.name}</code>
          {tool.detail && <pre>{tool.detail}</pre>}
        </div>
      ))}
      {message && <div role="status">{message}</div>}
      <div className="ops">
        <button type="button" disabled={pending} onClick={() => void decide('reject')}>
          Reject
        </button>
        <button
          type="button"
          disabled={pending || !approval.tools.length}
          onClick={() => void decide('approve')}
        >
          {approval.tools.length > 1
            ? 'Approve once (' + approval.tools.length + ' actions)'
            : 'Approve once'}
        </button>
      </div>
    </section>
  );
}
