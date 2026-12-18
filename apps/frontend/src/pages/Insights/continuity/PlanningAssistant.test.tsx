import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  ForecastComparison,
  InsightContinuity,
  InsightPreferences,
  NextAction,
  PlanScenario,
} from '@gaia-framework/browser-sdk';
import GoalsView from './GoalsView';
import { PlanningAssistant } from './PlanningAssistant';

const api = vi.hoisted(() => ({ recommendNextAction: vi.fn(), comparePlanningScenario: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ insightsService: api }) }));

const zone = 'America/New_York';
const scope = { projectId: 'release', assistantId: 'guide' };
const base = { revision: 7, asOf: '2028-01-20T14:00:00Z', limitations: ['No calendar coverage'] };
const steps = [
  { label: 'Prepare build', done: true, detail: 'Checked' },
  { label: 'Review compatibility', done: false, detail: '' },
  { label: 'pr demo/framework#42', done: false, detail: '' },
];
const data: InsightContinuity = {
  revision: 7,
  contextualPlanning: true,
  smartCatchUp: false,
  rememberFeedback: false,
  backgroundInvestigations: false,
  reviewBehavior: false,
  signals: [],
  groups: [],
  reflections: [],
  goals: [
    { id: 'android', state: 'active', title: 'Android release', steps, matches: [] },
    { id: 'windows', state: 'active', title: 'Windows release', steps: steps.slice(0, 2), matches: [] },
    { id: 'paused', state: 'paused', title: 'Paused release', steps, matches: [] },
  ],
};
const next: NextAction = {
  ...base,
  status: 'recommended',
  availableMinutes: 19,
  recommendation: {
    title: 'Android release',
    step: 'Review compatibility',
    estimatedMinutes: 12,
    estimateSource: 'history',
    reason: 'Unblocks another review.',
  },
};
const forecast: NonNullable<ForecastComparison['current']> = {
  status: 'on_track',
  summary: 'Ready by Friday',
  next: 'Prepare notes',
  facts: ['Build passed'],
  risks: [],
  milestones: [],
  evidenceIds: [],
};
const comparison: ForecastComparison = {
  ...base,
  assumption: 'Move the release to Monday.',
  current: { ...forecast },
  proposed: { ...forecast, status: 'at_risk', summary: 'Less testing time' },
  affected: [{ goalId: 'windows', title: 'Windows release', before: 'On track', after: 'At risk' }],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function open() {
  render(<PlanningAssistant data={data} zone={zone} scope={scope} />);
  fireEvent.click(screen.getByText('Plan my time'));
}

it('submits an end time in the planning zone without also sending a duration', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(base.asOf));
  api.recommendNextAction.mockResolvedValue(next);
  open();
  change(/^Time available/, 'until');
  change(/^Available until/, '2028-01-20T09:25');
  fireEvent.click(screen.getByText('Find a next step'));
  await screen.findByRole('status');
  expect(api.recommendNextAction).toHaveBeenCalledExactlyOnceWith(
    { ...scope, revision: 7, availableUntil: '2028-01-20T14:25:00.000Z' },
    expect.anything(),
  );
});

it.each([
  ['2028-01-20T08:00', /24 hours/],
  ['2028-01-21T10:00', /24 hours/],
  ['2028-11-05T01:30', /exactly once/],
])('rejects an invalid planning window ending %s before making a request', async (end, message) => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(base.asOf));
  open();
  change(/^Time available/, 'until');
  change(/^Available until/, end);
  fireEvent.click(screen.getByText('Find a next step'));
  expect((await screen.findByRole('alert')).textContent).toMatch(message);
  expect(api.recommendNextAction).not.toHaveBeenCalled();
});

it('keeps previews opt-in and shows the available window, estimate source, reason and limitations', async () => {
  api.recommendNextAction.mockResolvedValue(next);
  open();
  change(/^Time available/, 'custom');
  change(/^Minutes/, '25');
  expect(api.recommendNextAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Find a next step'));
  const result = await screen.findByRole('status');
  expect(api.recommendNextAction).toHaveBeenCalledExactlyOnceWith(
    { ...scope, revision: 7, availableMinutes: 25 },
    { signal: expect.any(AbortSignal) },
  );
  for (const text of [
    '19 min available',
    'Review compatibility',
    '12 min',
    'Based on past reports',
    'Unblocks another review.',
    'No calendar coverage',
  ]) {
    expect(result).toHaveTextContent(text);
  }
  change(/^Minutes/, '5');
  expect(screen.queryByRole('status')).toBeNull();
  expect(api.comparePlanningScenario).not.toHaveBeenCalled();
});

it.each([
  ['no_fit', 'No uninterrupted step fits right now'],
  ['uncertain', 'Needs review'],
])('shows limitations without proposing work for %s', async (status, heading) => {
  api.recommendNextAction.mockResolvedValue({ ...base, status, availableMinutes: 5 });
  open();
  fireEvent.click(screen.getByText('Find a next step'));
  const result = await screen.findByRole('status');
  expect(result).toHaveTextContent(heading);
  expect(result).toHaveTextContent('No calendar coverage');
  expect(result).not.toHaveTextContent('Suggested next step');
  if (status === 'uncertain') expect(result).not.toHaveTextContent('min available');
});

it('can focus the recommendation on one active goal', async () => {
  api.recommendNextAction.mockResolvedValue(next);
  open();
  change(/^Consider/, 'windows');
  fireEvent.click(screen.getByText('Find a next step'));
  await screen.findByRole('status');
  expect(api.recommendNextAction).toHaveBeenCalledExactlyOnceWith(
    { ...scope, revision: 7, availableMinutes: 30, goalId: 'windows' },
    { signal: expect.any(AbortSignal) },
  );
});

it('resets a custom duration and prevents dependency changes on a goal without pending checks', async () => {
  api.recommendNextAction.mockResolvedValue(next);
  open();
  change(/^Time available/, 'custom');
  change(/^Minutes/, '18');
  change(/^Question/, 'compare');
  change(/^Explore a change/, 'dependency');
  change(/^Goal/, 'windows');
  expect(screen.getByRole('option', { name: 'Assume dependencies clear' })).toBeDisabled();
  expect(screen.getByLabelText(/^Explore a change/)).toHaveValue('target');
  change(/^Question/, 'next');
  expect(screen.getByLabelText(/^Time available/)).toHaveValue('30');
  expect(screen.queryByLabelText(/^Minutes/)).toBeNull();
  fireEvent.click(screen.getByText('Find a next step'));
  expect(await screen.findByRole('status')).toHaveTextContent('Suggested next step');
  expect(api.recommendNextAction).toHaveBeenCalledExactlyOnceWith(
    { ...scope, revision: 7, availableMinutes: 30 },
    { signal: expect.any(AbortSignal) },
  );
});

it('requires remaining work beyond a tracked prerequisite to simulate clearance', () => {
  const goal = { ...data.goals[0], steps: [steps[0], steps[2]] };
  render(<PlanningAssistant data={{ ...data, goals: [goal] }} zone={zone} scope={scope} />);
  fireEvent.click(screen.getByText('Plan my time'));
  change(/^Question/, 'compare');
  expect(screen.getByRole('option', { name: 'Assume dependencies clear' })).toBeDisabled();
});

it.each([
  ['2028-01-24T13:40:00Z', '20 min earlier'],
  ['2028-01-24T15:30:00Z', '1 hr 30 min later'],
  ['2028-01-24T14:00:00Z', 'unchanged'],
])('summarizes the change in latest start for %s', async (startBy, difference) => {
  api.comparePlanningScenario.mockResolvedValue({
    ...comparison,
    current: { ...forecast, startBy: '2028-01-24T14:00:00Z' },
    proposed: { ...forecast, startBy },
  });
  open();
  change(/^Question/, 'compare');
  change(/^Explore a change/, 'prioritize');
  fireEvent.click(screen.getByText('Compare forecasts'));
  expect(await screen.findByRole('status')).toHaveTextContent('Estimated latest start · ' + difference);
});

it('does not claim a time saving when a forecast lacks reliable coverage', async () => {
  api.comparePlanningScenario.mockResolvedValue({
    ...comparison,
    current: { ...forecast, startBy: '2028-01-24T14:00:00Z' },
    proposed: { ...forecast, status: 'uncertain', startBy: '2028-01-24T15:00:00Z' },
  });
  open();
  change(/^Question/, 'compare');
  change(/^Explore a change/, 'prioritize');
  fireEvent.click(screen.getByText('Compare forecasts'));
  const result = await screen.findByRole('status');
  expect(result).toHaveTextContent('Needs review');
  expect(result).not.toHaveTextContent('1 hr later');
});

const start = '2028-01-24T15:15:00.000Z';
const scenarios: PlanScenario[] = [
  { type: 'target', targetAt: start },
  { type: 'delay_start', startAt: start },
  { type: 'busy', startAt: start, endAt: '2028-01-24T16:45:00.000Z' },
  { type: 'dependency', availableAt: start },
  { type: 'effort', step: 2, minutes: 40 },
  { type: 'prioritize', beforeGoalId: 'windows' },
];

it.each(scenarios)(
  'compares one $type change with scoped IDs and the original revision',
  async (scenario) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(base.asOf));
    api.comparePlanningScenario.mockResolvedValue(comparison);
    open();
    change(/^Question/, 'compare');
    expect(screen.queryByRole('option', { name: 'Paused release' })).toBeNull();
    change(/^Explore a change/, scenario.type);
    if (scenario.type === 'effort') {
      expect(screen.queryByRole('option', { name: 'Prepare build' })).toBeNull();
      change(/^Minutes/, '40');
    } else if (scenario.type === 'prioritize') {
      expect(within(screen.getByLabelText(/^Before/)).getAllByRole('option')).toHaveLength(1);
    } else {
      change(/^(Target|Start) ·/, '2028-01-24T10:15');
      if (scenario.type === 'busy') change(/^End ·/, '2028-01-24T11:45');
    }
    fireEvent.click(screen.getByText('Compare forecasts'));
    const result = await screen.findByRole('status');
    expect(api.comparePlanningScenario).toHaveBeenCalledExactlyOnceWith(
      { ...scope, revision: 7, goalId: 'android', scenario },
      { signal: expect.any(AbortSignal) },
    );
    expect(result).toHaveTextContent('Preview only · Nothing changed');
    expect(result).toHaveTextContent(comparison.assumption);
    expect(result).toHaveTextContent('On track → At risk');
    const cards = within(result).getAllByRole('region', { name: 'Goal forecast' });
    expect(cards[0]).toHaveTextContent('Ready by Friday');
    expect(cards[1]).toHaveTextContent('Less testing time');
    expect(api.recommendNextAction).not.toHaveBeenCalled();
  },
);

it.each(['2028-03-12T02:30', '2028-11-05T01:30'])(
  'rejects skipped or repeated local times %s',
  async (value) => {
    open();
    change(/^Question/, 'compare');
    change(/^Target ·/, value);
    fireEvent.click(screen.getByText('Compare forecasts'));
    expect(await screen.findByRole('alert')).toHaveTextContent('exactly once in ' + zone);
    expect(api.comparePlanningScenario).not.toHaveBeenCalled();
  },
);

it('hides unsupported planning and discards late results when the destination changes', async () => {
  const prefs: InsightPreferences = {
    revision: 1,
    enabled: true,
    paused: false,
    level: 'balanced',
    categories: [],
    sources: [],
    timeZone: zone,
    quietStart: '22:00',
    quietEnd: '07:00',
    dailyLimit: 2,
    briefingTime: null,
    voice: false,
    personalize: false,
    model: false,
    investigate: false,
    toast: false,
    push: false,
  };
  const onChange = vi.fn();
  const page = (projectId: string, contextualPlanning?: boolean, goals = data.goals) => (
    <MemoryRouter>
      <GoalsView
        scope={{ projectId }}
        data={{ ...data, goals, contextualPlanning }}
        prefs={prefs}
        onChange={onChange}
        settings={vi.fn()}
        busy={false}
        voiceAvailable={false}
      />
    </MemoryRouter>
  );
  const request = Promise.withResolvers<NextAction>();
  api.recommendNextAction.mockReturnValue(request.promise);
  const view = render(page('release'));
  expect(screen.queryByText('Plan my time')).toBeNull();
  view.rerender(page('release', true));
  fireEvent.click(screen.getByText('Plan my time'));
  fireEvent.click(screen.getByText('Find a next step'));
  expect(screen.getByText('Checking…')).toBeDisabled();
  const signal: AbortSignal = api.recommendNextAction.mock.calls[0][1].signal;
  // A tracker may complete without the account settings revision changing.
  const refreshed = data.goals.map((goal) => ({
    ...goal,
    steps: goal.steps.map((step) => (step.label.startsWith('pr ') ? { ...step, done: true } : step)),
  }));
  view.rerender(page('release', true, refreshed));
  expect(signal.aborted).toBe(true);
  fireEvent.click(screen.getByText('Plan my time'));
  fireEvent.click(screen.getByText('Find a next step'));
  const second: AbortSignal = api.recommendNextAction.mock.calls[1][1].signal;
  view.rerender(page('another', true));
  expect(second.aborted).toBe(true);
  await act(async () => request.resolve(next));
  expect(screen.queryByText('Unblocks another review.')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  ['2028-01-20T08:00', '2028-01-20T12:00', /six weeks/],
  ['2028-01-21T10:00', '2028-03-04T10:00', /six weeks/],
  ['2028-01-21T10:00', '2028-01-21T09:00', /after the start/],
])('explains invalid blocked time %s to %s without a server call', async (start, end, message) => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(base.asOf));
  open();
  change(/^Question/, 'compare');
  change(/^Explore a change/, 'busy');
  change(/^Start ·/, start);
  change(/^End ·/, end);
  fireEvent.click(screen.getByText('Compare forecasts'));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(api.comparePlanningScenario).not.toHaveBeenCalled();
});

it('keeps the chosen goal when switching questions and clears incompatible input', () => {
  open();
  change(/^Consider/, 'windows');
  change(/^Time available/, 'custom');
  change(/^Minutes/, '40');
  change(/^Question/, 'compare');
  expect(screen.getByLabelText(/^Goal/)).toHaveValue('windows');
  change(/^Explore a change/, 'effort');
  expect(screen.getByLabelText(/^Minutes/)).toHaveValue(null);
});

it('rejects stale planning results without displaying the step', async () => {
  api.recommendNextAction.mockResolvedValue({ ...next, revision: data.revision + 1 });
  open();
  fireEvent.click(screen.getByText('Find a next step'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh Insights');
  expect(screen.queryByRole('status')).toBeNull();
});

it('explains why comparing two goals may be unavailable without leaking server details', async () => {
  api.comparePlanningScenario.mockRejectedValue({ status: 400, message: 'private server message' });
  open();
  change(/^Question/, 'compare');
  change(/^Explore a change/, 'prioritize');
  fireEvent.click(screen.getByText('Compare forecasts'));
  const error = await screen.findByRole('alert');
  expect(error).toHaveTextContent('forecast start');
  expect(error).not.toHaveTextContent('private server message');
});
