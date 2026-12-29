import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  WorkflowBinding,
  WorkflowExecution,
  WorkflowStep,
  WorkflowToolApproval,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { messageOf } from './useWorkflowAction';
import { readable } from './workflowGraph';

export function WorkflowApprovalTarget({ approval }: Readonly<{ approval: WorkflowToolApproval }>) {
  return (
    <dl className="wf-facts">
      {approval.target && (
        <>
          <dt>Target</dt>
          <dd>
            {[approval.target.registrationId, approval.target.accountId, approval.target.deviceId]
              .filter(Boolean)
              .join(' · ')}
          </dd>
        </>
      )}
      {approval.target?.grantFingerprint && (
        <>
          <dt>Grant fingerprint</dt>
          <dd>
            <code>{approval.target.grantFingerprint}</code>
          </dd>
        </>
      )}
      {approval.expiresAt && (
        <>
          <dt>Expires</dt>
          <dd>
            <time dateTime={approval.expiresAt}>{new Date(approval.expiresAt).toLocaleString()}</time>
          </dd>
        </>
      )}
      {approval.decisionReceiptId && (
        <>
          <dt>Decision receipt</dt>
          <dd>
            <code>{approval.decisionReceiptId}</code>
          </dd>
        </>
      )}
    </dl>
  );
}

export function WorkflowOperationReceipt({ step }: Readonly<{ step: WorkflowStep }>) {
  const { workflowsService: api } = useServices();
  const [open, setOpen] = useState(false);
  const [approval, setApproval] = useState<WorkflowToolApproval>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setError('');
    api
      .toolApproval(step.operationId, { signal: ctl.signal })
      .then((result) => {
        if (!ctl.signal.aborted) setApproval(result);
      })
      .catch((cause) => {
        if (!ctl.signal.aborted) setError(messageOf(cause));
      });
    return () => ctl.abort();
  }, [api, open, step.operationId, step.status]);

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Operation receipt</summary>
      <dl className="wf-facts">
        <dt>Operation ID</dt>
        <dd>
          <code>{step.operationId}</code>
        </dd>
        {approval && (
          <>
            <dt>Function</dt>
            <dd>{approval.name}</dd>
            <dt>Operation status</dt>
            <dd>{readable(approval.status)}</dd>
            <dt>Request hash</dt>
            <dd>
              <code>{approval.requestHash}</code>
            </dd>
          </>
        )}
      </dl>
      {error && <p role="alert">{error}</p>}
      {open && !approval && !error && <p role="status">Loading receipt…</p>}
      {approval && (
        <>
          <WorkflowApprovalTarget approval={approval} />
          <h4>Reviewed arguments</h4>
          <pre className="wf-result">{JSON.stringify(approval.argumentsPreview, null, 2)}</pre>
        </>
      )}
    </details>
  );
}

export function WorkflowTriggerEvidence({ execution }: Readonly<{ execution: WorkflowExecution }>) {
  const { workflowsService: api } = useServices();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<WorkflowBinding['source']>();
  const [error, setError] = useState('');
  const origin = execution.binding;
  const bindingId = origin?.id;
  const watcherCheckId = origin?.watcherCheckId;
  useEffect(() => {
    if (!bindingId || watcherCheckId || !open) return;
    setError('');
    const ctrl = new AbortController();
    api
      .getBinding(execution.workflowId, bindingId, { signal: ctrl.signal })
      .then((binding) => {
        if (!ctrl.signal.aborted) setSource(binding.source);
      })
      .catch((cause) => {
        if (!ctrl.signal.aborted) setError(messageOf(cause));
      });
    return () => ctrl.abort();
  }, [api, execution.workflowId, bindingId, watcherCheckId, open]);
  if (!origin) return null;
  return (
    <details className="wf-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Trigger evidence</summary>
      <dl className="wf-facts">
        <dt>Binding</dt>
        <dd>{origin.id}</dd>
        <dt>Generation</dt>
        <dd>{origin.generation}</dd>
        <dt>Source</dt>
        <dd>
          <TriggerSourceLink origin={origin} source={source} />
        </dd>
        <dt>Source event</dt>
        <dd>{origin.eventId}</dd>
      </dl>
      {error && <p className="wf-muted">{error}</p>}
    </details>
  );
}

function TriggerSourceLink({ origin, source }: Readonly<{
  origin: NonNullable<WorkflowExecution['binding']>;
  source?: WorkflowBinding['source'];
}>) {
  let checkId = origin.watcherCheckId;
  if (!checkId) {
    if (source?.kind !== 'watcher' || source.id !== origin.sourceId) return <>{origin.sourceId}</>;
    if (source.mode !== 'per-item') checkId = origin.eventId;
  }

  const params = new URLSearchParams({ watcher: origin.sourceId });
  if (checkId) params.set('check', checkId);
  return (
    <>
      <Link to={'/watchers?' + params.toString()}>{checkId ? 'Open Watcher check' : 'Open Watcher history'}</Link>
      {!checkId && <small className="d-block wf-muted">This earlier execution recorded an item delivery without a check ID.</small>}
    </>
  );
}
