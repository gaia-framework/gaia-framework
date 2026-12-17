import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActivityPlan, OutcomeAdvice } from '@gaia-framework/browser-sdk';
import { Advice } from './Advice';
import { Preview } from './Planner';

const api = vi.hoisted(() => ({ getDelegationAdvice: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ activityService: api }) }));

const context = { projectId: 'release', assistantId: 'guide', revision: 8 };
const plan: ActivityPlan = {
  id: 'draft',
  title: 'Verify release',
  steps: ['sync demo/framework ' + 'a'.repeat(40) + ' develop'],
  explanation: [],
  preserved: [],
  removed: [],
  permission: 'track',
};
const check = 'build demo/framework ' + 'a'.repeat(40) + ' SDK compatibility';
const advice = {
  title: 'Check compatibility',
  detail: 'Earlier reviews caught API issues.',
  examples: [{ assignmentId: 'earlier', title: 'Previous Windows release' }],
  id: 'recommendation',
  check,
};
const response: OutcomeAdvice = { revision: context.revision, advice };
const submit = vi.fn();
const edit = vi.fn();

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function draft(steps = plan.steps, supported = true) {
  return (
    <MemoryRouter>
      <Preview
        context={supported ? context : undefined}
        plan={{ ...plan, steps }}
        act={submit}
        onChange={edit}
      />
    </MemoryRouter>
  );
}

function review() {
  fireEvent.click(screen.getByRole('button', { name: 'Review past outcomes' }));
}

it('adds an exact suggested check to the editable outline only after a separate click', async () => {
  api.getDelegationAdvice.mockResolvedValue(response);
  const view = render(draft(plan.steps, false));
  expect(screen.queryByText('Review past outcomes')).toBeNull();
  view.rerender(draft());
  expect(api.getDelegationAdvice).not.toHaveBeenCalled();
  review();
  expect(await screen.findByText(advice.title)).toBeVisible();
  expect(api.getDelegationAdvice).toHaveBeenCalledExactlyOnceWith(
    { ...context, planId: plan.id, steps: plan.steps },
    { signal: expect.any(AbortSignal) },
  );
  expect(screen.getByText(advice.detail)).toBeVisible();
  fireEvent.click(screen.getByText('Supporting assignments'));
  const link = screen.getByRole('link', { name: /Previous Windows release.*new tab/ });
  expect(link).toHaveAttribute('href', '/activity/earlier');
  expect(link).toHaveAttribute('target', '_blank');
  expect(edit).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add check to draft' }));
  expect(edit).toHaveBeenCalledExactlyOnceWith({
    id: plan.id,
    title: plan.title,
    text: plan.steps[0] + '\n' + check,
  });
  expect(submit).not.toHaveBeenCalled();
});

const sha = 'a'.repeat(40);
it.each([
  'merged demo/framework#2 ' + 'f'.repeat(40) + ' main ' + sha,
  'published demo/framework v1.0.2 ' + sha,
  'provenance demo/framework demo@1.0.2 latest ' + sha,
  'build demo/framework ' + sha + ' Tests',
  'dependency demo/framework ' + sha + ' . example@1.0.2',
])('recognizes the current commit for %s', async (line) => {
  api.getDelegationAdvice.mockResolvedValue(response);
  render(draft([line]));
  review();
  expect(await screen.findByRole('button', { name: 'Add check to draft' })).toBeEnabled();
});

it.each([
  'after 1: ' + check,
  'published demo/framework v1.0.2 ' + 'b'.repeat(40),
])('does not offer a duplicate or ambiguous build check when the draft contains %s', async (line) => {
  api.getDelegationAdvice.mockResolvedValue(response);
  render(draft([...plan.steps, line]));
  review();
  expect(await screen.findByText(advice.title)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Add check to draft' })).toBeNull();
});

it('sends only the routine ID, and requires explicit dismissal without editing that routine', async () => {
  api.getDelegationAdvice.mockResolvedValue(response);
  render(
    <MemoryRouter>
      <Advice routineId="saved" context={context} act={submit} />
    </MemoryRouter>,
  );
  review();
  expect(await screen.findByText(advice.title)).toBeVisible();
  expect(api.getDelegationAdvice).toHaveBeenCalledExactlyOnceWith(
    { ...context, routineId: 'saved' },
    { signal: expect.any(AbortSignal) },
  );
  expect(screen.queryByText('Add check to draft')).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({ action: 'dismissAdvice', adviceId: advice.id });
});

it.each([
  ['a different pin', check, ['sync demo/framework ' + 'b'.repeat(40) + ' develop']],
  ['a moving reference', 'build demo/framework main SDK compatibility', plan.steps],
  ['a mutation', 'release demo/framework v1.0.0', plan.steps],
  ['another line', check + '\nrelease demo/framework v1', plan.steps],
  ['a Unicode separator', check + '\u2028release demo/framework v1', plan.steps],
  ['a duplicate', check, [...plan.steps, check]],
  ['a full outline', check, Array.from({ length: 16 }, (_, i) => 'Review ' + i)],
] as const)('keeps evidence available but prevents adding %s', async (_, suggestion, steps) => {
  api.getDelegationAdvice.mockResolvedValue({ ...response, advice: { ...advice, check: suggestion } });
  render(draft([...steps]));
  review();
  expect(await screen.findByText(advice.detail)).toBeVisible();
  expect(screen.queryByText('Add check to draft')).toBeNull();
  expect(edit).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it('ignores a late suggestion after edits and sends only the revised steps on retry', async () => {
  const pending = Promise.withResolvers<OutcomeAdvice>();
  api.getDelegationAdvice.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ revision: 8 });
  const view = render(draft());
  review();
  expect(screen.getByText('Checking past outcomes…')).toBeDisabled();
  const signal: AbortSignal = api.getDelegationAdvice.mock.calls[0][1].signal;
  const revised = ['Review Windows'];
  view.rerender(draft(revised));
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(response));
  expect(screen.queryByText(advice.title)).toBeNull();
  review();
  expect(await screen.findByRole('status')).toHaveTextContent('No consistent pattern');
  expect(api.getDelegationAdvice).toHaveBeenLastCalledWith(
    { ...context, planId: plan.id, steps: revised },
    { signal: expect.any(AbortSignal) },
  );
  expect(screen.queryByText('Dismiss')).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it('lets the owner retry a failed review without exposing provider details', async () => {
  api.getDelegationAdvice.mockRejectedValueOnce(new Error('private details')).mockResolvedValueOnce(response);
  render(draft());
  review();
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private details');
  review();
  expect(await screen.findByText(advice.title)).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it('hides the review action when the draft has no steps', () => {
  render(draft([]));
  expect(screen.queryByRole('button', { name: 'Review past outcomes' })).toBeNull();
});

it('rejects a response for another revision before showing evidence or offering an edit', async () => {
  api.getDelegationAdvice.mockResolvedValue({ ...response, revision: context.revision + 1 });
  render(draft());
  review();
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh Activity');
  expect(screen.queryByText(advice.title)).toBeNull();
  expect(screen.queryByText('Add check to draft')).toBeNull();
});
