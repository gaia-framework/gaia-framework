import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Button } from 'react-bootstrap';
import type {
  WorkflowEvent,
  WorkflowExecution,
  WorkflowStep,
  WorkflowToolApproval,
  WorkflowVersion,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { useWorkflowAction } from './useWorkflowAction';
import { readable, stepKinds } from './workflowGraph';
import { Field } from './WorkflowFields';
import WorkflowRunList from './WorkflowRunList';
import { WorkflowApprovalTarget, WorkflowOperationReceipt, WorkflowTriggerEvidence } from './WorkflowEvidence';

import { terminal, useWorkflowExecution } from './useWorkflowExecution';
const formatTime = (value: string) => new Date(value).toLocaleString();
const eventNames: Record<string, string> = {
  'execution.admitted': 'Execution queued',
  'execution.cancelled': 'Execution cancelled',
  'execution.completed': 'Execution completed',
  'execution.failed': 'Execution failed',
  'execution.runtime_attention': 'Runtime needs attention',
  'step.advance': 'Step completed',
  'step.dispatched': 'Action dispatched',
  'step.needs_attention': 'Step needs attention',
  'step.retry_scheduled': 'Retry scheduled',
  'step.wait': 'Waiting for a result',
  'command.signal': 'Decision received',
  'command.cancel': 'Cancellation requested',
  'command.resolve': 'Resolution recorded',
};

function Value({ value }: { value: unknown }) {
  return <pre className="wf-result">{JSON.stringify(value, null, 2)}</pre>;
}

export default function WorkflowExecutionView({ id }: { id: string }) {
  const { workflowsService: api } = useServices();
  const { busy, error, act } = useWorkflowAction();
  const { record, workflow, version, steps, events, approval, loadError, refresh } = useWorkflowExecution(id);
  const navigate = useNavigate();
  const [confirmRerun, setConfirmRerun] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  return (
    <div className="workspace-page-body">
      <ReturnToWorkflow record={record} />
      <ExecutionHeader
        title={workflow?.name || 'Workflow execution'}
        record={record}
        busy={busy}
        refresh={refresh}
        rerun={() => setConfirmRerun(true)}
        cancel={() => setConfirmCancel(true)}
      />
      {(loadError || error) && (
        <Alert variant="danger" role="alert">
          {error || loadError}
        </Alert>
      )}
      {confirmRerun && (
        <Alert variant="warning">
          Start a new execution with this version and input? Its external actions can run again.
          <div className="wf-row">
            <Button
              disabled={busy}
              onClick={() =>
                void act('rerun', async (key) => {
                  const next = await api.rerun(id, key);
                  setConfirmRerun(false);
                  navigate('/workflow-executions/' + encodeURIComponent(next.id));
                })
              }
            >
              Start new execution
            </Button>
            <Button variant="outline-secondary" onClick={() => setConfirmRerun(false)}>
              Cancel
            </Button>
          </div>
        </Alert>
      )}
      {confirmCancel && (
        <Alert variant="warning">
          Cancel this execution and stop pending steps?
          <div className="wf-row">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() =>
                void act('cancel', async (key) => {
                  await api.cancel(id, key);
                  setConfirmCancel(false);
                  await refresh();
                })
              }
            >
              Confirm cancellation
            </Button>
            <Button size="sm" variant="outline-secondary" onClick={() => setConfirmCancel(false)}>
              Keep running
            </Button>
          </div>
        </Alert>
      )}
      {!record && !loadError && <p role="status">Loading execution…</p>}
      {record && (
        <>
          <div className="wf-summary">
            <span className={'wf-status wf-status-' + record.status}>{readable(record.status)}</span>
            <span className="wf-muted">
              Version {record.version} · {record.runtimeProfile} · Started {formatTime(record.createdAt)}
            </span>
          </div>
          <ExecutionSummary record={record} />
          <ExecutionActions
            id={id}
            steps={steps}
            version={version}
            approval={approval}
            busy={busy}
            act={act}
            refresh={refresh}
          />
          <ExecutionTimeline steps={steps} version={version} events={events} conversation={record.conversationId} />
          {steps.some((step) => ['subworkflow', 'parallel', 'forEach'].includes(step.kind)) && (
            <WorkflowRunList parentExecutionId={record.id} />
          )}
          <div className="wf-run-columns">
            <section className="wf-panel">
              <h3>Execution input</h3>
              <Value value={record.input} />
            </section>
            <section className="wf-panel">
              <h3>Execution output</h3>
              {terminal.has(record.status) ? (
                <Value value={record.output} />
              ) : (
                <p className="wf-muted">Available when execution finishes.</p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function ChildRunLink({ step, conversation }: { step: WorkflowStep; conversation: string | null }) {
  const { runChatService } = useServices();
  const output =
    step.output && typeof step.output === 'object' && !Array.isArray(step.output) ? step.output : undefined;
  const run = typeof output?.runId === 'string' ? output.runId : step.reference;
  const known = typeof output?.conversationId === 'string' ? output.conversationId : conversation;
  const [resolved, setResolved] = useState<string>();
  useEffect(() => {
    if (!run || known) return;
    const ctrl = new AbortController();
    runChatService
      .getConversationRun(run, ctrl.signal)
      .then((child) => {
        if (!ctrl.signal.aborted) setResolved(child.conversationId);
      })
      .catch(() => {
        /* The step still exposes the child receipt on access revocation. */
      });
    return () => ctrl.abort();
  }, [runChatService, run, known]);
  const chat = known || resolved;
  return run && chat ? (
    <Link to={'/conversations/' + encodeURIComponent(chat) + '?runId=' + encodeURIComponent(run)}>Open agent run</Link>
  ) : null;
}

function ExecutionTimeline({
  steps,
  version,
  events,
  conversation,
}: {
  steps: WorkflowStep[];
  version?: WorkflowVersion;
  events: WorkflowEvent[];
  conversation: string | null;
}) {
  const pinnedNodes = new Map(version?.definition.nodes.map((node) => [node.id, node]));
  const stepNames = new Map(
    steps.map((step) => {
      const node = pinnedNodes.get(step.nodeId);
      const action = node?.kind === 'tool' ? node.function.name : node?.kind === 'device' ? node.action : undefined;
      return [step.id, node?.label || action || (node && stepKinds[node.kind]) || readable(step.kind)];
    }),
  );
  function stepMetadata(step: WorkflowStep) {
    const node = pinnedNodes.get(step.nodeId);
    return [
      node && stepNames.get(step.id) !== stepKinds[node.kind] ? stepKinds[node.kind] : undefined,
      step.attempts > 0 && ['agent', 'tool', 'device', 'notification'].includes(step.kind)
        ? step.attempts + (step.attempts === 1 ? ' attempt' : ' attempts')
        : undefined,
      step.dueAt ? 'Due ' + formatTime(step.dueAt) : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return (
    <div className="wf-run-columns">
      <section className="wf-panel">
        <h3>Steps</h3>
        {!steps.length && <p className="wf-muted">Waiting for the first step.</p>}
        <ol className="wf-history">
          {steps.map((step) => (
            <li key={step.id} id={'step-' + step.id}>
              <strong>{stepNames.get(step.id)}</strong>{' '}
              <span className={'wf-status wf-status-' + step.status}>{readable(step.status)}</span>
              <p className="wf-muted">{stepMetadata(step)}</p>
              {step.kind === 'agent' && <ChildRunLink step={step} conversation={conversation} />}
              {(step.kind === 'tool' || step.kind === 'device') &&
                (step.effectPhase !== 'unstarted' || step.reference) && <WorkflowOperationReceipt step={step} />}
              {step.supersedesOccurrenceId && (
                <p>
                  <a href={'#step-' + step.supersedesOccurrenceId}>Original attempt</a>
                </p>
              )}
              {step.supersededByOccurrenceId && (
                <p>
                  <a href={'#step-' + step.supersededByOccurrenceId}>Replacement attempt</a>
                </p>
              )}
              {step.mappedInput != null && (
                <details>
                  <summary>Mapped input</summary>
                  <Value value={step.mappedInput} />
                </details>
              )}
              {step.output != null && (
                <details>
                  <summary>Step result</summary>
                  <Value value={step.output} />
                </details>
              )}
            </li>
          ))}
        </ol>
      </section>
      <section className="wf-panel">
        <h3>Timeline</h3>
        <ol className="wf-history wf-timeline">
          {events.map((event) => (
            <li key={event.sequence}>
              <strong>{eventNames[event.type] || readable(event.type.replaceAll('.', ' '))}</strong>
              {event.stepId && stepNames.has(event.stepId) && (
                <span className="wf-event-node">{stepNames.get(event.stepId)}</span>
              )}
              <p className="wf-muted">
                <time dateTime={event.createdAt}>{formatTime(event.createdAt)}</time>
              </p>
              {event.payload != null && JSON.stringify(event.payload) !== '{}' && (
                <details>
                  <summary>Event details</summary>
                  <Value value={event.payload} />
                </details>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function ExecutionActions({
  id,
  steps,
  version,
  approval,
  busy,
  act,
  refresh,
}: {
  id: string;
  steps: WorkflowStep[];
  version?: WorkflowVersion;
  approval?: WorkflowToolApproval;
  busy: boolean;
  act: ReturnType<typeof useWorkflowAction>['act'];
  refresh: () => Promise<void>;
}) {
  const { workflowsService: api } = useServices();
  const [evidence, setEvidence] = useState('');
  const [resolution, setResolution] = useState<'completed' | 'failed' | 'repeat'>('completed');
  const [riskAccepted, setRiskAccepted] = useState(false);
  const waiting = steps.find((step) => step.kind === 'decision' && step.status === 'waiting');
  const decisionNode = version?.definition.nodes.find((node) => node.id === waiting?.nodeId);
  const uncertain = steps.find((step) => step.status === 'needs_attention');
  async function decide(subject: string, decision: 'approve' | 'reject', tool?: WorkflowToolApproval) {
    await act(subject + ':' + decision, async (key) => {
      if (tool) await api.decideTool(tool.id, decision, tool.requestHash, key);
      else await api.decide(id, subject, decision, key);
      await refresh();
    });
  }
  return (
    <>
      {waiting && (
        <div className="wf-panel">
          <h3>Decision required</h3>
          <p>{decisionNode?.kind === 'decision' ? decisionNode.prompt : waiting.nodeId}</p>
          <div className="wf-row">
            <Button disabled={busy} onClick={() => void decide(waiting.id, 'approve')}>
              Approve
            </Button>
            <Button variant="outline-secondary" disabled={busy} onClick={() => void decide(waiting.id, 'reject')}>
              Reject
            </Button>
          </div>
        </div>
      )}
      {uncertain && (
        <form
          className="wf-panel"
          onSubmit={(event) => {
            event.preventDefault();
            void act(uncertain.id + evidence + resolution, async (key) => {
              const base = { stepId: uncertain.id, evidence: evidence.trim() };
              if (resolution === 'repeat' && !riskAccepted) return;
              const request =
                resolution === 'repeat'
                  ? { ...base, outcome: resolution, acknowledgeDuplicateRisk: true as const }
                  : { ...base, outcome: resolution };
              await api.resolve(id, request, key);
              setEvidence('');
              setRiskAccepted(false);
              await refresh();
            });
          }}
        >
          <h3>Resolve uncertain outcome</h3>
          <p>Record what happened to {uncertain.nodeId} using evidence from the destination.</p>
          <Field label="Verified outcome">
            <select value={resolution} onChange={(e) => setResolution(e.target.value as typeof resolution)}>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
              <option value="repeat">Request another attempt</option>
            </select>
          </Field>
          {resolution === 'repeat' && (
            <label className="d-flex align-items-start gap-2">
              <input
                type="checkbox"
                required
                checked={riskAccepted}
                onChange={(e) => setRiskAccepted(e.target.checked)}
              />
              I authorize a new attempt and understand that the destination may apply this action twice.
            </label>
          )}
          <Field label="Evidence">
            <textarea required maxLength={4000} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </Field>
          <Button type="submit" disabled={busy || !evidence.trim() || (resolution === 'repeat' && !riskAccepted)}>
            {resolution === 'repeat' ? 'Request another attempt' : 'Record resolution'}
          </Button>
        </form>
      )}
      {approval?.status === 'pending' && (
        <div className="wf-panel">
          <h3>Approve {approval.name}</h3>
          <WorkflowApprovalTarget approval={approval} />
          <Value value={approval.argumentsPreview} />
          <div className="wf-row">
            <Button disabled={busy} onClick={() => void decide(approval.id, 'approve', approval)}>
              Approve these arguments
            </Button>
            <Button
              disabled={busy}
              variant="outline-secondary"
              onClick={() => void decide(approval.id, 'reject', approval)}
            >
              Reject
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function ExecutionSummary({ record }: { record: WorkflowExecution }) {
  return (
    <>
      {record.reason && <p role="status">{record.reason}</p>}
      <WorkflowTriggerEvidence key={record.id} execution={record} />
      {record.rerunOfExecutionId && (
        <p>
          <Link to={'/workflow-executions/' + encodeURIComponent(record.rerunOfExecutionId)}>
            Open original execution
          </Link>
        </p>
      )}
      {record.parentExecutionId && (
        <p>
          <Link to={'/workflow-executions/' + encodeURIComponent(record.parentExecutionId)}>Open parent execution</Link>
        </p>
      )}
      {record.historyPrunedAt && (
        <p className="wf-muted">Earlier execution history expired on {formatTime(record.historyPrunedAt)}.</p>
      )}
    </>
  );
}

function ReturnToWorkflow({ record }: { record?: WorkflowExecution }) {
  return (
    <Link to={record ? '/workflows/' + encodeURIComponent(record.workflowId) : '/workflows'} className="wf-back">
      ← {record ? 'Workflow designer' : 'Workflows'}
    </Link>
  );
}

function ExecutionHeader({
  title,
  record,
  busy,
  refresh,
  rerun,
  cancel,
}: {
  title: string;
  record?: WorkflowExecution;
  busy: boolean;
  refresh: () => Promise<void>;
  rerun: () => void;
  cancel: () => void;
}) {
  return (
    <WorkspacePageHeader title={title}>
      <Button variant="outline-secondary" onClick={() => void refresh()}>
        Refresh
      </Button>
      {record && terminal.has(record.status) && (
        <Button variant="outline-primary" disabled={busy} onClick={rerun}>
          Run again
        </Button>
      )}
      {record && !terminal.has(record.status) && !record.cancelRequested && (
        <Button variant="outline-danger" disabled={busy} onClick={cancel}>
          Cancel execution
        </Button>
      )}
    </WorkspacePageHeader>
  );
}
