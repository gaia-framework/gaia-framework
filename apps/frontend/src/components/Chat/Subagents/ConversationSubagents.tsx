import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Offcanvas } from 'react-bootstrap';
import type { RunDto, SubagentDto } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import { useActiveSubagentParentRun } from '../../../hooks/useActiveSubagentParentRun';
import { useSubagentTaskGroups } from '../../../hooks/useSubagentTaskGroups';
import type { ChatMessage } from '../../../types';
import { SubagentConversationContext, type SubagentTaskGroupsActivity } from './SubagentConversationContext';
import { SubagentInspector, SubagentWorkerList, subagentSummary } from './SubagentsPanel';
import { uniqueSubagents } from './subagentAssignments';
import { TeamPanel } from './TeamPanel';
import { SubagentSessionNotice } from './SubagentSessionNotice';

const noFocusedWorkers: SubagentDto[] = [];

interface Navigation {
  conversationId?: string;
  expanded: boolean;
  parentId?: string;
  workerId?: string;
  assignmentId?: string;
  followUpFor?: string;
}

interface ConversationSubagentsProps {
  conversationId?: string;
  parents: RunDto[];
  activeRunId?: string;
  messages: ChatMessage[];
  children: ReactNode;
  embedded?: boolean;
  onInspectionChange?: (expanded: boolean) => void;
  titles?: Readonly<Record<string, string>>;
  /** Call activity stays observed even when its containing dialog is closed. */
  activity?: SubagentTaskGroupsActivity;
  historyAuthenticationRequired?: boolean;
  onRetryHistory?: () => void;
}

/** Scope a plan to its participants while keeping historical workers available for follow-up. */
export const ConversationSubagents = ({
  conversationId, parents, activeRunId, messages, children,
  embedded = false, onInspectionChange, titles, activity, historyAuthenticationRequired, onRetryHistory,
}: ConversationSubagentsProps) => {
  const { theme } = useTheme();
  const { subagentsService } = useServices();
  const [extraParents, setExtraParents] = useState<{ conversationId?: string; runs: RunDto[] }>({ runs: [] });
  const [lookup, setLookup] = useState<{ conversationId?: string; parentId?: string; error?: string }>();
  const request = useRef<AbortController | undefined>(undefined);
  const headingId = useId();
  const additionalParents = extraParents.conversationId === conversationId
    ? extraParents.runs.filter(run => !parents.some(parent => parent.id === run.id)) : [];
  const sharedActivity = activity?.conversationId === conversationId ? activity : undefined;
  const [navigation, setNavigation] = useState<Navigation>({ expanded: false });
  const current = navigation.conversationId === conversationId ? navigation : { expanded: false };
  const { run: activeParent, error: activeParentError, authenticationRequired: activeAuthenticationRequired, retry: retryActiveParent } = useActiveSubagentParentRun(conversationId, activeRunId, current.expanded);
  const fallback = useSubagentTaskGroups(
    conversationId, sharedActivity ? additionalParents : [...parents, ...additionalParents],
    sharedActivity ? undefined : activeParent?.id ?? activeRunId, messages, titles, !sharedActivity || additionalParents.length > 0,
  );
  const groups = sharedActivity ? [...sharedActivity.groups, ...fallback.groups] : fallback.groups;
  const authenticationRequired = !!historyAuthenticationRequired || !!activeAuthenticationRequired || groups.some(group => group.authenticationRequired);
  const retry = () => { sharedActivity?.retry(); fallback.retry(); };
  const workerButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusWorker = useRef<string | undefined>(undefined);
  const focusParent = useRef<string | undefined>(undefined);
  const [drawerEntered, setDrawerEntered] = useState(false);
  const scope = useRef(conversationId);
  scope.current = conversationId;

  const open = (parentId?: string) => {
    focusParent.current = parentId;
    setDrawerEntered(false);
    setNavigation({ conversationId, parentId, expanded: true });
    request.current?.abort();
    if (!parentId || groups.some(group => group.run.id === parentId)) {
      setLookup(undefined);
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setLookup({ conversationId, parentId });
    void subagentsService.getParentRun(parentId, controller.signal).then(run => {
      if (controller.signal.aborted || scope.current !== conversationId) return;
      if (run.conversationId !== conversationId || run.parentRunId || run.subagentId) throw new Error('This task is not available in this conversation.');
      setExtraParents(previous => ({ conversationId, runs: [...(previous.conversationId === conversationId ? previous.runs.filter(item => item.id !== run.id) : []), run].slice(-20) }));
      setLookup(undefined);
    }).catch(error => {
      if (!controller.signal.aborted && scope.current === conversationId) setLookup({ conversationId, parentId, error: error instanceof Error ? error.message : 'Unable to load this task.' });
    });
  };
  useEffect(() => () => request.current?.abort(), [conversationId]);

  const close = () => setNavigation(value => ({ ...value, expanded: false }));
  const visibleGroups = groups.filter(group => group.workers.length || group.error || group.team || group.teamMode);
  const plans = visibleGroups.filter(group => group.team || (group.teamMode && ['queued', 'running'].includes(group.run.status)));
  const activeTeam = plans.find(group => group.run.id === activeParent?.id);
  const plan = current.parentId !== undefined ? plans.find(group => group.run.id === current.parentId) : activeTeam ?? plans[0];
  const selectedWorkers = uniqueSubagents(visibleGroups.flatMap(group => group.workers));
  const focusedWorkers = groups.find(group => group.run.id === current.parentId)?.workers ?? noFocusedWorkers;
  const participants = plan ? uniqueSubagents(plan.workers) : selectedWorkers;
  const total = participants.length;
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if ((!embedded && !drawerEntered) || !current.expanded || current.workerId || !current.parentId || focusParent.current !== current.parentId) return;
    const target = focusedWorkers.find(worker => workerButtons.current.has(worker.id));
    if (target) {
      workerButtons.current.get(target.id)?.focus();
      focusParent.current = undefined;
    }
  }, [current.expanded, current.parentId, current.workerId, focusedWorkers, embedded, drawerEntered]);

  useEffect(() => { onInspectionChange?.(current.expanded); }, [current.expanded, onInspectionChange]);
  const backToGroups = () => {
    focusWorker.current = current.workerId;
    setNavigation(value => ({ ...value, workerId: undefined, assignmentId: undefined }));
    if (!authenticationRequired) retry();
  };

  useEffect(() => {
    if (current.workerId || !focusWorker.current) return;
    const source = returnTo.current;
    if (source?.isConnected && !source.closest('[hidden]')) source.focus();
    else workerButtons.current.get(focusWorker.current)?.focus();
    returnTo.current = null;
    focusWorker.current = undefined;
  }, [current.workerId]);

  const sessionNotice = <SubagentSessionNotice conversationId={conversationId} onRetry={() => { onRetryHistory?.(); retryActiveParent(); retry(); }} />;
  let lookupNotice = !visibleGroups.length && <p role="status">No subagent activity found in this conversation.</p>;
  if (lookup && lookup.conversationId === conversationId && lookup.parentId === current.parentId)
    lookupNotice = lookup.error
      ? <Alert variant="warning">{lookup.error} <Button variant="link" onClick={() => open(current.parentId)}>Retry</Button></Alert>
      : <p role="status">Loading task activity…</p>;
  const inspect = (workerId: string, assignmentId?: string) => {
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (scope.current === conversationId) setNavigation({
      conversationId, parentId: plan?.run.id ?? current.parentId, workerId, assignmentId, expanded: true,
    });
  };
  const agents = <>
    <p className="subagent-overview-summary" role="status">{subagentSummary(participants)}
      <span>Each subagent appears once. Open one to see its assignments, progress and results.</span></p>
    <SubagentWorkerList workers={participants} buttonRefs={workerButtons.current} onSelect={inspect} />
    {!plan && selectedWorkers.length > 0 && <p className="subagent-muted small mt-3">Subagents from recent conversation tasks. Message buttons focus the matching assignment in details.</p>}
  </>;
  const details = <>
    {authenticationRequired && sessionNotice}
    {activeParentError && !authenticationRequired && <Alert variant="warning">{activeParentError} <Button variant="link" size="sm" onClick={retryActiveParent}>Retry</Button></Alert>}
    {current.workerId && <SubagentInspector key={`${conversationId}:${current.workerId}`} id={current.workerId} initialWorker={selectedWorkers.find(worker => worker.id === current.workerId)} activeParentRunId={activeTeam ? undefined : activeParent?.id}
      initialRunId={current.assignmentId} fromTeam={!!plan}
      onTeamFollowUp={activeTeam ? () => setNavigation({ conversationId, parentId: activeTeam.run.id, followUpFor: current.workerId, expanded: true }) : undefined}
      focusedParentRunId={focusedWorkers.some(worker => worker.id === current.workerId) ? current.parentId : undefined} authenticationRequired={authenticationRequired} onHide={backToGroups} />}
    <div hidden={!!current.workerId}>
          {plans.length > 0 && <select aria-label="Team plan" className="team-plan-picker form-select form-select-sm mb-3"
            value={plan?.run.id ?? ''} onChange={event => setNavigation({ conversationId, parentId: event.target.value, expanded: true })}>
            <option value="">All conversation agents</option>
            {plans.map((group, index) => <option key={group.run.id} value={group.run.id}>
              {plans.length > 1 && group.team?.objective ? group.team.objective.slice(0, 64) + ' · ' : 'Team plan · '}
              {group.run.createdAt ? new Date(group.run.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '#' + (index + 1)}
            </option>)}
          </select>}
          {plan && current.expanded ? <TeamPanel key={plan.run.id + (current.followUpFor ?? '')} group={plan} agents={agents} workers={selectedWorkers}
            followUpFor={current.followUpFor} onInspect={inspect} paused={authenticationRequired} /> : agents}
          {visibleGroups.filter(group => group.error && !group.authenticationRequired).map(group => <Alert key={group.run.id} variant="warning" className="mt-2">{group.title}: {group.error} <Button variant="link" size="sm" onClick={retry}>Retry</Button></Alert>)}
          {lookupNotice}
    </div>
  </>;

  return <SubagentConversationContext.Provider value={{ groups, expanded: current.expanded, open, embedded }}>
    {embedded ? <div hidden={current.expanded}>{children}</div> : children}
    {embedded ? current.expanded && <section className={`subagent-embedded subagent-launcher ${theme}`} aria-labelledby={headingId}>
      <Button variant="link" className="subagent-back" onClick={close}>← Back to call activity</Button>
      <h2 id={headingId} className="h5">{plan ? 'Agent team' : 'Subagents'} <span className="subagent-count">{total}</span></h2>
      {details}
    </section> : current.expanded && <Offcanvas id={`${headingId}-drawer`} show={current.expanded} onEntered={() => setDrawerEntered(true)} onHide={close} placement="end" scroll backdrop={false}
      className={`subagent-drawer ${theme}`} aria-labelledby={headingId}>
      <Offcanvas.Header closeButton closeVariant={theme === 'dark' ? 'white' : undefined}>
        <Offcanvas.Title id={headingId}>{plan ? 'Agent team' : 'Subagents'} <span className="subagent-count">{total}</span></Offcanvas.Title>
      </Offcanvas.Header>
      <Offcanvas.Body>{details}</Offcanvas.Body>
    </Offcanvas>}
  </SubagentConversationContext.Provider>;
};
