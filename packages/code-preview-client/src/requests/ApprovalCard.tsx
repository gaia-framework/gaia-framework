import { occurrenceKeys } from '../occurrenceKeys';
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

export function ApprovalCard({ api, id, approval, refresh, hidden, alternate }: Readonly<Props>) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function decide(decision: 'approve' | 'reject') {
    if (hidden || pending) return;
    setPending(true);
    setMessage('');
    try {
      await api.decideApproval(id, approval.id, decision);
      setMessage(decision === 'approve' ? 'Approved. Updating task…' : 'Rejected. Updating task…');
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 409) setMessage('This request changed. Refreshing…');
      else {
        setMessage(
          status === 403 || status === 401
            ? 'Reconnect to confirm your identity before approving.'
            : 'Decision unconfirmed. Check the latest request before retrying.',
        );
        setPending(false);
      }
    } finally {
      refresh();
    }
  }

  const toolKey = occurrenceKeys();
  return (
    <section className="agent-question code-approval" aria-label="Tool approval" hidden={hidden}>
      <div className="question-label">
        <output><strong>Approval required</strong></output>
        {alternate}
      </div>
      {approval.tools.map((tool) => (
        <div key={toolKey(tool.name)}>
          <div>{tool.summary || approval.summary}</div>
          <code>{tool.name}</code>
          {tool.detail && <pre>{tool.detail}</pre>}
        </div>
      ))}
      {message && <output>{message}</output>}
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
