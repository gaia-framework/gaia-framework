import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Form } from 'react-bootstrap';
import type {
  ForecastComparison,
  InsightContinuity,
  InsightDestination,
  NextAction,
  PlanScenario,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { targetInstant, zoneKey } from '../timeZones';
import { Forecast } from './Horizon';
import './PlanningAssistant.css';

interface Props {
  data: InsightContinuity;
  scope: InsightDestination;
  zone: string;
}

export const tracker = /^(?:pr|release|npm|consumer)\s/;

function canSimulateClearance(goal: InsightContinuity['goals'][number]) {
  const remaining = goal.steps.filter((step) => !step.done);
  return (
    remaining.some((step) => tracker.test(step.label)) && remaining.some((step) => !tracker.test(step.label))
  );
}

const changes = {
  target: 'Move the target',
  delay_start: 'Start later',
  busy: 'Block out time',
  effort: 'Change step duration',
  dependency: 'Assume dependencies clear',
  prioritize: 'Finish before another goal',
};

function budgetInput(form: FormData, zone: string) {
  if (form.get('budget') !== 'until') {
    return { availableMinutes: Number(form.get('minutes') ?? form.get('budget')) };
  }
  const end = targetInstant(String(form.get('until')), zone);
  if (end === undefined) throw new RangeError('Choose a time that occurs exactly once in ' + zone + '.');
  const duration = end - Date.now();
  if (duration <= 0 || duration > 24 * 60 * 60 * 1000) {
    throw new RangeError('Choose an end time within the next 24 hours.');
  }
  return { availableUntil: new Date(end).toISOString() };
}

function scenarioInput(form: FormData, zone: string, type: PlanScenario['type']): PlanScenario {
  const date = (key: string) => {
    const value = targetInstant(String(form.get(key)), zone);
    if (value === undefined) throw new RangeError('Choose a time that occurs exactly once in ' + zone + '.');
    const now = Date.now();
    if (value <= now || value > now + 42 * 86_400_000)
      throw new RangeError('Choose a future time within the next six weeks.');
    return new Date(value).toISOString();
  };
  switch (type) {
    case 'target':
      return { type, targetAt: date('start') };
    case 'delay_start':
      return { type, startAt: date('start') };
    case 'busy': {
      const startAt = date('start');
      const endAt = date('end');
      if (endAt <= startAt) throw new RangeError('Choose an end time after the start time.');
      return { type, startAt, endAt };
    }
    case 'dependency':
      return { type, availableAt: date('start') };
    case 'effort':
      return { type, step: Number(form.get('step')), minutes: Number(form.get('minutes')) };
    case 'prioritize':
      return { type, beforeGoalId: String(form.get('other')) };
  }
}

function planningError(error: unknown, kind?: PlanScenario['type']) {
  if (error instanceof RangeError) return error.message;
  const status = (error as { status?: number } | null)?.status;
  if (status === 409) return 'Your planning settings or goals changed. Refresh Insights and try again.';
  if (status === 404) return 'This goal or destination is no longer available. Refresh Insights and check your selection.';
  if (status === 400 && kind === 'dependency')
    return 'Choose a goal with a verified pending dependency and a separate unfinished step.';
  if (status === 400 && kind === 'prioritize')
    return 'Choose two unblocked goals. The second needs a forecast start time.';
  return 'Unable to calculate this estimate. Check the dates and dependencies, then refresh your goals and try again.';
}

function startDifference(delta: number) {
  if (!delta) return 'unchanged';
  const minutes = Math.round(Math.abs(delta) / 60_000);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const parts = [];
  if (hours) parts.push(hours + ' hr');
  if (remainder) parts.push(remainder + ' min');
  const duration = minutes ? parts.join(' ') : 'less than a minute';
  return duration + (delta < 0 ? ' earlier' : ' later');
}

function LatestStartChange({ current, proposed }: Readonly<ForecastComparison>) {
  if (!current?.startBy || !proposed?.startBy) return null;
  if (current.status === 'uncertain' || proposed.status === 'uncertain') return null;
  const delta = Date.parse(proposed.startBy) - Date.parse(current.startBy);
  if (!Number.isFinite(delta)) return null;
  return (
    <div className="planning-step">
      <span>Estimated latest start · <strong>{startDifference(delta)}</strong></span>
    </div>
  );
}

interface ResultProps {
  result: NextAction | ForecastComparison;
  zone: string;
  goalTitle?: string;
}

function Result({ result, zone, goalTitle }: Readonly<ResultProps>) {
  const displayZone = zoneKey(zone) ? zone : 'UTC';
  const at = new Date(result.asOf).toLocaleTimeString(undefined, {
    timeZone: displayZone,
    hour: 'numeric',
    minute: '2-digit',
  });
  return (
    <div className="planning-result" role="status">
      <small className="insight-muted">
        Estimated at {at} · {displayZone}
      </small>
      {'availableMinutes' in result ? (
        <>
          <strong>
            {result.status === 'recommended'
              ? 'Suggested next step'
              : result.status === 'no_fit'
                ? 'No uninterrupted step fits right now'
                : 'Needs review'}
            {result.status !== 'uncertain' && ' · ' + result.availableMinutes + ' min available'}
          </strong>
          {result.recommendation && (
            <>
              <div className="planning-step">
                <strong>{result.recommendation.step ?? result.recommendation.title}</strong>
                {result.recommendation.step && <small>{result.recommendation.title}</small>}
              </div>
              <small className="insight-muted">
                {result.recommendation.estimatedMinutes} min ·{' '}
                {result.recommendation.estimateSource === 'owner'
                  ? 'Your estimate'
                  : result.recommendation.estimateSource === 'history'
                    ? 'Based on past reports'
                    : 'Default estimate'}
              </small>
              <div>{result.recommendation.reason}</div>
            </>
          )}
        </>
      ) : (
        <>
          <strong>Preview only · Nothing changed</strong>
          <div>
            {goalTitle && <strong>{goalTitle} · </strong>}
            {result.assumption}
          </div>
          <LatestStartChange {...result} />
          <div className="forecast-comparison">
            {result.current && (
              <div>
                <strong>Current</strong>
                <Forecast plan={result.current} timeZone={zone} />
              </div>
            )}
            {result.proposed && (
              <div>
                <strong>What if</strong>
                <Forecast plan={result.proposed} timeZone={zone} />
              </div>
            )}
          </div>
          {result.affected.length > 0 && <strong>Other goals affected</strong>}
          {result.affected.map((change) => (
            <div key={change.goalId}>
              <strong>{change.title}</strong>
              <div>
                {change.before} → {change.after}
              </div>
            </div>
          ))}
        </>
      )}
      {result.limitations.map((message) => (
        <small key={message}>{message}</small>
      ))}
    </div>
  );
}

export function PlanningAssistant({ data, scope, zone }: Readonly<Props>) {
  const { insightsService: api } = useServices();
  const goals = data.goals.filter((goal) => goal.state === 'active' && goal.steps.some((step) => !step.done));
  const [compare, setCompare] = useState(false);
  const [focus, setFocus] = useState('');
  const [selected, setSelected] = useState('');
  const goal = goals.find((g) => g.id === selected) ?? goals[0];
  const [kind, setKind] = useState<PlanScenario['type']>('target');
  const [budget, setBudget] = useState('30');
  const [result, setResult] = useState<NextAction | ForecastComparison>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const output = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const region = output.current;
    if (!region || !(result || error)) return;
    const { top } = region.getBoundingClientRect();
    if (top > window.innerHeight - 140) region.scrollIntoView({ block: 'start' });
  }, [result, error]);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  function clear() {
    request.current?.abort();
    setPending(false);
    setResult(undefined);
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    clear();
    const controller = new AbortController();
    request.current = controller;
    const options = { signal: controller.signal };
    const base = { ...scope, revision: data.revision };
    setPending(true);
    try {
      const response = compare
        ? await api.comparePlanningScenario(
            { ...base, goalId: goal.id, scenario: scenarioInput(form, zone, kind) },
            options,
          )
        : await api.recommendNextAction(
            {
              ...base,
              ...budgetInput(form, zone),
              ...(form.get('focusGoal') ? { goalId: String(form.get('focusGoal')) } : {}),
            },
            options,
          );
      if (controller.signal.aborted) return;
      if (response.revision !== base.revision) {
        setError('Your goals changed. Refresh Insights and try again.');
      } else {
        setResult(response);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(planningError(err, compare ? kind : undefined));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <details
      className="insight-panel goal-card planning-assistant"
      onToggle={(event) => {
        if (!event.currentTarget.open) clear();
      }}
    >
      <summary>
        <span>Plan my time</span>
        <small className="insight-muted">
          {goals.length ? 'Find a next step or compare a change to your plan.' : 'Find a next step that fits your available time.'}
        </small>
      </summary>
      <form onSubmit={submit} onChange={clear}>
        <label className="planning-wide">
          Question
          <Form.Select
            value={compare ? 'compare' : 'next'}
            onChange={(event) => {
              if (budget === 'custom' || budget === 'until') setBudget('30');
              setCompare(event.target.value === 'compare');
            }}
          >
            <option value="next">What can I get done now?</option>
            {!!goals.length && <option value="compare">What if I change the plan?</option>}
          </Form.Select>
        </label>
        {!compare ? (
          <>
            {goals.length > 0 && (
              <label>
                Consider
                <Form.Select
                  key="focusGoal"
                  name="focusGoal"
                  value={focus}
                  onChange={(event) => {
                    setFocus(event.target.value);
                    setSelected(event.target.value);
                    setKind('target');
                  }}
                >
                  <option value="">All eligible work</option>
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </Form.Select>
              </label>
            )}
            <label>
              Time available
              <Form.Select
                key="budget"
                name="budget"
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
              >
                {[15, 30, 60].map((value) => (
                  <option value={value} key={value}>
                    {value} minutes
                  </option>
                ))}
                <option value="custom">Custom duration</option>
                <option value="until">Until a specific time</option>
              </Form.Select>
            </label>
          </>
        ) : (
          goal && (
            <>
              <label>
                Goal
                <Form.Select
                  value={goal.id}
                  onChange={(event) => {
                    setSelected(event.target.value);
                    if (kind === 'dependency') setKind('target');
                  }}
                >
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </Form.Select>
              </label>
              <label>
                Explore a change
                <Form.Select
                  value={kind}
                  onChange={(event) => setKind(event.target.value as PlanScenario['type'])}
                >
                  {Object.entries(changes).map(([key, text]) => (
                    <option
                      key={key}
                      value={key}
                      disabled={
                        (key === 'prioritize' && goals.length < 2) ||
                        (key === 'dependency' && !canSimulateClearance(goal))
                      }
                    >
                      {text}
                    </option>
                  ))}
                </Form.Select>
              </label>
              {kind === 'effort' && (
                <label>
                  Milestone
                  <Form.Select key={goal.id} name="step" required>
                    {goal.steps.map(
                      (step, i) =>
                        !step.done && (
                          <option key={i} value={i + 1}>
                            {step.label}
                          </option>
                        ),
                    )}
                  </Form.Select>
                </label>
              )}
              {kind === 'prioritize' && (
                <label>
                  Before
                  <Form.Select key={goal.id} name="other" required>
                    {goals
                      .filter((g) => g.id !== goal.id)
                      .map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.title}
                        </option>
                      ))}
                  </Form.Select>
                </label>
              )}
              {!['prioritize', 'effort'].includes(kind) && (
                <label>
                  {kind === 'target' ? 'Target' : 'Start'} · {zone}
                  <Form.Control key={kind} type="datetime-local" name="start" required />
                </label>
              )}
              {kind === 'busy' && (
                <label>
                  End · {zone}
                  <Form.Control type="datetime-local" name="end" required />
                </label>
              )}
            </>
          )
        )}
        {!compare && budget === 'until' && (
          <label>
            Available until · {zone}
            <Form.Control type="datetime-local" name="until" required />
          </label>
        )}
        {(compare ? kind === 'effort' : budget === 'custom') && (
          <label>
            Minutes
            <Form.Control
              key={compare ? goal.id : 'duration'}
              type="number"
              name="minutes"
              min={1}
              max={1440}
              required
            />
          </label>
        )}
        <small className="insight-muted planning-wide">
          {compare && !['effort', 'prioritize'].includes(kind) && 'Choose a time in the next six weeks. '}
          Uses your planning hours and permitted sources. Nothing will be scheduled or saved.
        </small>
        <button
          type="submit"
          className="insight-primary planning-wide"
          disabled={pending || (compare && !goal)}
        >
          {pending ? 'Checking…' : compare ? 'Compare forecasts' : 'Find a next step'}
        </button>
      </form>
      <div className="planning-output" ref={output}>
        {error && <p role="alert">{error}</p>}
        {result && <Result result={result} zone={zone} goalTitle={goal?.title} />}
      </div>
    </details>
  );
}
