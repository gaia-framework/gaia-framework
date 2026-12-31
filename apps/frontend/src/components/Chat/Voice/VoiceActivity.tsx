import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import { useVoiceTaskReview } from '../../../hooks/voice/useVoiceTaskReview';
import { useTheme } from '../../../hooks/useTheme';
import { useSubagentTaskGroups } from '../../../hooks/useSubagentTaskGroups';
import type { VoiceTaskReview } from '../../../services/voice/VoiceTaskReview';
import { voiceTaskPresentation } from '../../../services/voice/VoiceTaskPresentation';
import { reviewableTools } from '../Tools/toolApprovalPolicy';
import { useMailScheduleReview, type MailScheduleReview } from '../Tools/useMailScheduleReview';
import ToolApprovalContent from '../Tools/ToolApprovalContent';
import Message from '../Messages/Message';
import { ConversationSubagents } from '../Subagents/ConversationSubagents';
import { SubagentsPanel } from '../Subagents/SubagentsPanel';
import { subagentActivity } from '../Subagents/subagentPresentation';

type Live = ReturnType<typeof useLiveVoiceProtocol>;
type Report = (id: string, review: VoiceTaskReview | undefined) => void;

/** Observation belongs to the call; dismissing Activity cannot lose a decision. */
function TaskObserver({ id, conversationId, report }: { id: string; conversationId: string; report: Report }) {
  const review = useVoiceTaskReview(id, conversationId);
  const state = review?.state;
  useEffect(() => report(id, review), [id, report, review, state, state?.run.status,
    review?.error, review?.decision, review?.cancelling, review?.answering, review?.answerSubmittedFor, review?.retryAnswerText]);
  return null;
}
function isActive(review?: VoiceTaskReview) {
  return !review?.state || !!review.state.snapshot.voiceContext || ['queued', 'running'].includes(review.state.run.status);
}
function attention(review?: VoiceTaskReview) {
  return !!review?.state?.snapshot.voiceContext || review?.state?.snapshot.pendingApproval?.status === 'pending'
    || !!review?.error || review?.state?.run.status === 'failed';
}

function approvalNotice(ids: string[], reviews: Record<string, VoiceTaskReview | undefined>, childApproval: boolean) {
  if (!ids.length)
    return childApproval ? { text: 'Subagent approval required', action: 'Review activity' } : undefined;

  if (ids.length > 1)
    return { text: ids.length + ' tasks need approval', action: 'Review approvals' };

  const calls = reviews[ids[0]]?.state?.snapshot.pendingApproval?.gatedToolCalls;
  const name = Array.isArray(calls) && calls.length === 1 ? calls[0]?.toolName : undefined;
  const tool = typeof name === 'string' && name.trim() ? name : undefined;

  return { text: 'Approval required', tool, action: 'Review approval' };
}

function status(review?: VoiceTaskReview): string {
  if (review?.state?.snapshot.pendingApproval?.status === 'pending') return 'Needs approval';
  if (review?.state?.snapshot.voiceContext) return 'Needs clarification';
  if (review?.error) return 'Needs attention';
  return (review?.state?.run.statusDetail ?? review?.state?.run.status ?? 'Loading').replaceAll('_', ' ');
}

function TaskDetails({ review, visible, schedules }: Readonly<{ review?: VoiceTaskReview; visible: boolean; schedules: MailScheduleReview }>) {
  const state = review?.state;
  const result = state?.result?.message;
  const approval = state?.snapshot.pendingApproval;
  const context = state?.snapshot.voiceContext;
  const [answer, setAnswer] = useState('');
  const answerId = useId();
  useEffect(() => setAnswer(''), [context?.holdId]);
  useEffect(() => visible && result?.id ? voiceTaskPresentation.present({}, result.id) : undefined, [visible, result?.id]);
  const content = result?.content ?? state?.snapshot.partialMessage?.contentItems ?? [];
  const displayContent = approval?.status === 'pending'
    ? content.filter(item => item.type !== 'tool_invocation' || (!item.pendingApproval && item.status !== 'requires_approval')) : content;
  return <div className="voice-task-card">
    {review?.error && <div role="alert" className="alert alert-warning">{review.error}
      <Button variant="link" size="sm" onClick={() => void review.refresh().catch(() => undefined)}>Refresh status</Button>
    </div>}
    {context && <Form onSubmit={event => { event.preventDefault(); void review?.answer(review.retryAnswerText ?? answer); }}>
      <Form.Group controlId={answerId} className="mb-3">
        <Form.Label>{context.question}</Form.Label>
        <Form.Control as="textarea" rows={2} maxLength={6000} value={review?.retryAnswerText ?? answer}
          onChange={event => setAnswer(event.target.value)}
          disabled={review?.answering || review?.retryAnswerText !== undefined || review?.answerSubmittedFor === context.holdId} />
      </Form.Group>
      <Button type="submit" disabled={!(review?.retryAnswerText ?? answer).trim() || review?.answering || review?.answerSubmittedFor === context.holdId}>
        {review?.answering ? 'Sending…' : review?.answerSubmittedFor === context.holdId ? 'Answer submitted' : review?.retryAnswerText ? 'Retry answer' : 'Send answer'}
      </Button>
    </Form>}
    {approval?.status === 'pending' && <ToolApprovalContent pendingApproval={approval} scheduleReview={schedules} compactHeading />}
    {state && <Message message={{
      ...result, id: result?.id ?? state.run.id, runId: state.run.id, role: 'assistant', content: displayContent,
    }} activity={<SubagentsPanel parentRunId={state.run.id} active={isActive(review)} embedded />} />}
  </div>;
}
function TaskActions({ review, schedulesReady }: Readonly<{ review?: VoiceTaskReview; schedulesReady: boolean }>) {
  const approval = review?.state?.snapshot.pendingApproval;
  return <>
    {review?.state && isActive(review) && <div className="voice-activity-cancel">
      <Button variant="outline-danger" disabled={review.cancelling} onClick={() => void review.cancel()}>
        {review.cancelling ? 'Cancelling…' : 'Cancel task'}
      </Button>
    </div>}
    {approval?.status === 'pending' && <div className="voice-activity-decisions" aria-label="Approval decision">
      <Button variant="outline-secondary" disabled={review?.decision !== null}
        onClick={() => void review?.decide(approval.approvalRequestId, 'reject')}>{review?.decision === 'reject' ? 'Rejecting…' : 'Reject'}</Button>
      <Button variant="primary" disabled={review?.decision !== null || !schedulesReady || !reviewableTools(approval).canApprove}
        onClick={() => void review?.decide(approval.approvalRequestId, 'approve')}>{review?.decision === 'approve' ? 'Approving…' : 'Approve'}</Button>
    </div>}
  </>;
}

function cycleActivityFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab') return;
  const root = event.currentTarget;
  const controls = Array.from(root.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
  )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
    && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
  const active = root.ownerDocument.activeElement;
  const boundary = event.shiftKey ? controls[0] : controls.at(-1);
  if (!controls.length || active === boundary || active === root) {
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
  }
}

export interface VideoReview {
  element: HTMLDivElement;
  closeVideo: () => void;
}

export function VoiceActivity({ live, onReturn, videoReview }: Readonly<{
  live: Live;
  onReturn?: () => void;
  videoReview?: VideoReview;
}>) {
  const { theme } = useTheme();
  const titleId = useId();
  const title = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const taskList = useRef<HTMLElement>(null);
  const returnTaskId = useRef<string | undefined>(undefined);
  const focused = useRef<HTMLElement | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [inspectingSubagents, setInspectingSubagents] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [reviews, setReviews] = useState<Record<string, VoiceTaskReview | undefined>>({});
  const [taskNames, setTaskNames] = useState<Record<string, string>>({});
  const report = useCallback<Report>((id, review) => {
    setReviews(previous => ({ ...previous, [id]: review }));
    const summary = review?.state?.snapshot.pendingApproval?.summary;
    if (summary) setTaskNames(previous => previous[id] ? previous : { ...previous, [id]: summary });
  }, []);
  const requests = live.pendingRequests?.filter(request => !request.runId && (request.question || request.state === 'accepted_for_dispatch')
    && !['admitted', 'resolved', 'cancelled'].includes(request.state)) ?? [];
  const active = live.taskIds.filter(id => isActive(reviews[id]));
  const count = active.length + requests.length;
  const name = (id: string) => {
    const title = live.pendingRequests?.find(request => request.runId === id)?.displayName
      ?? taskNames[id] ?? reviews[id]?.state?.snapshot.pendingApproval?.summary ?? 'Task';
    return live.taskIds.length > 1 ? (live.taskIds.indexOf(id) + 1) + '. ' + title : title;
  };
  const parents = live.taskIds.map(id => reviews[id]?.state?.run
    ?? { id, conversationId: live.conversationId ?? '', status: 'running' as const });
  const titles = Object.fromEntries(live.taskIds.map(id => [id, name(id)]));
  const activity = useSubagentTaskGroups(live.conversationId, parents, undefined, [], titles);
  const approvals = live.taskIds.filter(id => reviews[id]?.state?.snapshot.pendingApproval?.status === 'pending'
    && reviews[id]?.decision === null);
  const childApproval = activity.groups.some(group => group.workers.some(worker => subagentActivity(worker).label === 'Needs approval'));
  const notice = approvalNotice(approvals, reviews, childApproval);
  const needsAttention = childApproval || requests.some(request => request.question) || live.taskIds.some(id => attention(reviews[id]));
  const activityVariant = needsAttention ? 'outline-warning' : 'outline-secondary';
  const selectedReview = selected ? reviews[selected] : undefined;
  const schedules = useMailScheduleReview(selectedReview?.state?.snapshot.pendingApproval);
  useLayoutEffect(() => {
    if (onReturn) setOpen(false);
  }, [onReturn]);

  useLayoutEffect(() => {
    if (!returnTaskId.current) return;

    if (selected) {
      if (backButton.current?.getClientRects().length) backButton.current.focus({ preventScroll: true });
    } else {
      const choice = Array.from(taskList.current?.querySelectorAll('button') ?? [])
        .find(button => button.dataset.taskId === returnTaskId.current);
      choice?.focus({ preventScroll: true });
    }
    returnTaskId.current = undefined;
  }, [selected]);

  useLayoutEffect(() => {
    if (!open) { focused.current = undefined; return; }
    const previous = focused.current;
    if (previous && (!previous.isConnected || previous.matches(':disabled') || !previous.getClientRects().length)
      && (document.activeElement === document.body || document.activeElement === previous)) title.current?.focus();
  }, [open, selected, selectedReview?.decision, selectedReview?.state?.run.status,
    selectedReview?.state?.snapshot.pendingApproval?.status, selectedReview?.state?.snapshot.pendingApproval?.approvalRequestId,
    selectedReview?.state?.snapshot.voiceContext?.holdId, selectedReview?.answering, selectedReview?.answerSubmittedFor]);
  const multiple = live.taskIds.length + requests.length > 1;
  const show = () => {
    if (approvals.length) setSelected(approvals.length === 1 ? approvals[0] : undefined);
    else if (active.length === 1 && !requests.length) setSelected(active[0]);
    else if (!selected || !live.taskIds.includes(selected)) setSelected(live.taskIds.length === 1 ? live.taskIds[0] : undefined);
    setOpen(true);
  };
  return <>
    {live.conversationId && live.taskIds.map(id => <TaskObserver key={id} id={id} conversationId={live.conversationId!} report={report} />)}
    {videoReview && needsAttention && createPortal(
      <Button variant="warning" onClick={() => { videoReview.closeVideo(); show(); }}>
        {notice ? 'Stop video and review approval' : 'Stop video and review request'}
      </Button>,
      videoReview.element
    )}
    {onReturn && needsAttention && <span role="status">
      <Button className="voice-review-request" size="sm" variant="outline-warning" onClick={onReturn}>
        {notice?.action ?? 'Review request'}
      </Button>
    </span>}
    {!onReturn && notice && <span className="voice-approval-required" role="status" aria-atomic="true">
      <strong>{notice.text}</strong>{' '}
      {notice.tool && <span title={notice.tool}>{notice.tool}</span>}
    </span>}
    {!onReturn && (live.taskIds.length > 0 || requests.length > 0) && <Button size="sm"
      variant={notice ? 'primary' : activityVariant}
      aria-haspopup="dialog" aria-expanded={open} onClick={show}>
      {notice?.action ?? <>Activity{count ? ' (' + count + ')' : ''}{needsAttention ? ' · Needs attention' : ''}</>}
    </Button>}
    <Modal show={open && !onReturn} onHide={() => setOpen(false)} size="lg" centered scrollable
      onKeyDown={cycleActivityFocus} onFocusCapture={(event: FocusEvent<HTMLDivElement>) => { focused.current = event.target as HTMLElement; }}
      className={'voice-task-modal voice-activity-modal ' + theme} data-bs-theme={theme} aria-labelledby={titleId}>
      <Modal.Header closeButton><Modal.Title ref={title} tabIndex={-1} id={titleId}>Activity</Modal.Title></Modal.Header>
      <Modal.Body className="voice-activity-body">
        <a href={import.meta.env.BASE_URL + "desk"} target="_blank" rel="noopener noreferrer" className="text-reset">Review contacts, drafts and files in Desk</a>
        <ConversationSubagents conversationId={live.conversationId} embedded onInspectionChange={setInspectingSubagents}
          parents={parents} activity={activity} messages={[]} titles={titles}>
        <div className={'voice-activity-layout' + (selected ? ' has-selection' : '')}>
          {(multiple || !selected) && <nav ref={taskList} className="voice-activity-navigation" aria-label="Tasks">
            {live.taskIds.map(id => <Button key={id} variant="light" className="voice-activity-choice" aria-current={selected === id ? 'true' : undefined}
              data-task-id={id} onClick={() => {
                returnTaskId.current = id;
                setSelected(id);
              }}>
              <strong>{name(id)}</strong>{' '}<span>{status(reviews[id])}</span>
            </Button>)}
            {requests.map(request => <div key={request.id} className="voice-activity-choice">
              <strong>{request.displayName ?? request.summary}</strong><span>{request.question ? 'Needs information' : 'Queued'}</span>
              {request.question && <a href={'#voice-question-' + request.id} onClick={() => setOpen(false)}>View question</a>}
            </div>)}
          </nav>}
          {selected ? <section key={selected} className="voice-activity-detail" aria-label="Task details">
            <Button ref={backButton} className="voice-activity-back" variant="link" onClick={() => {
              returnTaskId.current = selected;
              setSelected(undefined);
            }}>Back to tasks</Button>
            {/* Keep the scroll pane in the tab order so Page Down works without tabbing through every tool. */}
            <section className="voice-activity-detail-scroll" aria-label="Task content" tabIndex={0}>
              <h2>{name(selected)}</h2>
              <p className="voice-activity-status" role="status">
                {isActive(selectedReview) && !attention(selectedReview) && <Spinner as="span" size="sm" animation="border" aria-hidden="true" />}
                {status(selectedReview)}
              </p>
              <TaskDetails review={selectedReview} visible={open} schedules={schedules} />
            </section>
          </section> : <p className="voice-activity-empty">Select a task to view its details.</p>}
        </div>
        </ConversationSubagents>
      </Modal.Body>
      {selectedReview?.state && !inspectingSubagents && (isActive(selectedReview) || selectedReview.state.snapshot.pendingApproval?.status === 'pending') && (
        <Modal.Footer className="voice-activity-footer">
          <TaskActions key={JSON.stringify([selected, selectedReview.state.snapshot.pendingApproval?.approvalRequestId])}
            review={selectedReview} schedulesReady={schedules.ready} />
        </Modal.Footer>
      )}
    </Modal>
  </>;
}

