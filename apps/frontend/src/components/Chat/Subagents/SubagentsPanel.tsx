import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Alert, Badge, Button, Form, Offcanvas, Spinner } from 'react-bootstrap';
import ReactMarkdown from 'react-markdown';
import type { RunDto, RunRecoveryResponse, SubagentDto } from '@gaia-framework/browser-sdk';
import { useTheme } from '../../../hooks/useTheme';
import { useServices } from '../../../hooks/useServices';
import { useConversationImageRecovery } from '../../../hooks/useConversationImageRecovery';
import type { ChatMessage } from '../../../types';
import { SUBAGENT_ACTIVITY_EVENT, SubagentCurrentWorkChangedError, SubagentFollowUpPendingError, type SubagentApprovalReceipt } from '../../../services/SubagentsService';
import ToolApprovalMessage from '../Tools/ToolApprovalMessage';
import { retainSubagentName, matchesSubagentApproval, subagentActivity, subagentAge, subagentApprovalToolIdentities, subagentInspectionActivity, subagentTask, subagentTaskTitle, subagentTranscript, subagentRetentionNote } from './subagentPresentation';
import { SubagentActivityTimeline } from './SubagentActivityTimeline';
import './SubagentsPanel.css';
import { useSubagentConversation } from './SubagentConversationContext';
import { createSubagentRefreshScheduler } from '../../../utils/subagentRefresh';

const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Unable to load subagents.';

const WorkerStatus = ({ worker, activity = subagentActivity(worker) }: { worker: SubagentDto; activity?: ReturnType<typeof subagentActivity> }) => {
  return <Badge className="subagent-status" bg={activity.tone} text={['warning', 'info'].includes(activity.tone) ? 'dark' : undefined}>{activity.label}</Badge>;
};

const WorkerMetadata = ({ worker, id }: { worker: SubagentDto; id?: string }) => <span id={id} className="subagent-metadata">
  {worker.model && <span className="subagent-metadata__model">{worker.model}</span>}
  <span className="subagent-metadata__timing">
    <time dateTime={worker.createdAt} title={worker.createdAt}>{subagentAge(worker.createdAt)}</time>
    {worker.lastActivityAt && <time dateTime={worker.lastActivityAt} title={worker.lastActivityAt}>Last active {new Date(worker.lastActivityAt).toLocaleString()}</time>}
  </span>
</span>;

export interface SubagentPanelNavigation {
  expanded: boolean;
  selected: string | null;
}

interface SubagentsPanelProps {
  parentRunId: string; active?: boolean; embedded?: boolean;
  navigation?: SubagentPanelNavigation;
  onNavigate?: (navigation: SubagentPanelNavigation) => void;
  sharedOpen?: () => void;
}

export const SubagentsPanel = (props: SubagentsPanelProps) => {
  const conversation = useSubagentConversation();
  const { theme } = useTheme();
  if (!conversation || (props.embedded && !conversation.embedded)) return <StandaloneSubagentsPanel {...props} />;

  const group = conversation.groups.find(item => item.run.id === props.parentRunId);
  if (!group) return <StandaloneSubagentsPanel {...props} sharedOpen={() => conversation.open(props.parentRunId)} />;
  if (!group.workers.length && !group.error && !group.team && !(group.teamMode && props.active)) return null;

  return <section className={`subagent-launcher ${theme}`} aria-label="Subagent activity" data-parent-run-id={props.parentRunId}>
    <button type="button" className="subagent-launcher__button" onClick={() => conversation.open(props.parentRunId)} aria-expanded={conversation.expanded}>
      <span aria-hidden="true">◈</span><span>{group.team || group.teamMode ? 'Agent team' : 'Subagents'}</span>
      <span className="subagent-launcher__summary">{group.error ? 'Needs refresh' : group.workers.length ? subagentSummary(group.workers) : group.team?.status ?? 'View plan'}</span>
      <span aria-hidden="true">›</span>
    </button>
  </section>;
};

const StandaloneSubagentsPanel = ({ parentRunId, active = false, embedded = false, navigation, onNavigate, sharedOpen }: SubagentsPanelProps) => {
  const { subagentsService } = useServices();
  const { theme } = useTheme();
  const headingId = useId();
  const [localNavigation, setLocalNavigation] = useState<SubagentPanelNavigation>({ expanded: false, selected: null });
  const { expanded, selected } = navigation ?? localNavigation;
  const navigate = (next: SubagentPanelNavigation) => {
    setLocalNavigation(next);
    onNavigate?.(next);
  };
  const setSelected = (id: string | null) => navigate({ expanded, selected: id });
  const setExpanded = (open: boolean) => navigate({ expanded: open, selected });
  const [workers, setWorkers] = useState<SubagentDto[]>([]);
  const [error, setError] = useState('');
  const workerButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef<string | null>(null);
  const loading = useRef(false);
  const revision = useRef(0);
  const reload = useCallback(async (signal?: AbortSignal) => {
    if (!subagentsService || loading.current) return;
    loading.current = true;
    const currentRevision = ++revision.current;
    try {
      const rows = await subagentsService.listSubagents(parentRunId, signal);
      if (!signal?.aborted && revision.current === currentRevision) {
        setWorkers(previous => rows.map(row => retainSubagentName(row, previous.find(worker => worker.id === row.id))));
        setError('');
      }
    } catch (error_) {
      if (!signal?.aborted && revision.current === currentRevision) setError(errorMessage(error_));
    } finally {
      if (revision.current === currentRevision) loading.current = false;
    }
  }, [parentRunId, subagentsService]);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => { void reload(controller.signal); };
    const scheduler = createSubagentRefreshScheduler(refresh, 5000);
    const refreshImmediately = () => scheduler.immediate();
    refreshImmediately();
    window.addEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    window.addEventListener('online', refreshImmediately);
    window.addEventListener('focus', refreshImmediately);
    // A bounded server query also covers a parent whose event stream has detached.
    const timer = active ? window.setInterval(scheduler.schedule, 5000) : undefined;
    return () => {
      controller.abort();
      scheduler.dispose();
      revision.current += 1;
      loading.current = false;
      window.clearInterval(timer);
      window.removeEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
      window.removeEventListener('online', refreshImmediately);
      window.removeEventListener('focus', refreshImmediately);
    };
  }, [active, reload]);

  useEffect(() => {
    if (selected || !returnFocus.current) return;
    workerButtons.current.get(returnFocus.current)?.focus();
    returnFocus.current = null;
  }, [selected]);

  if (!workers.length && !error) return null;
  const running = workers.filter(worker => ['Working', 'Queued', 'Waiting', 'Stopping'].includes(subagentActivity(worker).label)).length;
  const approvals = workers.filter(worker => subagentActivity(worker).label === 'Needs approval').length;
  let overviewLabel = 'Activity and results';
  let launcherLabel = `${workers.length} total`;
  if (approvals) {
    overviewLabel = `${approvals} waiting for your approval`;
    launcherLabel = `${approvals} need approval`;
  } else if (running) {
    overviewLabel = `${running} active`;
    launcherLabel = overviewLabel;
  }

  const details = selected ? <SubagentInspector key={selected} id={selected} initialWorker={workers.find(worker => worker.id === selected)} activeParentRunId={active ? parentRunId : undefined} onHide={() => {
    returnFocus.current = selected;
    setSelected(null);
    void reload();
  }} /> : <>
    <p className="subagent-overview-summary" role="status">{overviewLabel}<span>Select a subagent to view its conversation and details.</span></p>
    <SubagentWorkerList workers={workers} onSelect={setSelected} buttonRefs={workerButtons.current} />
    {error && <Alert variant="warning" className="mb-0 mt-2">{error} <Button variant="link" size="sm" onClick={() => void reload()}>Retry</Button></Alert>}
  </>;

  const activityView = embedded ? expanded && <section id={`${headingId}-details`} className="subagent-embedded" aria-labelledby={headingId}>
      <h3 id={headingId} className="h6">Subagents <span className="subagent-muted">{workers.length}</span></h3>
      {details}
    </section> : <Offcanvas id={`${headingId}-details`} show={expanded} onHide={() => setExpanded(false)} placement="end" scroll backdrop={false} className={`subagent-drawer ${theme}`} aria-labelledby={headingId}>
      <Offcanvas.Header closeButton closeVariant={theme === 'dark' ? 'white' : undefined}>
        <Offcanvas.Title id={headingId}>Subagents <span className="subagent-count">{workers.length}</span></Offcanvas.Title>
      </Offcanvas.Header>
      <Offcanvas.Body>
        {details}
      </Offcanvas.Body>
    </Offcanvas>;

  return <section className={`subagent-launcher ${theme}`} aria-label="Subagent activity" data-parent-run-id={parentRunId}>
    <button type="button" className="subagent-launcher__button" onClick={() => {
      if (sharedOpen) sharedOpen();
      else setExpanded(embedded ? !expanded : true);
    }} aria-expanded={expanded} aria-controls={`${headingId}-details`}>
      <span aria-hidden="true">◈</span>
      <span>Subagents</span>
      <span className="subagent-launcher__summary">{launcherLabel}</span>
      <span aria-hidden="true">›</span>
    </button>
    {!sharedOpen && activityView}
  </section>;
};

export function subagentSummary(workers: SubagentDto[]) {
  const approvals = workers.filter(worker => subagentActivity(worker).label === 'Needs approval').length;
  const active = workers.filter(worker => ['Working', 'Queued', 'Waiting', 'Stopping', 'Closing'].includes(subagentActivity(worker).label)).length;
  if (approvals) return `${active + approvals} active · ${approvals} need approval`;
  return active ? `${active} active` : `${workers.length} total`;
}

export const SubagentWorkerList = ({ workers, onSelect, buttonRefs }: {
  workers: SubagentDto[]; onSelect: (id: string) => void; buttonRefs?: Map<string, HTMLButtonElement>;
}) => {
  const headingId = useId();
  return <div className="subagent-activity__list">{workers.map(worker => {
    const activity = subagentActivity(worker);
    return <button key={worker.id} type="button" className="subagent-activity__row" ref={button => {
      if (button) buttonRefs?.set(worker.id, button);
      else buttonRefs?.delete(worker.id);
    }} onClick={() => onSelect(worker.id)} aria-label={`${worker.name?.trim() || subagentTask(worker)}: ${activity.label}`} aria-describedby={`${headingId}-${worker.id}-update ${headingId}-${worker.id}-metadata`}>
      <span className="subagent-activity__content">
        <span className="subagent-activity__heading"><span className="subagent-activity__title">{subagentTaskTitle(worker)}</span><WorkerStatus worker={worker} /></span>
        {worker.name?.trim() && worker.task?.trim() && worker.name.trim() !== worker.task.trim()
          && <span className="subagent-activity__task">{worker.task}</span>}
        <span id={`${headingId}-${worker.id}-update`} className="subagent-activity__update"><span className={`subagent-activity__indicator subagent-activity__indicator--${activity.tone}`} aria-hidden="true" /><ReactMarkdown allowedElements={['strong', 'em', 'code']} unwrapDisallowed skipHtml>{worker.latestUpdate || activity.update}</ReactMarkdown></span>
        {activity.label === 'Paused for budget' && worker.latestUpdate && <span className="subagent-metadata">{activity.update}</span>}
        <WorkerMetadata worker={worker} id={`${headingId}-${worker.id}-metadata`} />
        {worker.state === 'open' && <span className="subagent-metadata">{subagentRetentionNote(worker)}</span>}
      </span><span aria-hidden="true" className="subagent-muted">›</span>
    </button>;
  })}</div>;
};

export const SubagentInspector = ({ id, initialWorker, activeParentRunId, focusedParentRunId, initialRunId, onTeamFollowUp, fromTeam, authenticationRequired = false, onHide }: { id: string; initialWorker?: SubagentDto; activeParentRunId?: string; focusedParentRunId?: string; initialRunId?: string; onTeamFollowUp?: () => void; fromTeam?: boolean; authenticationRequired?: boolean; onHide: () => void }) => {
  const inspectorId = useId();
  const { subagentsService, messageService } = useServices();
  const [worker, setWorker] = useState<SubagentDto>();
  const initialIdentity = useRef(initialWorker);
  const [runs, setRuns] = useState<RunDto[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [recovery, setRecovery] = useState<RunRecoveryResponse>();
  const [text, setText] = useState(() => subagentsService.getPendingFollowUp(id)?.text ?? '');
  const [showFollowUp, setShowFollowUp] = useState(true);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null);
  const [acknowledgedApproval, setAcknowledgedApproval] = useState<SubagentApprovalReceipt>();
  const operation = useRef<{ text: string; key: string; parentRunId: string } | undefined>(subagentsService.getPendingFollowUp(id));
  const mounted = useRef(true);
  const requestRevision = useRef(0);
  const requestController = useRef(new AbortController());
  const pendingRefresh = useRef<Promise<void> | undefined>(undefined);
  const queuedRefresh = useRef<{ promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | undefined>(undefined);
  const backgroundRefresh = useRef<ReturnType<typeof createSubagentRefreshScheduler> | undefined>(undefined);
  const refreshMediaUrl = useConversationImageRecovery(worker?.conversationId);
  const authPause = useRef(authenticationRequired);
  authPause.current = authenticationRequired;

  const loadSnapshot = useCallback(async () => {
    if (authPause.current) return;
    const signal = requestController.current.signal;
    const revision = ++requestRevision.current;
    const current = await subagentsService.getSubagent(id, signal);
    const [history, transcript, snapshot] = await Promise.all([
      subagentsService.listRuns(id, signal),
      messageService.getMessagesByConversationId(current.conversationId, { includeIntermediate: true }),
      current.currentRunId || current.latestRunId
        ? subagentsService.recoverRun((current.currentRunId || current.latestRunId)!, signal)
        : undefined,
    ]);
    if (!mounted.current || signal?.aborted || revision !== requestRevision.current) return;
    setWorker(previous => retainSubagentName(current, previous ?? initialIdentity.current));
    setRuns(history);
    setMessages(transcript);
    setRecovery(snapshot);
    const receipt = snapshot && (subagentsService.getApprovalReceipt(snapshot.runId, snapshot.pendingApproval?.approvalRequestId)
      ?? subagentsService.getApprovalReceipt(snapshot.runId));
    setAcknowledgedApproval(previous => receipt ?? (previous?.runId === snapshot?.runId ? previous : undefined));
    setNeedsRefresh(false);
    setError('');
  }, [id, messageService, subagentsService]);

  const reload = useCallback((): Promise<void> => {
    if (!mounted.current || requestController.current.signal.aborted) return Promise.resolve();
    if (pendingRefresh.current) {
      if (!queuedRefresh.current) {
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
        queuedRefresh.current = { promise, resolve, reject };
      }
      return queuedRefresh.current.promise;
    }

    const operation = loadSnapshot();
    pendingRefresh.current = operation;
    const finish = () => {
      if (pendingRefresh.current !== operation) return;
      pendingRefresh.current = undefined;
      const queued = queuedRefresh.current;
      queuedRefresh.current = undefined;
      if (queued) void reload().then(queued.resolve, queued.reject);
    };
    void operation.then(finish, finish);
    return operation;
  }, [loadSnapshot]);

  const refresh = useCallback(() => {
    const controller = requestController.current;
    void reload().catch(error_ => {
      if (mounted.current && !controller.signal.aborted) setError(errorMessage(error_));
    });
  }, [reload]);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    requestController.current = controller;
    const scheduler = createSubagentRefreshScheduler(refresh, 3000);
    backgroundRefresh.current = scheduler;
    const refreshImmediately = () => scheduler.immediate();
    refreshImmediately();
    window.addEventListener('focus', refreshImmediately);
    window.addEventListener('online', refreshImmediately);
    window.addEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    return () => {
      mounted.current = false;
      controller.abort();
      scheduler.dispose();
      backgroundRefresh.current = undefined;
      requestRevision.current += 1;
      pendingRefresh.current = undefined;
      queuedRefresh.current?.resolve();
      queuedRefresh.current = undefined;
      window.removeEventListener('focus', refreshImmediately);
      window.removeEventListener('online', refreshImmediately);
      window.removeEventListener(SUBAGENT_ACTIVITY_EVENT, scheduler.schedule);
    };
  }, [refresh, reload]);

  const currentRunId = worker?.currentRunId;
  const activity = worker ? subagentInspectionActivity(worker, recovery, acknowledgedApproval) : undefined;
  const sequence = recovery?.latestSequence;
  const waiting = (!initialRunId || initialRunId === currentRunId) && worker?.state === 'open' && !!currentRunId && currentRunId === recovery?.runId
    && recovery.status === 'running' && recovery.pendingApproval?.status === 'pending' && !matchesSubagentApproval(recovery, acknowledgedApproval);
  useEffect(() => {
    if (!currentRunId || sequence === undefined || waiting || authenticationRequired) return;
    const controller = new AbortController();
    void subagentsService.watchRun(currentRunId, sequence, () => backgroundRefresh.current?.schedule(), controller.signal)
      .then(() => { if (!controller.signal.aborted) backgroundRefresh.current?.immediate(); })
      .catch(error_ => { if (!controller.signal.aborted) setError(`${errorMessage(error_)} Refresh to reconnect.`); });
    return () => controller.abort();
  }, [currentRunId, sequence, waiting, refresh, subagentsService, authenticationRequired]);

  const lifecycle = worker?.state;
  useEffect(() => {
    if (!lifecycle || lifecycle === 'closed') return;

    const timer = window.setInterval(() => {
      if (!busy) backgroundRefresh.current?.schedule();
    }, 3000);

    return () => window.clearInterval(timer);
  }, [lifecycle, busy, refresh]);

  const perform = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setActionNotice('');
    try {
      await action();
      if (mounted.current) setNeedsRefresh(true);
      await reload();
    } catch (error_) {
      if (error_ instanceof SubagentFollowUpPendingError && mounted.current) {
        const pending = subagentsService.getPendingFollowUp(id);
        if (pending) {
          operation.current = pending;
          setText(pending.text);
        }
      }
      if (error_ instanceof SubagentCurrentWorkChangedError) {
        if (mounted.current) setActionNotice(error_.message);
        await reload().catch(refreshError => { if (mounted.current) setError(errorMessage(refreshError)); });
      } else if (mounted.current) setError(errorMessage(error_));
    } finally {
      if (mounted.current) {
        setBusy(false);
        setDecision(null);
      }
    }
  };

  const stopCurrentWork = () => {
    const expectedRunId = worker?.currentRunId;
    if (expectedRunId) void perform(() => subagentsService.stopCurrentWork(id, expectedRunId));
  };

  const followUp = () => perform(async () => {
    const content = text.trim();
    if (!content || !activeParentRunId || pendingParentChanged) return;
    if (operation.current?.text !== content) operation.current = { text: content, key: crypto.randomUUID(), parentRunId: activeParentRunId };
    try {
      await subagentsService.followUp(id, [{ type: 'text', text: content }], operation.current.key, operation.current.parentRunId);
      operation.current = undefined;
      setText('');
    } catch (error_) {
      operation.current = subagentsService.getPendingFollowUp(id);
      throw error_;
    }
  });

  const recoverFollowUp = () => perform(async () => {
    try {
      await subagentsService.recoverPendingFollowUp(id);
      setText('');
    } finally {
      operation.current = subagentsService.getPendingFollowUp(id);
    }
  });

  const approve = (choice: 'approve' | 'reject') => {
    const approval = recovery?.pendingApproval;
    if (!approval || !waiting || worker?.currentRunId !== recovery?.runId) return;
    const toolIdentities = subagentApprovalToolIdentities(subagentTranscript(messages, recovery, recovery.conversationId), recovery.runId, approval.approvalRequestId);
    setDecision(choice);
    void perform(async () => {
      const receipt = await subagentsService.decideApproval(recovery.runId, approval.approvalRequestId, choice, toolIdentities);
      if (mounted.current) setAcknowledgedApproval(receipt);
    });
  };

  const transcript = worker ? subagentTranscript(messages, recovery, worker.conversationId, acknowledgedApproval) : messages;
  const controlsDisabled = busy || needsRefresh || authenticationRequired;
  const pendingParentChanged = !!operation.current && operation.current.parentRunId !== activeParentRunId;
  const followUpDisabled = controlsDisabled || !activeParentRunId || pendingParentChanged;
  let followUpDescription = 'Retained for this conversation. Available for another assignment when the next parent task is active.';
  if (pendingParentChanged)
    followUpDescription = 'An earlier follow-up is unconfirmed for a previous parent task. Recover the original request before assigning more work.';
  else if (activeParentRunId)
    followUpDescription = `Follow-ups belong to the active parent Run ${activeParentRunId} and queue behind the worker's current turn.`;
  const reports = [...new Map((worker?.reports ?? []).map(report => [report.id, report])).values()]
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.sequence - right.sequence);

  const closeWorker = () => perform(async () => {
    const closed = await subagentsService.close(id);
    if (mounted.current) {
      requestRevision.current += 1;
      setWorker(current => ({ ...closed, name: closed.name?.trim() ? closed.name : current?.name,
        assignment: closed.assignment ?? current?.assignment, reports: closed.reports ?? current?.reports }));
      setRecovery(undefined);
    }
  });

  return <section className="subagent-inspector" aria-labelledby={`${inspectorId}-title`}>
    <Button variant="link" className="subagent-back" onClick={onHide}>{fromTeam ? '← Back to team' : '← All subagents'}</Button>
    <h2 className="subagent-inspector__title" id={`${inspectorId}-title`}>{worker ? subagentTaskTitle(worker) : 'Subagent'}</h2>
      {error && !authenticationRequired && <Alert variant="warning">{error}</Alert>}
      {actionNotice && <Alert variant="warning">{actionNotice}</Alert>}
      {!worker && !error && <Spinner animation="border" role="status" aria-label="Loading worker" />}
      {worker && <>
        <div className="subagent-inspector__metadata">
          <WorkerStatus worker={worker} activity={activity} />
        </div>
        <div className="subagent-inspector__actions">
          {error && <Button variant="outline-secondary" onClick={refresh} disabled={busy}>Retry connection</Button>}
          {worker.state === 'open' && <>
            {initialRunId && worker.currentRunId && worker.currentRunId !== initialRunId
              && <p className="small">This worker has a different assignment in progress. Open the current assignment to manage it.</p>}
            {worker.currentRunId && (!initialRunId || worker.currentRunId === initialRunId) && <Button size="sm" variant="outline-secondary" disabled={controlsDisabled} onClick={stopCurrentWork}>Stop current work</Button>}
            <Button size="sm" variant="outline-secondary" disabled={controlsDisabled || !!(initialRunId && worker.currentRunId && worker.currentRunId !== initialRunId)} onClick={() => void closeWorker()}>Close subagent</Button>
          </>}
        </div>
        {needsRefresh && <p className="subagent-muted small" role="status">Action accepted. Refresh the activity before sending another action.</p>}
        {worker.state !== 'open' && <p className="subagent-lifecycle-note">{worker.state === 'closing' ? 'Closing. Outstanding work is stopping; history remains available.' : 'Closed. The conversation, results and Run history remain available.'}</p>}
        {worker.state === 'open' && <p className="subagent-lifecycle-note subagent-lifecycle-note--retained">{subagentRetentionNote(worker)}</p>}
        {activity?.label === 'Paused for budget' && <p className="subagent-lifecycle-note" role="status">{activity.update}</p>}
        <div className="subagent-inspector__details">
        <details><summary>Details and instructions</summary>
          <WorkerMetadata worker={worker} />
          {worker.sharedContext === 'assignment' && <p>Shared context: the assignment and this worker's own conversation.</p>}
          {worker.instructions && <><strong>Instructions</strong><pre className="text-wrap">{worker.instructions}</pre></>}
        </details>
        </div>
        <SubagentActivityTimeline conversationId={worker.conversationId} subagentId={worker.id} runs={runs} messages={transcript} reports={reports}
          initialRunId={initialRunId} focusedParentRunId={focusedParentRunId} onRefreshMediaUrl={refreshMediaUrl} onAllActivityChange={setShowFollowUp} />
        {waiting && !needsRefresh && !authenticationRequired && recovery.pendingApproval && <ToolApprovalMessage pendingApproval={recovery.pendingApproval} decisionInFlight={decision} onApprovalDecision={approve} />}
        {worker.state === 'open' && onTeamFollowUp && !operation.current
          && <Button size="sm" className="mt-2" disabled={controlsDisabled} onClick={onTeamFollowUp}>Add follow-up to plan</Button>}
        {worker.state === 'open' && showFollowUp && (!onTeamFollowUp || !!operation.current) ? <Form onSubmit={event => { event.preventDefault(); void followUp(); }} className="mt-3">
          <Form.Group controlId={`${inspectorId}-followup`}><Form.Label>Follow up</Form.Label>
            <Form.Control as="textarea" rows={3} value={text} onChange={event => setText(event.target.value)} disabled={followUpDisabled} />
            <Form.Text>{followUpDescription}</Form.Text>
          </Form.Group>
          {pendingParentChanged && <Button type="button" variant="outline-secondary" className="mt-2 me-2" disabled={controlsDisabled} onClick={() => void recoverFollowUp()}>Recover previous follow-up</Button>}
          <Button type="submit" className="mt-2" disabled={followUpDisabled || !text.trim()}>Send follow-up</Button>
        </Form> : null}
      </>}
  </section>;
};
