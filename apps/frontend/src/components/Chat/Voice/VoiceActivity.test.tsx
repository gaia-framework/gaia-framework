import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { VoiceCaptionPreviews } from '../../../utils/voice/VoiceCaptionPreviews';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveVoiceControls } from './LiveVoiceControls';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import type { SubagentDto } from '@gaia-framework/browser-sdk';

const fixtures = vi.hoisted(() => ({
  message: vi.fn(),
  services: {
    subagentsService: { findActiveParentRun: vi.fn(async () => undefined), listSubagents: vi.fn(async () => [] as SubagentDto[]) },
    insightsService: { mailBriefings: vi.fn() },
  },
  subagents: vi.fn(),
  second: undefined as unknown,
  review: {
    state: { run: { id: 'calculator', conversationId: 'conversation', status: 'running', statusDetail: 'awaiting_approval' },
      snapshot: { partialMessage: { contentItems: [
        { type: 'tool_invocation', toolInvocationId: 'pending', status: 'requires_approval', toolId: 'calculator', functionName: 'calculator' },
        { type: 'tool_invocation', toolInvocationId: 'completed', status: 'completed', toolId: 'weather', functionName: 'weather' },
      ] }, pendingApproval: { approvalRequestId: 'approval', status: 'pending', summary: 'Multiply numbers',
        gatedToolCalls: [{ providerCallId: 'call', toolName: 'calculator', summary: 'Multiply numbers',
          requestedPayloadPreview: { left: 37, right: 8, operation: 'multiply' } }] } },
      result: undefined },
    decision: null, error: undefined, cancelling: false, decide: vi.fn(), cancel: vi.fn(), refresh: vi.fn(),
  },
}));
vi.mock('../../../hooks/voice/useVoiceTaskReview', () => ({ useVoiceTaskReview: (id: string) => id === 'second' ? fixtures.second : fixtures.review }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => fixtures.services }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../Messages/Message', () => ({ default: (props: { activity?: React.ReactNode }) => {
  fixtures.message(props);
  return <><p>Task response</p>{props.activity}<button>Copy task response</button></>;
} }));
vi.mock('../Subagents/SubagentsPanel', async importOriginal => {
  const actual = await importOriginal<typeof import('../Subagents/SubagentsPanel')>();
  return { ...actual, SubagentsPanel: (props: { parentRunId: string; active: boolean; embedded: boolean }) => {
    fixtures.subagents(props);
    return <><div aria-label="Subagent review">Child review for {props.parentRunId}</div><actual.SubagentsPanel {...props} /></>;
  } };
});
vi.mock('./VoiceRecordingsButton', () => ({ VoiceRecordingsButton: () => null }));
vi.mock('./LiveVoiceInput', () => ({ LiveVoiceInput: () => null }));
afterEach(() => { cleanup(); vi.clearAllMocks(); fixtures.second = undefined; });
const live = { conversationId: 'conversation', taskIds: ['calculator'], pendingRequests: [
  { id: 'request', runId: 'calculator', state: 'admitted', displayName: 'Calculator' }],
  recordingStatus: 'off' } as unknown as ReturnType<typeof useLiveVoiceProtocol>;

it('can stop sharing to review an approval from the full-screen camera without ending the call', async () => {
  const stop = vi.fn();
  const track = Object.assign(new EventTarget(), { stop });
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
  const play = vi.spyOn(HTMLVideoElement.prototype, 'play').mockResolvedValue(undefined);
  const onEnd = vi.fn();
  try {
    const sharing = { send: vi.fn(), generation: 1, providerDelegation: false };
    render(<LiveVoiceControls live={{ ...live, videoSharing: sharing, entries: [], previews: new VoiceCaptionPreviews() }}
      ready recordingAllowed={false} compact onEnd={onEnd} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share video' }));
    fireEvent.click(screen.getByText('Preview camera'));
    await screen.findByText('Private preview');
    fireEvent.click(screen.getByText('Share camera'));
    fireEvent.click(screen.getByRole('button', { name: 'Stop video and review approval' }));

    const dialog = await screen.findByRole('dialog', { name: 'Activity' });
    expect(within(dialog).getByText('37')).toBeVisible();
    expect(stop).toHaveBeenCalledOnce();
    expect(onEnd).not.toHaveBeenCalled();
  } finally {
    play.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('opens one task directly in an Activity dialog with exact arguments and a separate decision footer', () => {
  render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
  expect(screen.getByRole('status')).toHaveTextContent('Approval required calculator');
  expect(screen.queryByText('37')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
  const dialog = screen.getByRole('dialog', { name: 'Activity' });
  expect(within(dialog).getByRole('heading', { name: 'Calculator' })).toBeVisible();
  expect(within(dialog).getByText('37')).toBeVisible();
  expect(within(dialog).getByLabelText('Subagent review')).toHaveTextContent('Child review for calculator');
  expect(fixtures.subagents).toHaveBeenLastCalledWith({ parentRunId: 'calculator', active: true, embedded: true });
  const activity = within(dialog).getByLabelText('Subagent review');
  expect(within(dialog).getByText('Task response').compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(activity.compareDocumentPosition(within(dialog).getByRole('button', { name: 'Copy task response' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const approve = within(dialog).getByRole('button', { name: 'Approve' });
  expect(approve.closest('.modal-footer')).not.toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Cancel task' }).closest('.modal-footer')).not.toBeNull();
  expect(fixtures.message.mock.lastCall?.[0].message.content.map((item: { toolInvocationId: string }) => item.toolInvocationId)).toEqual(['completed']);
  fireEvent.click(approve);
  expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('approval', 'approve');
});

it('opens the pending approval even when another task is still working', () => {
  fixtures.second = { state: { run: { id: 'second', status: 'running' }, snapshot: {} } };
  render(<LiveVoiceControls live={{ ...live, taskIds: ['second', 'calculator'] }} ready recordingAllowed={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
  const dialog = screen.getByRole('dialog', { name: 'Activity' });
  expect(within(dialog).getByRole('heading', { name: '2. Calculator' })).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
  expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('approval', 'reject');
});

it('never enables the in-call Approve button for incomplete tool details', () => {
  const before = fixtures.review.state;
  fixtures.review.state = { ...before, snapshot: { ...before.snapshot,
    pendingApproval: { ...before.snapshot.pendingApproval, gatedToolCalls: [] } } };
  try {
    render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
    expect(screen.getByRole('alert')).toHaveTextContent('action details are incomplete');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  } finally {
    fixtures.review.state = before;
  }
});

it.each([true, false])('requires an exact in-call briefing preview before approval (complete = %s)', complete => {
  const schedule = {
    provider: 'google', providerAccountId: 'personal', localTime: '09:15',
    timeZone: 'America/Chicago', weekdaysOnly: true, lookbackHours: complete ? 24 : null,
  };
  const call = { providerCallId: 'mail', toolName: 'schedule_mail_briefing', summary: 'Schedule an inbox check',
    requestedPayloadPreview: schedule };
  const pendingApproval = { approvalRequestId: 'mail-check', status: 'pending', summary: call.summary, gatedToolCalls: [call] };
  fixtures.second = { ...fixtures.review, state: { run: { id: 'second', status: 'running' }, snapshot: { pendingApproval } } };
  render(<LiveVoiceControls live={{ ...live, taskIds: ['second'], pendingRequests: [] }} ready recordingAllowed={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Activity' }));
  const approve = dialog.getByRole('button', { name: 'Approve' });
  expect(dialog.getByRole('button', { name: 'Reject' })).toBeEnabled();
  if (complete) {
    expect(dialog.getByText('09:15 · America/Chicago')).toBeVisible();
    expect(dialog.getByText('Last 24 hours')).toBeVisible();
    fireEvent.click(approve);
    expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('mail-check', 'approve');
  } else {
    expect(approve).toBeDisabled();
    expect(dialog.getByRole('alert')).toHaveTextContent('exact mail settings');
    expect(fixtures.review.decide).not.toHaveBeenCalled();
  }
});

it.each([true, false])('locks the in-call cancellation until the matching schedule loads (available = %s)', async available => {
  const id = 'ea89d666-4c4a-41e7-a8dd-33374dea70d0';
  const lookup = Promise.withResolvers<unknown>();
  fixtures.services.insightsService.mailBriefings.mockReturnValueOnce(lookup.promise);
  const call = { providerCallId: 'mail', toolName: 'cancel_mail_tracking', summary: 'Cancel this check',
    requestedPayloadPreview: { type: 'briefing', id } };
  const pendingApproval = { approvalRequestId: 'stop', status: 'pending', gatedToolCalls: [call] };
  fixtures.second = { ...fixtures.review, state: { run: { id: 'second', status: 'running' }, snapshot: { pendingApproval } } };
  render(<LiveVoiceControls live={{ ...live, taskIds: ['second'], pendingRequests: [] }} ready recordingAllowed={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Activity' }));
  const approve = dialog.getByRole('button', { name: 'Approve' });
  const reject = dialog.getByRole('button', { name: 'Reject' });
  expect(approve).toBeDisabled();
  expect(reject).toBeEnabled();
  await act(async () => {
    if (available) lookup.resolve({ items: [{ id, provider: 'google', providerAccountId: 'work', localTime: '09:15',
      timeZone: 'America/Chicago', weekdaysOnly: true, lookbackHours: 24 }] });
    else lookup.reject(new Error('offline'));
  });
  if (available) {
    expect(approve).toBeEnabled();
    fireEvent.click(approve);
    expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('stop', 'approve');
  } else {
    expect(approve).toBeDisabled();
    fireEvent.click(reject);
    expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('stop', 'reject');
  }
});

it('keeps observing approval work while minimized and brings the caller back before reviewing', () => {
  const onReturn = vi.fn();
  const view = render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact onReturn={onReturn} />);
  expect(screen.queryByText('Multiply numbers')).toBeNull();
  expect(screen.queryByText('calculator')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
  expect(onReturn).toHaveBeenCalledOnce();
  expect(fixtures.review.decide).not.toHaveBeenCalled();
  view.rerender(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
  expect(screen.getByRole('button', { name: 'Review approval' })).toBeVisible();
});

it('dismissing Activity does not cancel or recreate accepted work', async () => {
  render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
  const entry = screen.getByRole('button', { name: 'Review approval' });
  entry.focus(); fireEvent.click(entry);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fixtures.review.cancel).not.toHaveBeenCalled();
  expect(fixtures.review.decide).not.toHaveBeenCalled();
  expect(entry).toHaveFocus();
  fireEvent.click(entry);
  expect(screen.getByRole('dialog')).toBeVisible();
});

it('observes child approval attention while closed and reuses that activity when opening the call inspector', async () => {
  const before = fixtures.review.state;
  fixtures.review.state = { ...before, snapshot: { ...before.snapshot,
    pendingApproval: { ...before.snapshot.pendingApproval, status: 'approved' } } };
  const child = {
    id: 'child', parentRunId: 'calculator', rootRunId: 'calculator', conversationId: 'child-conversation',
    state: 'open', revision: 1, currentRunId: 'child-run', currentRunStatus: 'running',
    currentRunStatusDetail: 'waiting_for_approval', task: 'Child calculation', createdAt: '2026-10-21T19:00:00Z',
  } as SubagentDto;
  fixtures.services.subagentsService.listSubagents.mockResolvedValue([child]);
  try {
    render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Review activity' }));
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    fireEvent.click(await within(dialog).findByRole('button', { name: /Subagents.*1 active · 1 need approval/ }));
    expect(await within(dialog).findByRole('button', { name: 'Child calculation: Needs approval' })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(fixtures.services.subagentsService.listSubagents).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    expect(screen.queryByRole('dialog')).toBeNull();
    fixtures.services.subagentsService.listSubagents.mockResolvedValue([{ ...child, currentRunStatusDetail: undefined }]);
    fireEvent.focus(window);
    expect(await screen.findByRole('button', { name: 'Activity (1)' })).toBeVisible();
    expect(fixtures.services.subagentsService.listSubagents).toHaveBeenCalledTimes(2);
    expect(fixtures.review.cancel).not.toHaveBeenCalled();
    expect(fixtures.review.decide).not.toHaveBeenCalled();
  } finally {
    fixtures.review.state = before;
    fixtures.services.subagentsService.listSubagents.mockResolvedValue([]);
  }
});

it('hides the parent decision footer during grouped child inspection and restores its exact owner on return', async () => {
  fixtures.services.subagentsService.listSubagents.mockResolvedValue([{
    id: 'child', parentRunId: 'calculator', rootRunId: 'calculator', conversationId: 'child-conversation',
    state: 'open', revision: 1, currentRunId: 'child-run', currentRunStatus: 'running', task: 'Child calculation',
    createdAt: '2026-10-21T19:00:00Z',
  } as SubagentDto]);
  try {
    render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    expect(within(dialog).getByRole('button', { name: 'Approve' })).toBeVisible();
    fireEvent.click(await within(dialog).findByRole('button', { name: /Subagents.*1 active/ }));
    expect(await within(dialog).findByRole('button', { name: 'Child calculation: Working' })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Cancel task' })).toBeNull();
    expect(fixtures.review.decide).not.toHaveBeenCalled();
    expect(fixtures.review.cancel).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '← Back to call activity' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Approve' }));
    expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('approval', 'approve');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  } finally { fixtures.services.subagentsService.listSubagents.mockResolvedValue([]); }
});


it('names identical tasks separately and applies each footer decision only to its selected request', () => {
  const second = { ...fixtures.review, state: { ...fixtures.review.state, run: { ...fixtures.review.state.run, id: 'second' },
    snapshot: { ...fixtures.review.state.snapshot, pendingApproval: { ...fixtures.review.state.snapshot.pendingApproval, approvalRequestId: 'second-approval' } } },
    decide: vi.fn() };
  fixtures.second = second;
  render(<LiveVoiceControls live={{ ...live, taskIds: ['calculator', 'second'], pendingRequests: [] }} ready recordingAllowed={false} compact />);
  expect(screen.getByRole('status')).toHaveTextContent('2 tasks need approval');
  fireEvent.click(screen.getByRole('button', { name: 'Review approvals' }));
  const dialog = screen.getByRole('dialog', { name: 'Activity' });
  expect(within(dialog).queryByRole('button', { name: 'Approve' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: '1. Multiply numbers Needs approval' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
  expect(fixtures.review.decide).toHaveBeenCalledExactlyOnceWith('approval', 'approve');
  expect(second.decide).not.toHaveBeenCalled();
  const oldReject = within(dialog).getByRole('button', { name: 'Reject' });
  fireEvent.pointerDown(oldReject);
  fireEvent.click(within(dialog).getByRole('button', { name: '2. Multiply numbers Needs approval' }));
  expect(oldReject).not.toBeInTheDocument();
  fireEvent.click(oldReject);
  expect(second.decide).not.toHaveBeenCalled();
  expect(fixtures.subagents).toHaveBeenLastCalledWith({ parentRunId: 'second', active: true, embedded: true });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
  expect(second.decide).toHaveBeenCalledExactlyOnceWith('second-approval', 'reject');
  expect(fixtures.review.decide).toHaveBeenCalledTimes(1);
});


it('opens each task at the top and returns focus to the previous task in the list', () => {
  fixtures.second = fixtures.review;
  render(<LiveVoiceControls live={{ ...live, taskIds: ['calculator', 'second'] }} ready recordingAllowed={false} compact />);
  fireEvent.click(screen.getByRole('button', { name: 'Review approvals' }));

  const list = screen.getByRole('navigation', { name: 'Tasks' });
  const [first, second] = within(list).getAllByRole('button');
  // jsdom has no layout. The task becomes visible again when Back returns to the list.
  vi.spyOn(second, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  list.scrollTop = 100;
  fireEvent.click(first);
  const content = screen.getByRole('region', { name: 'Task content' });
  expect(content.tabIndex).toBe(0);
  content.scrollTop = 300;

  fireEvent.click(second);
  expect(screen.getByRole('region', { name: 'Task content' }).scrollTop).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
  expect(second).toHaveFocus();
  expect(list.scrollTop).toBe(100);
  expect(screen.queryByRole('region', { name: 'Task content' })).toBeNull();
});

it('cycles keyboard focus at both Activity boundaries instead of entering browser chrome', () => {
  const rectangles = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  try {
    render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    const close = within(dialog).getByRole('button', { name: 'Close' });
    const approve = within(dialog).getByRole('button', { name: 'Approve' });
    approve.focus(); fireEvent.keyDown(approve, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(approve).toHaveFocus();
  } finally { rectangles.mockRestore(); }
});


it('keeps focus inside Activity when a voice decision removes the focused approval button', () => {
  const before = fixtures.review.state;
  const rectangles = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  try {
    const view = render(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Review approval' }));
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    within(dialog).getByRole('button', { name: 'Approve' }).focus();
    fixtures.review.state = { ...before, run: { ...before.run, status: 'completed' },
      snapshot: { ...before.snapshot, pendingApproval: { ...before.snapshot.pendingApproval, status: 'approved' } } };
    view.rerender(<LiveVoiceControls live={live} ready recordingAllowed={false} compact />);
    expect(within(dialog).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByText('Approval required')).toBeNull();
    expect(within(dialog).getByText('Activity')).toHaveFocus();
    expect(fixtures.review.decide).not.toHaveBeenCalled();
  } finally { fixtures.review.state = before; rectangles.mockRestore(); }
});

it('keeps completed work with a clarification hold counted, actionable and focused until the hold resolves', () => {
  const rectangles = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const held = { ...fixtures.review, state: { ...fixtures.review.state,
    run: { id: 'second', status: 'completed' }, snapshot: { partialMessage: { contentItems: [] },
      voiceContext: { sessionId: 'session', taskId: 'task', taskRevision: 1, holdId: 'hold', question: 'Which location?' } } },
    answer: vi.fn(), cancel: vi.fn() };
  fixtures.second = held;
  const call = { ...live, taskIds: ['second'], pendingRequests: [] };
  try {
    const view = render(<LiveVoiceControls live={call} ready recordingAllowed={false} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity (1) · Needs attention' }));
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    expect(within(dialog).getByText('Needs clarification')).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel task' }));
    expect(held.cancel).toHaveBeenCalledExactlyOnceWith();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Which location?' }), { target: { value: 'Michigan' } });
    const send = within(dialog).getByRole('button', { name: 'Send answer' });
    send.focus(); fireEvent.click(send);
    expect(held.answer).toHaveBeenCalledExactlyOnceWith('Michigan');
    fixtures.second = { ...held, state: { ...held.state, snapshot: { partialMessage: { contentItems: [] } } } };
    view.rerender(<LiveVoiceControls live={call} ready recordingAllowed={false} compact />);
    expect(screen.getByRole('button', { name: 'Activity' })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Cancel task' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(within(dialog).getByText('Activity', { exact: true })).toHaveFocus();
  } finally { rectangles.mockRestore(); }
});
