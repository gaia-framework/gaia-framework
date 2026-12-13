import { useContext, type ContextType } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Link, useMatch } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../../contexts/AuthContext';
import { RunActivityContext, type PendingConversationRun } from '../../../contexts/RunActivityContext';
import { ServicesContext } from '../../../contexts/ServicesContext';
import { SettingsContext } from '../../../contexts/SettingsContext';
import type { RunProgress } from '../../../services/RunChatService';
import { RunCompanionShell } from './RunCompanionShell';
import { ReviewCompanionRun, RunDock } from './RunDock';
import { mountRig } from '../Voice/rig/mountRig';

const call = vi.hoisted(() => ({ active: false }));
vi.mock('../Voice/VoiceCallShell', () => ({ useVoiceCallDock: () => call }));

let progress: (event: RunProgress) => void;
const service = { observeProgress: vi.fn((listener: typeof progress) => {
  progress = listener;
  return () => { progress = () => {}; };
}), decideCompanion: vi.fn() };
const task: PendingConversationRun = { runId: 'work', conversationId: 'a', recoveryState: 'attached',
  createdAt: new Date(10000).toISOString() };

function Slot() {
  const chat = useMatch('/conversations/:id');
  const dock = useContext(RunDock);
  return <>
    <Link to="/tasks">Tasks</Link>
    <output data-testid="review-target">{useContext(ReviewCompanionRun)}</output>
    {chat && dock && <div data-testid="dock" data-closing={dock.closing} ref={dock.mount} />}
  </>;
}

function app(pending: PendingConversationRun | undefined, user = 'one', still = false, enabled?: boolean) {
  const accounts = { one: { text: 'expressive', background: 'all', style: 'calm', still, enabled } };
  return <MemoryRouter initialEntries={['/conversations/a']}>
    <AuthContext.Provider value={{ currentUser: { id: user } } as ContextType<typeof AuthContext>}>
      <ServicesContext.Provider value={{ runChatService: service } as unknown as ContextType<typeof ServicesContext>}>
        <SettingsContext.Provider value={{ settings: { companionByUser: accounts } } as unknown as ContextType<typeof SettingsContext>}>
          <RunActivityContext.Provider value={{ pendingRuns: new Map(pending ? [['a', pending]] : []) } as ContextType<typeof RunActivityContext>}>
            <RunCompanionShell><Slot /></RunCompanionShell>
          </RunActivityContext.Provider>
        </SettingsContext.Provider>
      </ServicesContext.Provider>
    </AuthContext.Provider>
  </MemoryRouter>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  call.active = false;
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
});
vi.mock('../Voice/rig/mountRig', () => ({ mountRig: vi.fn(() => () => {}) }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('keeps the original canvas across early navigation, approval and return, then retires on completion', async () => {
  const view = render(app(undefined));
  view.rerender(app(task));
  act(() => progress({ state: 'started', conversationId: 'a', runId: 'work', hasText: true }));
  expect(screen.getByText('Working on your request')).toBeVisible();
  const canvas = screen.getByTestId('dock').querySelector('canvas');
  expect(canvas).toBeTruthy();
  fireEvent.click(screen.getByText('Tasks'));
  expect(screen.getByLabelText('Background task').querySelector('canvas')).toBe(canvas);
  const approval = { approvalRequestId: 'id' } as PendingConversationRun['pendingApproval'];
  view.rerender(app({ ...task, pendingApproval: approval }));
  expect(screen.getByText('Approval needed')).toBeVisible();
  fireEvent.click(screen.getByText('Review request'));
  expect(screen.getByLabelText('Chat companion').querySelector('canvas')).toBe(canvas);
  expect(screen.getByTestId('review-target').textContent).toBe('work');
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(screen.getByText('Waiting for approval')).toBeVisible();
  expect(screen.getByLabelText('Chat companion').querySelector('canvas')).toBe(canvas);
  view.rerender(app(task));
  expect(screen.getByText('Working on your request')).toBeVisible();
  expect(screen.getByLabelText('Chat companion').querySelector('canvas')).toBe(canvas);
  act(() => progress({ runId: 'work', state: 'completed' }));
  view.rerender(app(undefined));
  expect(screen.getByText('Completed')).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(3700));
  expect(document.querySelector('canvas')).toBeNull();
  expect(service.decideCompanion).not.toHaveBeenCalled();
});

it('relaxes only after success and waits for an active gesture to land before folding', async () => {
  const view = render(app(task));
  act(() => progress({ state: 'started', conversationId: 'a', runId: 'work', hasText: true }));
  await act(() => vi.advanceTimersByTimeAsync(5));
  const [canvas, , , , inspect] = vi.mocked(mountRig).mock.calls[0];
  expect(inspect!(.04).hold).toBeUndefined();
  act(() => progress({ runId: 'work', state: 'completed' }));
  view.rerender(app(undefined));
  canvas.dataset.reaction = 'jump';
  canvas.dataset.face = 'Soft';
  expect(inspect!(.04).hold).toBe('Soft');
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByTestId('dock')).toHaveAttribute('data-closing', 'false');
  canvas.dataset.reaction = 'rest';
  act(() => { inspect!(.04); });
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(screen.getByTestId('dock')).toHaveAttribute('data-closing', 'true');
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(screen.queryByTestId('dock')).toBeNull();
  expect(mountRig).toHaveBeenCalledTimes(1);
});

it('does not subscribe or show any active surface with the master off, even with both modes saved', async () => {
  const off = () => app(task, 'one', false, false);
  const view = render(off());
  expect(service.observeProgress).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Chat companion')).toBeNull();
  view.rerender(app(task));
  expect(screen.getByLabelText('Chat companion')).toBeVisible();
  view.rerender(off());
  expect(screen.queryByLabelText('Chat companion')).toBeNull();
  fireEvent.click(screen.getByText('Tasks'));
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(screen.queryByLabelText('Background task')).toBeNull();
  expect(service.decideCompanion).not.toHaveBeenCalled();
});

it('gives voice calls priority, honors still images and never displays another account’s task', async () => {
  const view = render(app(task, 'one', true));
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(screen.getByText('Working on your request')).toBeVisible();
  expect(document.querySelector('canvas')).toBeNull();
  call.active = true;
  view.rerender(app(task, 'one', true));
  expect(screen.queryByLabelText('Chat companion')).toBeNull();
  call.active = false;
  view.rerender(app(task, 'two'));
  expect(screen.queryByLabelText('Chat companion')).toBeNull();
  expect(service.decideCompanion).not.toHaveBeenCalled();
});

it('dismissing a task never cancels work or brings the companion back for the same response', async () => {
  const view = render(app(task));
  await act(() => vi.advanceTimersByTimeAsync(4000));
  fireEvent.click(screen.getByLabelText('Dismiss companion for this task'));
  fireEvent.click(screen.getByText('Tasks'));
  act(() => progress({ runId: 'work', state: 'completed' }));
  view.rerender(app(undefined));
  expect(screen.queryByLabelText('Background task')).toBeNull();
  expect(service.decideCompanion).not.toHaveBeenCalled();
});
