import { PairCode } from './access/PairCode';
import { ReviewActions } from './review/ReviewActions';
import { config } from '../../config/config';
import { latestCodeDraft } from './conversation/codeDraft';
import { Sessions } from './navigation/Sessions';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, expect, vi } from 'vitest';
import { CodeClient, watchLocalReview, type CodeActivity, type CodeCapabilities } from '@gaia-framework/code-preview-client';
import {
  ApprovalCard,
  GitHubReview,
  GithubRepositories,
  TaskRequests,
  ContextMeter,
  TurnActivity,
  TurnText,
} from '@gaia-framework/code-preview-client/react';
import { SessionManager } from './CodePage';
import { codeAccessMessage } from './access/codeAccessMessage';
import { PairingDialog } from './access/PairingDialog';
import { CodeHistory } from './conversation/CodeHistory';

// jsdom has no ResizeObserver. The expansion test supplies its own callback.
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const caps: CodeCapabilities = {
  enabled: true,
  version: 1,
  canCreate: true,
  canReview: true,
  targets: [{ id: 'calendar', name: 'Calendar', branch: 'develop', host: 'Local Docker' }],
};
test('manage a private Docker source without sharing a credential or requiring GitHub for removal', async () => {
  const source = { repository: 'team/plan', repositoryId: '43', branch: 'develop', private: true };
  const copy = { ...source, targetId: 'managed-1', revision: 'a'.repeat(40), updatedAt: '2026-01-02T12:00:00Z' };
  const actions: object[] = [];
  const refresh = vi.fn();
  const request = vi.fn(async (url: string, options: RequestInit) => {
    if (url === '/code/capabilities') return Response.json(caps);
    if (options.method === 'POST') {
      actions.push(JSON.parse(String(options.body)));
      return Response.json({ ok: true });
    }
    const active = actions.length === 1;
    return Response.json({
      available: active ? [] : [source], imported: active ? [copy] : [], connected: !active,
      limit: 10, hasMore: false, page: 1,
    });
  });
  const prototype = HTMLDialogElement.prototype;
  const previous = ['showModal', 'close'].map(key => Object.getOwnPropertyDescriptor(prototype, key));
  Object.defineProperties(prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const findRepositoryButton = (name: string) => screen.findByRole('button', { name });
  try {
    const { unmount } = render(<GithubRepositories api={new CodeClient({ request })} close={vi.fn()} refresh={refresh}/>);
    await findRepositoryButton('Import team/plan');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'team/pl' } });
    fireEvent.click(await findRepositoryButton('Import team/plan'));
    expect(request.mock.calls.at(-1)?.[0]).toBe('/code/github/repositories?page=1&q=team%2Fpl');
    expect(actions).toHaveLength(0);
    fireEvent.click(await findRepositoryButton('Import'));
    expect((await findRepositoryButton('Refresh team/plan')).hasAttribute('disabled')).toBe(true);
    fireEvent.click(await findRepositoryButton('Remove team/plan'));
    fireEvent.click(await findRepositoryButton('Cancel'));
    expect(actions).toEqual([{ action: 'import', repository: 'team/plan', repositoryId: '43' }]);
    fireEvent.click(await findRepositoryButton('Remove team/plan'));
    fireEvent.click(await findRepositoryButton('Remove'));
    await screen.findByText('Removed team/plan.');
    expect(actions[1]).toEqual({ action: 'remove', targetId: copy.targetId, revision: copy.revision });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    unmount();
  } finally {
    ['showModal', 'close'].forEach((key, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(prototype, key, descriptor);
      else Reflect.deleteProperty(prototype, key);
    });
  }
});

const row = {
  id: 'c',
  title: 'Timezone task',
  version: 1,
  state: 'running',
  branch: 'develop',
  repository: 'Calendar',
  host: 'Docker',
  model: 'fixture',
};

function renderPagedHistory(request: (path: string) => Promise<Response>, start = 1) {
  const api = new CodeClient({ request });
  render(
    <CodeHistory
      api={api}
      selected={{
        ...row,
        state: 'review',
        updatedAt: new Date().toISOString(),
        historyStart: start,
        historyTotal: start + 40,
        history: Array.from({ length: 40 }, (_, i) => ({ prompt: 'Review ' + (start + i + 1) })),
      }}
    />,
  );
  const view = screen.getByRole('region', { name: 'Task conversation' });
  expect(screen.queryByRole('navigation', { name: 'Conversation history' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Earlier' })).toBeNull();
  Object.defineProperties(view, {
    clientHeight: { value: 672 },
    scrollHeight: { value: 1920 },
  });
  const anchor = view.querySelector<HTMLElement>('[data-turn]')!;
  simulateRowPosition(view, anchor);
  return { view, anchor };
}

// Forty compact summaries fit close enough to the opposite edge to trigger
// prefetch when the browser restores the position after prepending a page.
function simulateRowPosition(view: HTMLElement, row: HTMLElement) {
  vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
    const index = Array.from(view.querySelectorAll('[data-turn]')).indexOf(row);
    const top = index * 24 - view.scrollTop;
    return { top, bottom: top + 24 } as DOMRect;
  });
}

test('message actions open below an older response at the top of the conversation', () => {
  render(
    <CodeHistory
      api={new CodeClient({ request: vi.fn() })}
      selected={{
        ...row,
        state: 'review',
        updatedAt: new Date().toISOString(),
        history: [{ prompt: 'Review the calendar', summary: 'No changes needed.' }],
        historyStart: 0,
        historyTotal: 1,
      }}
    />,
  );
  const view = screen.getByRole('region', { name: 'Task conversation' });
  vi.spyOn(view, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 320, 240));
  const opener = screen.getByRole('button', { name: 'Message actions' });
  fireEvent.click(opener);
  const menu = screen.getByRole('button', { name: 'Inspect run' }).parentElement;
  expect(menu).toHaveAttribute('data-side', 'below');
  fireEvent.keyDown(opener, { key: 'Escape' });
  expect(opener).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Inspect run' })).toBeNull();
});

test('restoring a compact page does not fetch in reverse until the reader scrolls down', async () => {
  const request = vi.fn(async (url: string) => {
    const query = new URL(url, 'https://example.org').searchParams;
    const start = query.has('before') ? Number(query.get('before')) - 40 : Number(query.get('start'));
    return Response.json({
      historyStart: start,
      historyTotal: 120,
      history: Array.from({ length: 40 }, (_, i) => ({ prompt: 'Review ' + (start + i + 1) })),
    });
  });
  const { view } = renderPagedHistory(request, 80);
  fireEvent.scroll(view);
  await screen.findByText('Review 41');
  simulateRowPosition(view, view.querySelector<HTMLElement>('[data-turn="40"]')!);
  view.scrollTop = 0;
  fireEvent.scroll(view);
  await screen.findByText('Review 1');
  expect(view.scrollTop).toBe(960);
  fireEvent.scroll(view);
  expect(request).toHaveBeenCalledTimes(2);
  expect(view.querySelector('[aria-current]')).toBeNull();

  // The latest page is already in the session snapshot.
  view.scrollTop += 10;
  fireEvent.scroll(view);
  expect(await screen.findByText('Review 120')).toBeVisible();
  expect(request).toHaveBeenCalledTimes(2);
});

test('keeps earlier Code turns available from the Assistant review without relabeling them as current', async () => {
  const request = vi.fn(async () =>
    Response.json({
      historyStart: 0,
      historyTotal: 41,
      history: [{ prompt: 'First instruction', summary: 'Earlier response' }],
    }),
  );
  const { view, anchor } = renderPagedHistory(request);
  fireEvent.scroll(view);
  await screen.findByText('Earlier response');
  expect(view.querySelector('[data-turn="1"]')).toBe(anchor);
  expect(view.querySelector('[data-turn="0"] .code-instruction')).toHaveTextContent('First instruction');
  expect(request.mock.calls[0]).toContain('/code/sessions/c/history?before=1');
  expect(screen.getByText('Review 41').closest('article')).toHaveAttribute('data-turn', '40');
});

test('retries a failed history page at the same edge without replacing the current turn', async () => {
  const request = vi.fn(async () =>
    Response.json({
      historyStart: 0,
      historyTotal: 41,
      history: [{ prompt: 'Original request', summary: 'Original answer' }],
    }),
  );
  request.mockResolvedValueOnce(Response.json({ error: 'Temporarily unavailable' }, { status: 503 }));
  const { view } = renderPagedHistory(request);
  const current = screen.getByText('Review 41');
  fireEvent.scroll(view);
  const retry = await screen.findByRole('button', { name: /load earlier messages/ });
  fireEvent.scroll(view);
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  await screen.findByText('Original answer');
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]).toContain('/code/sessions/c/history?before=1');
  expect(screen.getByText('Review 41')).toBe(current);
  expect(retry).not.toBeInTheDocument();
});

test('keeps an unfinished clarification through approvals and sends only the intended reply', async () => {
  const request = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({}));
  const api = new CodeClient({ request });
  const refresh = vi.fn();
  const props = {
    id: 'task',
    api,
    refresh,
    question: { id: 'question', text: 'Which region?', options: ['East', 'West'] },
  };
  const approval = {
    id: 'permission',
    summary: 'Inspect calendar',
    createdAt: '2026-01-01T00:00:00Z',
    tools: [{ name: 'code_workspace', summary: 'Read a file' }],
  };
  const { rerender } = render(<TaskRequests {...props} />);
  const reply = screen.getByRole('textbox', { name: 'Reply to GAIA' });
  fireEvent.change(reply, { target: { value: 'Central' } });
  rerender(<TaskRequests {...props} approval={approval} />);
  expect(reply).not.toBeVisible();
  const approve = screen.getByRole('button', { name: 'Approve once' });
  fireEvent.click(screen.getByRole('button', { name: 'View question' }));
  expect(reply).toHaveValue('Central');
  expect(screen.getByText('Replying won’t approve the action.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'View approval' })).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
  fireEvent.click(approve);
  fireEvent.click(screen.getByRole('button', { name: 'View approval' }));
  expect(request).not.toHaveBeenCalled();
  rerender(<TaskRequests {...props} />);
  expect(reply).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
    questionId: 'question',
    answer: 'Central',
  });
  rerender(<TaskRequests {...props} question={{ ...props.question, id: 'next' }} />);
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('groups drafts, retains local edits over speech and submits only after reviewing all items', async () => {
  const request = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({}));
  const api = new CodeClient({ request });
  const refresh = vi.fn();
  const items = ['Which time zone?', 'Which weekdays?', 'Which format?'].map((text, index) => ({
    text,
    id: String(index),
    options: index === 0 ? ['UTC', 'Local'] : [],
  }));
  const question = { id: 'group', text: 'Grouped questions', options: [], items };
  const props = { api, id: 'calendar', refresh, question };
  const button = (name: string) => screen.getByRole('button', { name });
  const { rerender, unmount } = render(<TaskRequests {...props} />);
  fireEvent.click(button('UTC'));
  fireEvent.click(button('Next'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Weekends' } });
  const voice = { ...question, items: [items[0], { ...items[1], draft: 'Friday' }, items[2]] };
  rerender(<TaskRequests {...props} question={voice} />);
  expect(screen.getByRole('textbox')).toHaveValue('Weekends');
  fireEvent.click(button('Use voice draft'));
  expect(screen.getByRole('textbox')).toHaveValue('Friday');
  fireEvent.click(button('Next'));
  fireEvent.click(button('Review'));
  expect(button('Submit all')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Go to question 3/ }));
  const reply = screen.getByRole('textbox', { name: 'Reply to question 3' });
  fireEvent.keyDown(reply, { key: 'Enter', ctrlKey: true, isComposing: true });
  expect(reply).toBeVisible();
  fireEvent.keyDown(reply, { key: 'Enter', ctrlKey: true });
  expect(button('Submit all')).toBeDisabled();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button('Edit question 3: Which format?'));
  fireEvent.click(button('Skip'));
  fireEvent.click(button('Edit question 2: Which weekdays?'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Saturday' } });
  fireEvent.click(button('Review'));
  expect(button('Edit question 2: Which weekdays?')).toHaveAccessibleDescription(
    /Saturday.*Voice draft differs/,
  );
  expect(button('Edit question 3: Which format?')).toHaveAccessibleDescription('Skipped');
  expect(button('Submit all')).toBeEnabled();
  unmount();
  const { rerender: replace } = render(<TaskRequests {...props} question={voice} />);
  expect(screen.getByText('Saturday')).toBeVisible();
  expect(screen.getByText('Skipped')).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button('Submit all'));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledOnce();
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
    questionId: 'group',
    answers: [
      { id: '0', answer: 'UTC' },
      { id: '1', answer: 'Saturday' },
      { id: '2', skip: true },
    ],
  });
  replace(<TaskRequests {...props} question={{ ...question, id: 'next' }} />);
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('follows a voice draft, keeps the focused editor and retains replies after a failed submission', async () => {
  const request = vi.fn(async () => Response.json({ error: 'Try again' }, { status: 409 }));
  const api = new CodeClient({ request });
  const refresh = vi.fn();
  const props = { api, id: 'voice-flow', refresh, callMount: vi.fn() };
  const items = ['Which time zone?', 'Which format?'].map((text, index) => ({
    id: String(index),
    text,
    options: [],
  }));
  const question = { id: 'voice-group', text: 'Questions', options: [], items };
  const { rerender } = render(<TaskRequests {...props} question={question} />);
  const first = { ...items[0], draft: 'UTC' };
  rerender(<TaskRequests {...props} question={{ ...question, items: [first, items[1]] }} />);
  expect(screen.getByText('2 of 2')).toHaveTextContent('Question 2 of 2');
  const editor = screen.getByRole('textbox');
  editor.focus();
  const second = { ...items[1], draft: 'Brief' };
  rerender(<TaskRequests {...props} question={{ ...question, items: [first, second] }} />);
  expect(editor).toHaveFocus();
  fireEvent.change(editor, { target: { value: 'Detailed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(screen.getByText(/include your typed edits/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Submit all' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm');
  expect(request).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.getByText('Detailed')).toBeVisible();
  expect(screen.getByText('UTC')).toBeVisible();
});

test('offers the full question only when needed and retains the reply across expansion', () => {
  let resize = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const text = 'Which calendar should determine the date?\n' + 'timezone_'.repeat(90);
  const request = vi.fn();
  // jsdom has no native modal top layer. Chrome exercises the actual focus trap.
  const prototype = HTMLDialogElement.prototype;
  const previous = Object.getOwnPropertyDescriptor(prototype, 'showModal');
  const showModal = vi.fn();
  Object.defineProperty(prototype, 'showModal', { configurable: true, value: showModal });
  try {
    const { container, unmount } = render(
      <TaskRequests
        id="task"
        api={new CodeClient({ request })}
        refresh={vi.fn()}
        question={{ id: 'long', text, options: ['Local time', 'UTC'] }}
      />,
    );
    const expand = () => screen.queryByRole('button', { name: 'Expand full question' });
    const reply = () => screen.getByRole('textbox', { name: 'Reply to GAIA' });
    expect(expand()).toBeNull();
    fireEvent.change(reply(), { target: { value: 'Follow the organizer' } });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(450);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(140);
    act(() => resize());
    fireEvent.click(expand()!);
    expect(showModal).toHaveBeenCalledOnce();
    const sheet = container.querySelector('dialog')!;
    expect(sheet.querySelector('.question-text')?.textContent).toBe(text);
    expect(sheet.querySelector('input')).toHaveValue('Follow the organizer');
    fireEvent(sheet, new Event('close'));
    expect(expand()).toHaveFocus();
    expect(reply()).toHaveValue('Follow the organizer');
    expect(request).not.toHaveBeenCalled();
    unmount();
    expect(disconnect).toHaveBeenCalled();
  } finally {
    if (previous) Object.defineProperty(prototype, 'showModal', previous);
    else Reflect.deleteProperty(prototype, 'showModal');
    vi.restoreAllMocks();
  }
});

test('reviews the whole proposal and never replays an uncertain decision', async () => {
  const request = vi.fn(async () => Response.json({}, { status: 409 }));
  const api = new CodeClient({ request });
  const refresh = vi.fn();
  const approval = {
    id: 'pending',
    summary: 'Review the task',
    createdAt: '2026-01-01T00:00:00Z',
    tools: [
      { name: 'code_workspace', summary: 'Read', detail: 'path: "hello.js"' },
      { name: 'workspace_debug_start', summary: 'Start the debugger' },
    ],
  };
  render(<ApprovalCard api={api} id="session" approval={approval} refresh={refresh} />);
  expect(screen.getByText('path: "hello.js"')).toBeDefined();
  expect(screen.getByText('Start the debugger')).toBeDefined();
  const approve = screen.getByRole('button', { name: 'Approve once (2 actions)' });
  fireEvent.click(approve);
  fireEvent.click(approve);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    '/code/sessions/session/approval',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ approvalId: 'pending', decision: 'approve' }),
    }),
    undefined,
  );
  expect(screen.getByText(/request changed/)).toBeDefined();
});

test('offers only model-specific efforts and clears unsupported levels when changing models', async () => {
  const options = {
    ...caps,
    model: 'fixture/fast',
    models: ['fixture/fast', 'fixture/full', 'fixture/other'],
    reasoningEfforts: { 'fixture/fast': ['low', 'high'], 'fixture/full': ['high', 'xhigh'] },
  };
  const create = vi.fn().mockResolvedValue(row);
  const api = new CodeClient({ request: async () => Response.json({ sessions: [] }) });
  api.create = create;
  render(<SessionManager api={api} caps={options} />);
  const model = (name: string) => fireEvent.click(screen.getByText(name));
  const current = (name: string) => screen.getByText(name, { selector: 'button[aria-pressed="true"]' });
  await screen.findByRole('button', { name: /Model and reasoning/ });
  expect(current('Auto')).toBeDefined();
  expect(screen.queryByText('Extra high')).toBeNull();
  const search = screen.getByLabelText('Search models or providers');
  fireEvent.change(search, { target: { value: 'FULL fixture' } });
  expect(screen.queryByText('other')).toBeNull();
  expect(screen.queryByLabelText('Reasoning effort')).toBeNull();
  fireEvent.change(search, { target: { value: 'no_such_model' } });
  expect(screen.getByText('No matching models')).toBeDefined();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: '' } });
  model('full');
  fireEvent.click(screen.getByText('Extra high', { selector: 'button' }));
  model('fast');
  expect(current('Auto')).toBeDefined();
  model('other');
  expect(screen.queryByLabelText('Reasoning effort')).toBeNull();
  model('full');
  expect(current('Extra high')).toBeDefined();
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Use the selected level' } });
  fireEvent.click(screen.getByText('Start task'));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'fixture/full', reasoningEffort: 'xhigh' }),
    ),
  );
  localStorage.removeItem('gaia.code.reasoning:fixture/full');
});

test('separates a measured context budget from estimates and hides unavailable counts', () => {
  const usage = {
    windowTokens: 120,
    reservedOutputTokens: 20,
    usableTokens: 100,
    inputTokens: 27,
    accuracy: 'measured' as const,
    at: '2026-01-01T00:00:00Z',
  };
  const { rerender } = render(<ContextMeter usage={usage} />);
  const meter = screen.getByRole('button', { name: /27% used · 27 \/ 100 input tokens/ });
  expect(meter.textContent).toBe('');
  expect(meter.title).toBe('Context window');
  expect(meter.querySelector('svg')).toBeTruthy();
  const details = document.getElementById(meter.getAttribute('popovertarget')!);
  expect(details?.textContent).toContain('27% used');
  expect(details?.textContent).toContain('27 / 100 input tokens');
  rerender(<ContextMeter usage={{ ...usage, accuracy: 'estimated' }} />);
  expect(screen.getByRole('button', { name: /About 27%/ })).toBeDefined();
  expect(meter.textContent).toBe('');
  expect(details?.textContent).toContain('About 27% used');
  rerender(<ContextMeter usage={{ ...usage, at: 'invalid' }} />);
  expect(screen.queryByRole('button', { name: /Context window/ })).toBeNull();
  rerender(<ContextMeter usage={{ ...usage, inputTokens: 999, usableTokens: 1000, windowTokens: 1020 }} />);
  expect(screen.getByRole('button', { name: />99% used/ })).toBeDefined();
  rerender(<ContextMeter usage={{ ...usage, usableTokens: 120 }} />);
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<ContextMeter />);
  expect(screen.queryByRole('button')).toBeNull();
});

test('keeps replies between actions inside the run when a live turn finishes', () => {
  const at = '2026-01-01T00:00:02Z';
  const activity: CodeActivity = {
    id: 'calendar',
    startedAt: '2026-01-01T00:00:00Z',
    status: 'running',
    entries: [
      { kind: 'progress', at, text: 'Reading calendar' },
      { kind: 'clarification', id: 'clarification:0', at, text: 'Question answered' },
      { kind: 'clarification', id: 'clarification:1', at, text: 'Question skipped' },
    ],
  };
  const replies = [{ question: 'Use local time?', answer: 'Yes, keep local time' }, { question: 'Use local time?' }];
  const view = (run: CodeActivity) => <TurnActivity model="fixture" activity={run} clarifications={replies} />;
  const { rerender } = render(view(activity));
  fireEvent.click(screen.getByRole('button', { name: /Working for/ }));
  expect(screen.getAllByText('Use local time?')).toHaveLength(2);
  const completed: CodeActivity = {
    ...activity,
    status: 'completed',
    finishedAt: at,
    entries: [...activity.entries, { kind: 'progress', at, text: 'Editing calendar' }],
  };
  rerender(view(completed));
  const rows = screen.getAllByRole('time');
  expect(rows).toHaveLength(4);
  expect(rows[1]).toHaveAttribute('datetime', at);
  expect(rows[0].parentElement).toHaveTextContent('Reading calendar');
  expect(rows[1].parentElement).toHaveTextContent('Yes, keep local time');
  expect(rows[2].parentElement).toHaveTextContent('Skipped');
  expect(rows[3].parentElement).toHaveTextContent('Editing calendar');
  fireEvent.click(screen.getByRole('button', { name: /Worked for/ }));
  expect(screen.queryByText('Yes, keep local time')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Worked for/ }));
  expect(screen.getByText('Yes, keep local time')).toBeVisible();
});

test('retains answers when the activity limit drops a marker and ignores repeated markers', () => {
  const at = '2026-01-01T00:00:02Z';
  const marker = { kind: 'clarification', id: 'clarification:1', text: 'Question answered', at } as const;
  const replies = [{ question: 'Which day?', answer: 'Friday' }, { question: 'Which month?', answer: 'May' }];
  render(
    <TurnActivity
      model="fixture"
      clarifications={replies}
      activity={{
        id: 'bounded',
        startedAt: at,
        status: 'completed',
        finishedAt: at,
        omitted: 3,
        entries: [marker, marker, { ...marker, id: 'clarification:98' }],
      }}
    />,
  );
  expect(screen.queryByText('May')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Worked for/ }));
  expect(screen.getAllByLabelText('Clarification').map((el) => el.textContent)).toEqual([
    'Which day?Friday',
    'Which month?May',
  ]);
  expect(screen.getAllByRole('time')).toHaveLength(1);
  expect(screen.queryByText('Question answered')).toBeNull();
});

test('expands only the requested edit and cancels its read on collapse', async () => {
  const at = '2026-01-01T00:00:00Z';
  const detail = vi
    .fn()
    .mockResolvedValue({ patch: '--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+fresh\n', truncated: false });
  const api = { activityDetail: detail } as unknown as CodeClient;
  const open = vi.fn();
  render(
    <TurnActivity
      model="fixture"
      api={api}
      sessionId="s"
      openFile={open}
      activity={{
        id: 'run',
        startedAt: at,
        finishedAt: at,
        status: 'completed',
        entries: [
          {
            id: 'first',
            kind: 'tool',
            state: 'completed',
            operation: 'edit',
            path: 'a.js',
            additions: 1,
            deletions: 1,
            at,
            text: 'Editing',
            hasDetail: true,
          },
          {
            id: 'second',
            kind: 'tool',
            state: 'failed',
            operation: 'check',
            command: 'node test',
            at,
            text: 'Running',
            hasDetail: true,
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /1 edit · 1 command · 1 failed/ }));
  expect(detail).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: /Edited a.js/ });
  fireEvent.click(button);
  expect(await screen.findByText('fresh')).toBeDefined();
  expect(detail).toHaveBeenCalledTimes(1);
  expect(detail).toHaveBeenCalledWith('s', 'first', expect.any(AbortSignal));
  fireEvent.click(button);
  expect(detail.mock.calls[0][2].aborted).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Open current file a.js' }));
  expect(open).toHaveBeenCalledWith('a.js');
});

test('discloses the saved timeline and provider summaries separately', async () => {
  const at = '2026-01-01T00:00:00Z';
  const { rerender } = render(
    <TurnActivity
      model="fixture"
      summary="Done"
      activity={{
        id: 'first',
        startedAt: at,
        finishedAt: '2026-01-01T00:03:08Z',
        status: 'completed',
        entries: [
          { kind: 'progress', at, text: 'Checking mobile layout' },
          { kind: 'reasoning', at, text: '  ' },
          { kind: 'reasoning', at, text: 'Mobile summary' },
          { kind: 'progress', at, text: 'Switching viewport' },
          { kind: 'reasoning', at, text: 'Desktop summary' },
          { kind: 'compaction', at, text: 'Context automatically compacted' },
        ],
      }}
    />,
  );
  expect(screen.getByText('Context automatically compacted')).toBeVisible();
  expect(screen.queryByText('Checking mobile layout')).toBeNull();
  expect(screen.queryByText('Mobile summary')).toBeNull();
  const toggle = screen.getByRole('button', { name: 'Show reasoning (2)' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(toggle).toHaveTextContent('Reasoning (2)');
  const arrow = toggle.querySelector('.run-chevron path');
  expect(arrow).not.toBeNull();
  const collapsed = arrow?.getAttribute('d');
  fireEvent.click(toggle);
  expect(toggle).toHaveAccessibleName('Hide reasoning (2)');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(arrow?.getAttribute('d')).not.toEqual(collapsed);
  expect(screen.getByText('Reasoning summary 2 of 2')).toBeVisible();
  const firstSummary = screen.getByRole('button', { name: 'Reasoning summary 1 of 2' });
  fireEvent.click(firstSummary);
  expect(firstSummary).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('Mobile summary')).toBeNull();
  expect(screen.getByText('Desktop summary')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Worked for 3m 8s/ }));
  expect(screen.getByText('Switching viewport')).toBeVisible();
  expect(screen.queryByText('Mobile summary')).toBeNull();
  expect(screen.getByText('Desktop summary')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Worked for 3m 8s/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Reasoning summary 1 of 2' }));
  expect(screen.queryByText('Switching viewport')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hide reasoning (2)' }));
  expect(screen.queryByText('Mobile summary')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Worked for 3m 8s/ }));
  expect(screen.getByText('Checking mobile layout')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Show reasoning (2)' }));
  expect(await screen.findByText('Mobile summary')).toBeVisible();
  expect(screen.getByText('Desktop summary')).toBeVisible();
  const first = screen.getByText('Mobile summary');
  const middle = screen.getByText('Switching viewport');
  expect(screen.getByRole('group', { name: 'Reasoning summary 1 of 2' })).toContainElement(first);
  expect(middle.closest('.run-reasoning')).toBeNull();
  const last = screen.getByText('Desktop summary');
  expect(first.compareDocumentPosition(middle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(middle.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Message actions' }));
  expect(screen.getByRole('button', { name: 'Inspect run' })).toBeVisible();
  rerender(<TurnActivity model="fixture" />);
  expect(screen.queryByText(/Worked for/)).toBeNull();
  expect(screen.queryByText(/Show reasoning/)).toBeNull();
});

test('keeps the disclosure state scoped to one run, including single summaries', () => {
  const at = '2026-01-01T00:00:00Z';
  const run = (id: string) => (
    <TurnActivity
      model="fixture"
      activity={{
        id,
        startedAt: at,
        finishedAt: at,
        status: 'completed',
        entries: [{ kind: 'reasoning', at, text: 'Summary of ' + id }],
      }}
    />
  );
  const { rerender } = render(run('first'));
  fireEvent.click(screen.getByRole('button', { name: 'Show reasoning' }));
  rerender(run('first'));
  expect(screen.getByText('Summary of first')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Worked for/ }));
  expect(screen.getByRole('button', { name: 'Hide reasoning' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Summary of first')).toBeVisible();
  rerender(run('next'));
  expect(screen.queryByText('Summary of next')).toBeNull();
  expect(screen.getByRole('button', { name: 'Show reasoning' })).toHaveAttribute('aria-expanded', 'false');
});

test('only ticks the elapsed time while a live run is visible', () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    const at = new Date().toISOString();
    const run = (status: 'running' | 'completed') => (
      <TurnActivity model="fixture" activity={{ id: 'timed', startedAt: at, status, entries: [] }} />
    );
    const baseline = vi.getTimerCount();
    const { rerender, unmount } = render(run('running'));
    expect(vi.getTimerCount()).toBe(baseline + 1);
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(baseline);
    act(() => vi.advanceTimersByTime(60000));
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.getByRole('button', { name: 'Working for 1m 0s' })).toBeVisible();
    rerender(run('completed'));
    expect(vi.getTimerCount()).toBe(baseline);
    unmount();
    fireEvent(document, new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(baseline);
  } finally {
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

test('keeps paragraph spacing separate from literal code, line breaks and authorized pull links', () => {
  const url = 'https://github.com/example/calendar/pull/7';
  const text = [
    'First sentence. Same paragraph.',
    'Second line.',
    '', '  ', '',
    '**Draft opened.**',
    '',
    '- [example/calendar #7](' + url + ')',
    '',
    '~~~ts', 'a', '', '  b', '~~~',
  ].join('\r\n');
  const { container, rerender } = render(<TurnText paragraphs pulls={[url]} text={text} />);
  const parts = container.querySelectorAll('.turn-paragraph');
  expect(parts).toHaveLength(3);
  expect(parts[0].textContent).toBe('First sentence. Same paragraph.\r\nSecond line.');
  expect(parts[1].querySelector('strong')?.textContent).toBe('Draft opened.');
  expect(screen.getByRole('link', { name: /example\/calendar #7/ })).toHaveAttribute('href', url);
  expect(container.querySelector('.turn-code-block')?.textContent).toBe('a\r\n\r\n  b');
  rerender(<TurnText paragraphs text={text} />);
  expect(screen.queryByRole('link')).toBeNull();
});

test('retries a stalled checkout comparison and ignores stale session versions', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const stalled = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(stalled.signal);
  const api = new CodeClient({ request: vi.fn() });
  const read = vi.spyOn(api, 'freshness')
    .mockImplementationOnce((_id, signal) => new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    }))
    .mockResolvedValueOnce({ version: 4, current: true })
    .mockResolvedValueOnce({ version: 5, current: false })
    .mockResolvedValue({ version: 5, current: true });
  const update = vi.fn();
  const stop = watchLocalReview(api, 'task', 'revision', 5, true, update);
  try {
    expect(timeout).toHaveBeenCalledWith(15000);
    stalled.abort();
    await vi.advanceTimersByTimeAsync(2000);
    expect(update.mock.calls).toEqual([['retry'], ['retry']]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(update).toHaveBeenLastCalledWith('changed');
    fireEvent(window, new Event('focus'));
    await vi.advanceTimersByTimeAsync(200);
    expect(update).toHaveBeenLastCalledWith('current');
    stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    stop();
    timeout.mockRestore();
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

test('displays code fences literally without creating active HTML or formatting inside code', () => {
  const snippet = '<img src="example"> **literal**';
  const { container } = render(
    <p>
      <TurnText text={['**Example**', '```html', snippet, '```'].join('\n')} />
    </p>,
  );
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('code')?.textContent).toEqual(snippet);
  expect(container.querySelector('strong')?.textContent).toBe('Example');
});

test('shows a stopped subsecond run without rounding it down to zero', () => {
  render(
    <TurnActivity
      model="fixture"
      activity={{
        id: 'stopped',
        startedAt: '2026-01-01T00:00:00Z',
        finishedAt: '2026-01-01T00:00:00.200Z',
        status: 'stopped',
        entries: [],
      }}
    />,
  );
  expect(screen.getByRole('button', { name: 'Worked for <1s' })).toBeVisible();
});

test('shows a pending Code question and refreshes a compacted session after replying', async () => {
  const requests: unknown[] = [];
  const api = new CodeClient({
    request: async (path, init) => {
      if (init.method === 'POST') {
        requests.push([path, JSON.parse(String(init.body))]);
      }
      const session = {
        ...row,
        version: requests.length + 1,
        question: requests.length ? undefined : { id: 'q1', text: 'Which zone?', options: ['UTC'] },
        compaction: { state: requests.length ? 'compacted' : 'compacting', at: '2026-01-01T00:00:00Z' },
      };
      return Response.json(path.endsWith('/sessions') ? { sessions: [session] } : session);
    },
  });
  render(<SessionManager api={api} caps={{ ...caps, questions: true }} initial="c" />);
  await screen.findByText('Compacting context…');
  fireEvent.click(screen.getByText('UTC'));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Context automatically compacted');
  expect(requests).toEqual([['/code/sessions/c/answer', { questionId: 'q1', answer: 'UTC' }]]);
  expect(screen.queryByLabelText('Reply to GAIA')).toBeNull();
});

test('starts a task, recovers the returned session and stops by version', async () => {
  const calls: string[] = [];
  let state = 'running';
  const api = new CodeClient({
    request: async (path, init) => {
      if (init.method === 'POST') {
        calls.push(path);
        const body = JSON.parse(String(init.body));
        expect(body.requestId).toBeTruthy();
        if (path.endsWith('/stop')) {
          expect(body.version).toBe(1);
          state = 'stopped';
        } else {
          expect(body.targetId).toBe('calendar');
          expect(body.prompt).toBe('Fix zone');
        }
      }
      return Response.json(
        init.method === 'GET' && path.endsWith('/sessions') ? { sessions: [] } : { ...row, state },
      );
    },
  });
  render(<SessionManager api={api} caps={caps} />);
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Fix zone' } });
  fireEvent.click(screen.getByText('Start task'));
  fireEvent.click(await screen.findByText('Stop task'));
  await screen.findByText(/Stopped ·/);
  expect(calls).toEqual(['/code/sessions', '/code/sessions/c/stop']);
});

test('starts a text-only chat and attaches the suggested repository to the same session', async () => {
  const chat = { ...row, state: 'review', targetId: '@chat', repository: 'Chat', host: 'GAIA', branch: '',
    history: [{ prompt: 'Plan', summary: 'Choose Calendar' }], chatOnly: true, suggestedTargetId: 'calendar' };
  const bodies: Record<string, unknown>[] = [];
  const api = new CodeClient({ request: async (path, init) => {
    if (init.method === 'POST') bodies.push(JSON.parse(String(init.body)));
    else if (path.endsWith('/sessions')) return Response.json({ sessions: bodies.length ? [chat] : [] });
    return Response.json(chat);
  } });
  render(<SessionManager api={api} caps={{ ...caps, repositoryOptional: true, webOrigin: 'https://code.example' }} />);
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: '@chat' } });
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Plan' } });
  fireEvent.click(screen.getByText('Start task'));
  const suggest = await screen.findByRole('button', { name: /Choose Calendar · Local Docker/ });
  expect(bodies[0]).toMatchObject({ chatOnly: true, prompt: 'Plan' });
  expect(bodies[0]).not.toHaveProperty('targetId');
  expect(screen.getByRole('link', { name: 'Open in app' })).toHaveAttribute('href', 'gaia-code://session/c');
  expect(screen.getByRole('link', { name: /Open in GAIA Code/ })).toHaveAttribute('href', 'https://code.example/?session=c');
  fireEvent.click(suggest);
  fireEvent.change(screen.getByLabelText('Follow-up'), { target: { value: 'Apply the plan' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
  await waitFor(() => expect(bodies[1]).toMatchObject({ targetId: 'calendar', version: 1, prompt: 'Apply the plan' }));
});

test('keeps new instructions and follow-ups separate when switching tasks', async () => {
  const task = { ...row, state: 'review', historyStart: 0, historyTotal: 1, history: [{ prompt: 'Previous request' }] };
  const api = new CodeClient({
    request: async (path) => Response.json(
      path.endsWith('/sessions') ? { sessions: [row] } : task,
    ),
  });
  render(<SessionManager api={api} caps={caps} />);
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'New instructions' } });
  fireEvent.click(await screen.findByText(row.title));
  fireEvent.change(await screen.findByLabelText('Follow-up'), { target: { value: 'Another check' } });
  fireEvent.click(screen.getByRole('button', { name: 'New task' }));
  expect(screen.queryByRole('region', { name: 'Task conversation' })).toBeNull();
  expect(screen.getByLabelText('Task')).toHaveValue('New instructions');
  fireEvent.click(screen.getByRole('button', { name: /Timezone task/ }));
  expect(await screen.findByLabelText('Follow-up')).toHaveValue('Another check');
  expect(screen.getAllByRole('region', { name: 'Task conversation' })).toHaveLength(1);
  expect(screen.getAllByText('Previous request')).toHaveLength(1);
  expect(screen.getByText('Previous request').closest('article')).toHaveAttribute('aria-current', 'true');
});

test('shows each review note once with its line and revision, even for identical text', async () => {
  const note = { path: 'Calendar.swift', line: 8, revision: 'latest', body: 'Check time zone' };
  const inspection = {
    ...row,
    state: 'review',
    review: { revision: 'latest', diff: '+ calendar', truncated: false, checks: [] },
    comments: [note, { ...note, revision: 'earlier', line: 6 }],
  };
  const api = new CodeClient({
    request: async (path) => Response.json(path.endsWith('/sessions') ? { sessions: [row] } : inspection),
  });
  render(<SessionManager api={api} caps={caps} initial={row.id} />);
  const notes = await screen.findAllByText(note.body);
  expect(notes).toHaveLength(2);
  expect(notes[0].closest('blockquote')).toHaveTextContent('Calendar.swift · Line 8');
  expect(notes[0].closest('blockquote')).toHaveTextContent('Current revision');
  expect(notes[1].closest('blockquote')).toHaveTextContent('Calendar.swift · Line 6');
  expect(notes[1].closest('blockquote')).toHaveTextContent('Earlier revision');
});

test('only reviewable sessions offer follow-up and uncertain requests retain their retry ID', async () => {
  const turn = vi.fn().mockResolvedValue({ ...row, version: 3 });
  turn.mockRejectedValueOnce(new Error('offline'));
  const inspection = {
    ...row,
    state: 'review',
    version: 2,
    review: { diff: '+ calendar', checks: [{ name: 'DST', status: 'passed', output: 'OK' }] },
  };
  const api = new CodeClient({
    request: async (path) =>
      Response.json(path.endsWith('/sessions') ? { sessions: [inspection] } : inspection),
  });
  api.turn = turn;
  render(<SessionManager api={api} caps={{ ...caps, canCreate: false }} />);
  fireEvent.click(await screen.findByText('Timezone task'));
  await screen.findByText('+ calendar');
  fireEvent.change(screen.getByLabelText('Follow-up'), { target: { value: 'Check' } });
  fireEvent.click(screen.getByRole('button', { name: /Timezone task/ }));
  expect(screen.getByLabelText('Follow-up')).toHaveValue('Check');
  fireEvent.click(screen.getByText('Send follow-up'));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Send follow-up'));
  await waitFor(() => expect(turn).toHaveBeenCalledTimes(2));
  expect(turn.mock.calls[0]).toEqual(turn.mock.calls[1]);
});
test('follows escaped opaque cursors and keeps only the latest task', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sessions: [row], next: '2026-12-23T00:00:00.000Z|one' }))
    .mockResolvedValueOnce(
      Response.json({
        sessions: [
          { ...row, version: 3 },
          { ...row, id: 'd' },
        ],
      }),
    );
  const api = new CodeClient({ request });
  expect((await api.list()).map((s) => s.version)).toEqual([3, 1]);
  expect(request.mock.calls[1][0]).toBe('/code/sessions?cursor=2026-12-23T00%3A00%3A00.000Z%7Cone');
  const cycle = new CodeClient({ request: async () => Response.json({ sessions: [row], next: 'same' }) });
  await expect(cycle.list()).rejects.toThrow('cursor');
});
test('keeps the Assistant conversation filter across all Code pages', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sessions: [], next: '2000|one' }))
    .mockResolvedValueOnce(Response.json({ sessions: [row] }));
  const api = new CodeClient({ request });
  expect(await api.list(undefined, 'a&b')).toEqual([row]);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/code/sessions?origin=a%26b',
    '/code/sessions?origin=a%26b&cursor=2000%7Cone',
  ]);
});
test('finds archived work by Code project and returns updated tasks to active groups', () => {
  const org = {
    version: 1,
    projects: [{ id: 'p', name: 'Dates', pinned: false }],
    items: [{ sessionId: 'c', projectId: 'p', pinned: false, archivedVersion: 1 }],
  };
  const record = { ...row, state: 'review' as const, updatedAt: '2026-12-23T00:00:00Z' };
  const page = (version: number) => (
    <Sessions org={org} list={[{ ...record, version }]} select={() => {}} busy={false} />
  );
  const ui = render(page(1));
  expect(screen.getByText('Archived · 1').closest('details')).not.toHaveAttribute('open');
  fireEvent.change(screen.getByLabelText('Search Code tasks'), { target: { value: 'dates' } });
  expect(screen.getByText('Timezone task')).toBeVisible();
  ui.rerender(page(2));
  expect(screen.getByText('Recent · 1')).toBeVisible();
  expect(screen.queryByText('Archived · 1')).toBeNull();
});
test('reconnect restores an authorized task using reads only', async () => {
  let offline = true;
  const api = new CodeClient({
    request: async (path, init) => {
      expect(init.method).toBe('GET');
      if (offline) return Response.json({}, { status: 503 });
      return Response.json(path.endsWith('/sessions') ? { sessions: [row] } : { ...row, state: 'stopped' });
    },
  });
  const mounted = render(<SessionManager api={api} caps={caps} initial="c" />);
  await screen.findByText(/Retrying automatically/);
  offline = false;
  fireEvent(window, new Event('online'));
  await screen.findByText(/Stopped ·/);
  expect(screen.queryByText(/Retrying automatically/)).toBeNull();
  mounted.unmount();
});

test('offers an editable draft only from completed Code tools on the most recent turn', () => {
  const id = 'a'.repeat(64);
  const task = 'Fix tests';
  const tool = {
    type: 'tool_invocation',
    toolInvocationId: 'call',
    toolId: 'gaiaCodeDelegation',
    functionName: 'prepare_code_task',
    status: 'completed',
    displayResult: { value: { id, status: 'draft', task } },
  } as const;
  const turn = { role: 'assistant', content: [tool] } as Parameters<typeof latestCodeDraft>[0][number];
  expect(latestCodeDraft([turn])).toEqual({ id, task });
  expect(latestCodeDraft([turn, { role: 'user', content: [] }])).toBeUndefined();
  expect(latestCodeDraft([{ ...turn, role: 'user' }])).toBeUndefined();
  expect(
    latestCodeDraft([{ ...turn, content: [{ ...tool, toolId: 'other' }] }] as (typeof turn)[]),
  ).toBeUndefined();
});
test('requires a target and reuses the original chat draft identity after a transport failure', async () => {
  const draft = { id: 'b'.repeat(64), task: 'Fix tests' };
  const create = vi.fn().mockRejectedValue(new Error('offline'));
  const api = { list: async () => [], create } as unknown as CodeClient;
  render(<SessionManager api={api} caps={caps} origin="chat" draft={draft} />);
  const start = screen.getByText('Start task');
  expect(start).toBeDisabled();
  expect(screen.getByLabelText('Task')).toHaveValue(draft.task);
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'calendar' } });
  fireEvent.click(start);
  await screen.findByRole('alert');
  fireEvent.click(start);
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[0][0]).toMatchObject({
    requestId: 'draft-' + draft.id,
    origin: 'chat',
    targetId: 'calendar',
    prompt: draft.task,
  });
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
});

test('keeps the task list without offering a second new task action in the chat composer', async () => {
  const api = { list: async () => [{ ...row, origin: 'chat' }] } as unknown as CodeClient;
  render(<SessionManager api={api} caps={caps} origin="chat" />);
  expect(await screen.findByText(row.title)).toBeInTheDocument();
  expect(screen.getByLabelText('Task')).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
});

test('keeps a manual request identity after closing the chat panel during an uncertain launch', async () => {
  const input = { task: 'Inspect tests', targetId: 'calendar', model: 'fixture' };
  const create = vi.fn().mockRejectedValue(new Error('network lost'));
  const api = { list: async () => [], create } as unknown as CodeClient;
  const request = { current: null };
  const client = { ...caps, model: 'fixture', models: ['fixture', 'alternate'] };
  const open = () =>
    render(<SessionManager api={api} caps={client} manual={input} origin="chat" request={request} />);
  const mounted = open();
  fireEvent.click(screen.getByText('Start task'));
  await screen.findByRole('alert');
  mounted.unmount();
  const again = open();
  expect(screen.getByLabelText('Task')).toHaveValue(input.task);
  expect(screen.getByLabelText('Repository')).toHaveValue(input.targetId);
  fireEvent.click(screen.getByText('Start task'));
  await screen.findByRole('alert');
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  again.unmount();
  render(
    <SessionManager
      api={api}
      caps={{ ...client, targets: [] }}
      manual={input}
      origin="chat"
      request={request}
    />,
  );
  expect(screen.getByText('Start task')).toBeDisabled();
});

test('opening the device list clears any unissued desktop grant', async () => {
  const request = vi.fn(async () => Response.json({ devices: [] }));
  render(<PairCode api={new CodeClient({ request })} computers={['QA Desktop']} />);
  fireEvent.click(screen.getByRole('button', { name: 'Devices' }));
  const label = 'Desktop access for this pairing';
  fireEvent.change(screen.getByLabelText(label), { target: { value: 'QA Desktop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Paired devices' }));
  await screen.findByText('No active pairings.');
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.getByLabelText(label)).toHaveValue(''));
  expect(request).toHaveBeenCalledTimes(1);
});

test('explicitly approves a matching device, verifies it again and disconnects just that device', async () => {
  const info = { id: '1'.repeat(64), platform: 'macos', label: 'Studio Mac', expiresAt: '2030-01-01T00:00:00Z' };
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/approve')) return Response.json({ devices: [{ ...info, state: 'trusted', untilRemoved: true }] });
    if (init?.method === 'POST') return Response.json({ devices: [] });
    return Response.json({ devices: [{ ...info, state: 'pending', verificationCode: '009187', canStayUntilRemoved: true }] });
  });
  render(<PairCode api={new CodeClient({ request })} />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('Devices');
  click('Paired devices');
  await screen.findByText('009187');
  const duration = screen.getByLabelText('Stay signed in until removed');
  expect(duration).not.toBeChecked();
  fireEvent.click(duration);
  click('Approve device');
  await screen.findByText('Until removed');
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
    id: info.id, verificationCode: '009187', untilRemoved: true,
  });
  click('Verify again');
  await screen.findByText(/Access verified/);
  expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toEqual({ id: info.id });
  click('Disconnect Studio Mac');
  click('Confirm disconnect');
  await screen.findByText('No active pairings.');
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({ id: info.id });
});

test('only extends one manual pairing to a Computer after explicit selection', async () => {
  const request = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ code: 'fixture', expiresAt: new Date(Date.now() + 60000).toISOString() }),
  );
  render(<PairCode api={new CodeClient({ request })} computers={['QA Desktop']} />);
  fireEvent.click(screen.getByRole('button', { name: 'Devices' }));
  const selector = screen.getByLabelText('Desktop access for this pairing') as HTMLSelectElement;
  expect(selector.value).toBe('');
  fireEvent.change(selector, { target: { value: 'QA Desktop' } });
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Pair with desktop access' }));
  await screen.findByLabelText('Pairing code');
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ computerId: 'QA Desktop' });
  fireEvent.click(screen.getByText('Done'));
  await waitFor(() => expect(screen.getByLabelText('Desktop access for this pairing')).toHaveValue(''));
  expect(screen.getByRole('button', { name: 'Pair GAIA Code' })).toBeTruthy();
});

test('pairing shows the configured API address and an unshared one-time code only on request', async () => {
  const request = vi.fn(async () =>
    Response.json({
      code: 'one-time-fixture',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  render(<PairCode api={new CodeClient({ request })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Devices' }));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Pair GAIA Code' }));
  expect(((await screen.findByLabelText('Server address')) as HTMLTextAreaElement).value).toBe(
    new URL(config.apiBaseUrl + config.apiBasePath, location.origin).href,
  );
  const field = screen.getByLabelText('Pairing code') as HTMLInputElement;
  expect(field.value).toBe('one-time-fixture');
  expect(field.type).toBe('password');
  fireEvent.click(screen.getByRole('button', { name: 'Show pairing code' }));
  expect((screen.getByLabelText('Pairing code') as HTMLTextAreaElement).value).toBe('one-time-fixture');
  expect(screen.getByLabelText('Pairing code').tagName).toBe('TEXTAREA');
  fireEvent.click(screen.getByRole('button', { name: 'Hide pairing code' }));
  expect((screen.getByLabelText('Pairing code') as HTMLInputElement).type).toBe('password');
  expect(screen.getByRole('timer').textContent).toContain('Expires in');
  fireEvent.click(screen.getByText('Done'));
  await waitFor(() => expect(screen.queryByLabelText('Pairing code')).toBeNull());
  expect(request).toHaveBeenCalledTimes(1);
});

test('an expired pairing hides the code and both copy buttons, even when revealed', () => {
  vi.useFakeTimers();
  try {
    const expiresAt = new Date(Date.now() + 1250).toISOString();
    const dialog = render(
      <PairingDialog pair={{ code: 'short-lived-fixture', expiresAt }} close={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show pairing code' }));
    act(() => vi.advanceTimersByTime(1250));
    expect(screen.getByText(/This code has expired/)).toBeTruthy();
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^Copy/ })).toHaveLength(0);
    dialog.unmount();
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  [403, 'stronger_authentication', 'second factor'],
  [403, 'phishing_resistant', 'approved passkey'],
  [403, 'unknown', 'does not have access'],
  [404, undefined, 'unavailable on this server'],
  [401, undefined, 'session has ended'],
] as const)(
  'explains denied access for %s %s without displaying server text',
  async (status, reason, note) => {
    const request = vi.fn(async () => Response.json({ reason, error: 'internal details' }, { status }));
    const client = new CodeClient({ request });
    let message = '';
    expect(
      await client.capabilities({}, (code, action) => {
        message = codeAccessMessage(code, action);
      }),
    ).toBeNull();
    expect(message).toContain(note);
    expect(message).not.toContain('internal details');
  },
);

test('an old login cannot generate a code and is given a specific recovery action', async () => {
  const request = vi.fn(async () => Response.json({ reason: 'recent_login' }, { status: 403 }));
  render(<PairCode api={new CodeClient({ request })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Devices' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pair GAIA Code' }));
  expect(await screen.findByText(/requires a recent sign-in/)).toBeTruthy();
  expect(screen.queryByLabelText('Pairing code')).toBeNull();
});

test('filters long branch lists and keeps the starting branch separate from the new task branch', async () => {
  const api = new CodeClient({ request: async () => Response.json({ sessions: [] }) });
  const create = vi.fn().mockResolvedValue(row);
  api.create = create;
  const baseBranches = ['develop', ...Array.from({ length: 240 }, (_, i) => 'release/week-' + i)];
  const target = { ...caps.targets[0], baseBranches };
  render(<SessionManager api={api} caps={{ ...caps, targets: [target], customBranches: true }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Workspace settings' }));
  // jsdom does not perform the native dialog and popover opening actions.
  screen.getByRole('dialog', { hidden: true }).setAttribute('open', '');
  const trigger = screen.getByRole('button', { name: 'Starting branch, develop' });
  const list = document.getElementById(trigger.getAttribute('popovertarget')!)!;
  list.style.display = 'block';
  list.hidePopover = vi.fn();
  fireEvent(list, Object.assign(new Event('toggle'), { newState: 'open' }));
  const search = await screen.findByLabelText('Search branches');
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: 'not-a-branch' } });
  expect(screen.getByText('No matching branches')).toBeInTheDocument();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(list.hidePopover).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: 'WEEK-23' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(list.hidePopover).toHaveBeenCalledOnce();
  expect(trigger).toHaveAccessibleName('Starting branch, release/week-230');
  expect(trigger).toHaveFocus();
  expect(screen.getByLabelText('Task branch')).toHaveValue('');
  fireEvent.click(screen.getByText('Done'));
  expect(screen.getByText('Base branch')).toHaveTextContent('release/week-230');
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Check calendar' } });
  fireEvent.click(screen.getByText('Start task'));
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
    targetId: 'calendar', baseBranch: 'release/week-230',
  })));
});

test('sends a task branch only when explicitly selected and prevents using the base', async () => {
  const api = new CodeClient({ request: async () => Response.json({ sessions: [] }) });
  const create = vi.fn().mockResolvedValue(row);
  api.create = create;
  render(<SessionManager api={api} caps={{ ...caps, customBranches: true }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Workspace settings' }));
  const branch = await screen.findByLabelText('Task branch');
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Check calendar' } });
  fireEvent.change(branch, { target: { value: 'DEVELOP' } });
  expect(screen.getByText('Done')).toBeDisabled();
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(branch, { target: { value: 'feature/calendar' } });
  fireEvent.click(screen.getByText('Done'));
  fireEvent.click(screen.getByText('Start task'));
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
    targetId: 'calendar', branchName: 'feature/calendar',
  })));
});

test('workspace actions without recorded activity do not show an empty run menu or timer', () => {
  const { container } = render(<TurnActivity model="fixture" message="Committed" />);
  expect(container).toBeEmptyDOMElement();
});

test('groups the draft link, commit and hosted checks and resets results after another push', async () => {
  const api = new CodeClient({ request: vi.fn() });
  const status = vi.spyOn(api, 'hostedChecks').mockResolvedValue({
    sha: '11223344', state: 'unknown', truncated: false, checks: [],
  });
  const review = (sha: string) => (
    <GitHubReview
      api={api}
      canCheck
      disabled={false}
      onUpdate={() => {}}
      session={{
        ...row,
        state: 'review',
        updatedAt: '2026-12-24T12:00:00.000Z',
        github: true,
        commitSha: sha,
        pushed: sha,
        pullRequest: 'https://github.com/owner/calendar/pull/56',
      }}
    />
  );
  const { rerender } = render(review('11223344'));
  const panel = screen.getByRole('region', { name: 'GitHub publication' });
  const disclosure = panel.querySelector('details')!;
  expect(disclosure.open).toBe(false);
  expect(status).not.toHaveBeenCalled();
  fireEvent.click(disclosure.querySelector('summary')!);
  expect(disclosure.open).toBe(true);
  expect(panel).toContainElement(screen.getByRole('link', { name: 'Draft PR #56' }));
  expect(panel.textContent?.match(/11223344/g)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
  expect(await screen.findByText('No GitHub checks reported for this commit.')).toBeVisible();
  expect(status).toHaveBeenCalledWith('c', '11223344');
  rerender(review('55667788'));
  expect(screen.queryByText(/No GitHub checks/)).toBeNull();
  expect(panel.textContent).toContain('55667788');
});

test('read-only reviews keep notes available without offering checks or publication', () => {
  const api = new CodeClient({ request: vi.fn() });
  render(<ReviewActions
    api={api} caps={{ ...caps, actions: ['rerun', 'comment', 'commit', 'push', 'draft'] }}
    session={{ ...row, state: 'review', updatedAt: '2026-12-24T12:00:00.000Z', accessMode: 'read',
      review: { revision: 'current', diff: '+ update', truncated: false, files: [{ path: 'app.ts', status: 'M' }],
        checks: [{ name: 'unit', status: 'passed', output: '' }] } }}
    onUpdate={vi.fn()}
  />);
  expect(screen.getByRole('button', { name: 'Add note' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /Rerun checks|Commit|Push|Open draft/ })).toBeNull();
});

test('publication requires a matching commit and an unchanged review while confirming', async () => {
  const request = vi.fn();
  const api = new CodeClient({ request });
  const review = {
    revision: 'current',
    diff: '+ update',
    truncated: false,
    files: [{ path: 'app.ts', status: 'M' }],
    checks: [{ name: 'unit', status: 'passed' as const, output: '' }],
  };
  const renderActions = (commitRevision?: string, version = 1) => (
    <ReviewActions
      api={api}
      caps={{ ...caps, actions: ['commit', 'push'] }}
      session={{
        ...row,
        version,
        updatedAt: '2026-12-24T12:00:00.000Z',
        state: 'review',
        review,
        destination: 'origin',
        commitSha: 'abc',
        commitRevision,
      }}
      onUpdate={() => {}}
    />
  );
  const { rerender } = render(renderActions());
  expect(screen.queryByText('Push')).toBeNull();
  rerender(renderActions('earlier'));
  expect(screen.queryByText('Push')).toBeNull();
  rerender(renderActions('current'));
  fireEvent.click(screen.getByText('Push'));
  await screen.findByText('Push this commit');
  rerender(renderActions('current', 2));
  expect((screen.getByText('Push this commit') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/This review changed/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});
