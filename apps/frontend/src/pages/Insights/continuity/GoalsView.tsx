import { PlanningAssistant, tracker } from './PlanningAssistant';
import type { InsightDestination } from '@gaia-framework/browser-sdk';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Form } from 'react-bootstrap';
import AddIcon from '@mui/icons-material/Add';
import FlagOutlinedIcon from '@mui/icons-material/FlagOutlined';
import VerifiedOutlinedIcon from '@mui/icons-material/VerifiedOutlined';
import ScheduleIcon from '@mui/icons-material/Schedule';
import type {
  InsightContinuity,
  InsightLearning,
  InsightContinuityChange,
  InsightPreferences,
  InsightGoal,
} from '@gaia-framework/browser-sdk';
import './GoalsView.css';
import { deviceZone, targetInstant, timeInZone, wallTime, zoneKey } from '../timeZones';
import { FeedbackReview, SpokenSettings } from './Horizon';
import { PlanningHours } from './PlanningHours';
import { SituationDetails } from './SituationDetails';

type Change = (action: InsightContinuityChange, revision?: number) => Promise<boolean>;
type Props = {
  scope?: InsightDestination;
  canDelegate?: boolean;
  data: InsightContinuity;
  onChange: Change;
  busy: boolean;
  prefs: InsightPreferences;
  voiceAvailable: boolean;
  settings: (section?: 'channels' | 'schedule') => void;
};
const describe = (v: string) => v.replaceAll('_', ' ');
const actions: Record<string, string> = {
  prefer_voice: 'Preferred speech',
  prefer_push: 'Preferred push',
  bad_timing: 'Poor timing',
  missed: 'Missed opportunity',
  useful: 'Useful',
  already_done: 'Already handled',
  behavior_dismissed: 'Dismissed',
  behavior_snoozed: 'Snoozed',
  behavior_investigated: 'Investigated within an hour',
  behavior_resolved_early: 'Resolved before an alert',
};

function ItemLinks({ ids }: { ids: string[] }) {
  const [params] = useSearchParams();
  if (!ids.length) return null;
  return (
    <div className="goal-links">
      {ids.map((id, i) => (
        <Link
          key={id}
          data-insight-detail={id}
          to={{ pathname: '/insights/' + encodeURIComponent(id), search: params.toString() }}
        >
          {ids.length === 1 ? 'View insight' : 'Update ' + (i + 1)}
        </Link>
      ))}
    </div>
  );
}

function GoalEditor({
  goal,
  horizon,
  timeZone,
  planning,
  revision,
  onChange,
  close,
  busy,
}: Readonly<{
  goal?: InsightGoal;
  horizon: boolean;
  timeZone: string;
  planning: boolean;
  revision: number;
  onChange: Change;
  close: () => void;
  busy: boolean;
}>) {
  const [title, setTitle] = useState(goal?.title ?? '');
  const [value, setValue] = useState(goal?.steps.map((s) => s.label).join('\n') ?? '');
  const [zone] = useState(timeZone);
  const validZone = zoneKey(zone);
  const device = deviceZone();
  const original = goal?.targetAt && validZone ? wallTime(Date.parse(goal.targetAt), zone) : '';
  const [target, setTarget] = useState(original);
  const [minutes, setMinutes] = useState(
    () => new Map(goal?.steps.map((s) => [s.label, s.minutes ? String(s.minutes) : ''])),
  );
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const lines = value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const distinct = new Set(lines).size === lines.length;
  // Preserve an unchanged instant, including seconds and a possible repeated local minute.
  const at = target === original && goal?.targetAt ? Date.parse(goal.targetAt) : targetInstant(target, zone);
  const invalidDate = !!target && at === undefined;
  const invalid = invalidDate || !distinct || lines.length > 10 || lines.some((s) => s.length > 180);
  const steps = lines.map((label) => ({
    label,
    ...(horizon && { minutes: minutes.get(label) ? Number(minutes.get(label)) : null }),
    done: !tracker.test(label) && !!goal?.steps.find((s) => s.label === label)?.done,
  }));
  return (
    <form
      className="insight-panel goal-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && title.trim() && lines.length && !invalid)
          void onChange(
            {
              action: 'save_goal',
              ...(horizon && {
                targetAt:
                  target === original ? goal?.targetAt : at === undefined ? null : new Date(at).toISOString(),
              }),
              id: goal?.id,
              title: title.trim(),
              state: goal?.state ?? 'active',
              steps,
            },
            revision,
          ).then((ok) => {
            if (ok) close();
          });
      }}
    >
      <h3>{goal ? 'Edit goal' : 'New goal'}</h3>
      <label>
        Goal name
        <input
          ref={input}
          required
          maxLength={100}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Prepare the next release"
        />
      </label>
      <label>
        Milestones, one per line
        <textarea
          value={value}
          required
          rows={4}
          onChange={(e) => setValue(e.target.value)}
          placeholder={'Review the release notes\nCheck dependent applications'}
        />
      </label>
      <small className="insight-muted">{lines.length} of 10 steps · Up to 180 characters each</small>
      {horizon && (
        <>
          <label>
            Target date and time (optional) · {zone}
            <input
              type="datetime-local"
              value={target}
              disabled={!validZone}
              onChange={(e) => setTarget(e.target.value)}
            />
            {!validZone && (
              <small role="alert">Choose a supported time zone in Working hours to edit the target.</small>
            )}
            {validZone && validZone !== zoneKey(device) && (
              <small className="goal-device-time">
                {at === undefined
                  ? 'This device uses ' + device + '.'
                  : 'On this device · ' + timeInZone(at, device) + ' (' + device + ')'}
              </small>
            )}
            <small>
              {planning
                ? 'GAIA plans up to six weeks ahead using your working hours.'
                : 'Enable planning in Insights settings to see a forecast.'}
            </small>
          </label>
          {!!lines.length && distinct && lines.length <= 10 && (
            <details>
              <summary>Estimate time per step</summary>
              <small>Enter working minutes, up to 4,800 per step. Leave blank for GAIA’s estimate.</small>
              {lines.map((label) => (
                <label key={label} className="goal-duration">
                  {label}
                  <input
                    type="number"
                    min={1}
                    max={4800}
                    step={1}
                    inputMode="numeric"
                    placeholder="Auto"
                    aria-label={'Minutes for ' + label}
                    value={minutes.get(label) ?? ''}
                    onChange={(e) => setMinutes(new Map(minutes).set(label, e.target.value))}
                  />
                </label>
              ))}
            </details>
          )}
        </>
      )}
      {invalid && (
        <p role="alert">
          {invalidDate
            ? 'That time is skipped or repeated when the clocks change. Choose another time.'
            : !distinct
              ? 'Use a different description for each step.'
              : 'Use up to ten steps of 180 characters each.'}
        </p>
      )}
      <details>
        <summary>Track a pull request, release or package</summary>
        <p>
          Turn on background investigations and the dependency topic. Select each GitHub repository in
          Settings. Use these formats to check steps automatically.
        </p>
        <pre>
          {
            'pr owner/repo#123\nrelease owner/repo v1.2.3\nnpm @scope/package@1.2.3\nconsumer owner/app @scope/package@1.2.3'
          }
        </pre>
        <p>Consumer checks inspect the root package.json for an exact version.</p>
      </details>
      {lines.some((l) => l.startsWith('npm ')) && (
        <p role="status">
          With background investigations on, GAIA sends this package name and version to the public npm
          registry. Only enter public packages.
        </p>
      )}
      <div className="insight-actions">
        <button
          type="submit"
          className="insight-primary"
          disabled={busy || invalid || !title.trim() || !steps.length}
        >
          Save goal
        </button>
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function GoalCard({
  canDelegate,
  situation,
  timeZone,
  goal,
  onChange,
  edit,
  busy,
}: Readonly<{
  timeZone: string;
  canDelegate?: boolean;
  situation?: NonNullable<InsightContinuity['situations']>[number];
  goal: InsightGoal;
  onChange: Change;
  edit: () => void;
  busy: boolean;
}>) {
  const [destination] = useSearchParams();
  const delegate = new URLSearchParams({ goalId: goal.id });
  for (const key of ['projectId', 'assistantId']) {
    const value = destination.get(key);
    if (value) delegate.set(key, value);
  }
  const [removing, setRemoving] = useState(false);
  const done = goal.steps.filter((s) => s.done).length;
  const save = (state: InsightGoal['state'], index = -1) =>
    onChange({
      action: 'save_goal',
      title: goal.title,
      id: goal.id,
      state,
      steps: goal.steps.map(({ label, done }, i) => ({
        label,
        done: !tracker.test(label) && (index === i ? !done : done),
      })),
    });
  return (
    <article className="insight-panel goal-card">
      <div className="goal-heading">
        <h3>{goal.title}</h3>
        <span>{goal.state}</span>
      </div>
      {(goal.state === 'active' || !goal.steps.some((s) => tracker.test(s.label))) && (
        <div className="goal-progress">
          <progress aria-label="Completed milestones" value={done} max={goal.steps.length} />
          <small>
            {done} of {goal.steps.length}
          </small>
        </div>
      )}
      <ul>
        {goal.steps.map((s, i) => (
          <li key={s.label}>
            {tracker.test(s.label) ? (
              <div className="goal-auto">
                {s.done ? (
                  <VerifiedOutlinedIcon aria-label="Verified" />
                ) : goal.state === 'active' ? (
                  <ScheduleIcon aria-label="Pending" />
                ) : null}
                <div>
                  {s.label}
                  <small>{s.detail}</small>
                </div>
              </div>
            ) : (
              <Form.Check
                checked={s.done}
                disabled={busy || goal.state !== 'active'}
                onChange={() => void save(goal.state, i)}
                id={'step-' + goal.id + '-' + i}
                label={s.label}
              />
            )}
          </li>
        ))}
      </ul>
      {situation ? (
        <SituationDetails timeZone={timeZone} situation={situation} busy={busy} onChange={onChange} />
      ) : (
        <ItemLinks ids={goal.matches} />
      )}
      {removing ? (
        <div role="group" aria-label="Delete goal">
          <p>Delete this goal and stop tracking its steps? Existing tasks stay in place.</p>
          <div className="insight-actions">
            <button disabled={busy} onClick={() => setRemoving(false)}>
              Cancel
            </button>
            <button disabled={busy} onClick={() => void onChange({ action: 'delete_goal', id: goal.id })}>
              Delete goal
            </button>
          </div>
        </div>
      ) : (
        <div className="insight-actions">
          {canDelegate && goal.state === 'active' && <Link to={'/activity/new?' + delegate}>Delegate goal</Link>}
          <button disabled={busy} onClick={edit}>
            Edit
          </button>
          {goal.state !== 'completed' && (
            <button disabled={busy} onClick={() => void save(goal.state === 'active' ? 'paused' : 'active')}>
              {goal.state === 'active' ? 'Pause' : 'Resume'}
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => void save(goal.state === 'completed' ? 'active' : 'completed')}
          >
            {goal.state === 'completed' ? 'Reopen' : 'Mark complete'}
          </button>
          <button disabled={busy} onClick={() => setRemoving(true)}>
            Delete
          </button>
        </div>
      )}
    </article>
  );
}

function Learning({ data, onChange, busy, prefs, settings, voiceAvailable }: Readonly<Props>) {
  const prefix = useId();
  const feedback = prefs.personalize;
  const journal =
    feedback &&
    prefs.reflectOnFeedback &&
    prefs.sources.includes('identity') &&
    prefs.sources.includes('learned');
  const choices: [keyof InsightLearning, string, string, boolean][] = [
    [
      'smartCatchUp',
      'Group updates',
      'Combine eligible alerts and skip items reviewed on another device.',
      true,
    ],
    [
      'rememberFeedback',
      'Remember feedback',
      feedback
        ? 'Use recent feedback for up to seven days, even after an update expires.'
        : 'Enable personalization in Settings first.',
      feedback,
    ],
    [
      'backgroundInvestigations',
      'Background investigations',
      prefs.investigate
        ? 'Check selected evidence and automated milestones. Public npm checks send the package name and version to npm. No changes are made.'
        : 'Allow investigations in Settings first.',
      prefs.investigate,
    ],
    [
      'reviewBehavior',
      'Review my feedback',
      journal
        ? 'Look for repeated feedback in eligible identity reflections.'
        : 'Enable learned memory, Adaptive Identity, personalization and feedback reflections first.',
      !!journal,
    ],
  ];
  return (
    <section className="insight-panel goal-settings">
      <h2>Across your account</h2>
      {choices.map(([key, title, description, allowed]) => (
        <div key={key} className="goal-switch">
          <div>
            <label htmlFor={prefix + key}>{title}</label>
            <small id={prefix + key + '-desc'}>{description}</small>
          </div>
          <Form.Check
            type="switch"
            id={prefix + key}
            aria-describedby={prefix + key + '-desc'}
            disabled={busy || (!allowed && !data[key])}
            checked={data[key]}
            onChange={() => void onChange({ action: 'settings', [key]: !data[key] })}
          />
        </div>
      ))}
      {data.investigationLimit !== undefined && data.backgroundInvestigations && (
        <label className="goal-limit">
          <span>
            GitHub comparison limit
            <small>
              Extra comparisons with passing checks across your account in 24 hours. Zero stops comparisons.
              Milestone checks continue.
            </small>
          </span>
          <select
            value={data.investigationLimit}
            disabled={busy}
            onChange={(e) =>
              void onChange({ action: 'settings', investigationLimit: Number(e.target.value) })
            }
          >
            {Array.from({ length: 13 }, (_, i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
      )}
      <SpokenSettings data={data} available={voiceAvailable} prefs={prefs} busy={busy} change={onChange} />
      <button disabled={busy} onClick={() => settings()}>
        Manage permissions
      </button>
    </section>
  );
}

export default function GoalsView(props: Readonly<Props>) {
  const { data, busy, onChange } = props;
  const timeZone = data.timeZone ?? props.prefs.timeZone;
  const [editing, setEditing] = useState<{ goal?: InsightGoal; revision: number }>();
  const active = data.goals.filter((g) => g.state === 'active').length;
  return (
    <div className="goal-layout">
      <div className="goal-main">
        <div className="goal-heading">
          <div>
            <h2>Goals</h2>
            <small className="insight-muted">{active} active · This destination only</small>
          </div>
          <button
            className="insight-primary"
            disabled={busy || !!editing || data.goals.length >= 12}
            onClick={() => setEditing({ revision: data.revision })}
          >
            <AddIcon fontSize="small" />
            New goal
          </button>
        </div>
        {!editing && data.contextualPlanning && (
          <PlanningAssistant
            key={JSON.stringify([
              props.scope?.projectId,
              props.scope?.assistantId,
              data.revision,
              timeZone,
              // External milestones can finish without a settings revision.
              data.goals.map((goal) => [goal.id, goal.steps.map((step) => step.done)]),
            ])}
            data={data}
            scope={props.scope ?? {}}
            zone={timeZone}
          />
        )}
        {editing && (
          <GoalEditor
            {...editing}
            horizon={data.spokenBriefings !== undefined}
            timeZone={timeZone}
            planning={!!props.prefs.reliability?.planning}
            onChange={onChange}
            close={() => setEditing(undefined)}
            busy={busy}
          />
        )}
        {!data.goals.length && !editing && (
          <div className="insight-empty">
            <FlagOutlinedIcon />
            <h3>What are you working toward?</h3>
            <p>
              Break a goal into steps. GAIA can connect relevant updates and verify a release as it
              progresses.
            </p>
          </div>
        )}
        {data.goals
          .filter((g) => g.id !== editing?.goal?.id)
          .map((goal) => (
            <GoalCard
              canDelegate={props.canDelegate}
              key={goal.id}
              timeZone={timeZone}
              goal={goal}
              situation={data.situations?.find((s) => s.id === goal.id)}
              edit={() => setEditing({ goal, revision: data.revision })}
              busy={busy || !!editing}
              onChange={onChange}
            />
          ))}
        {data.smartCatchUp && (
          <section className="insight-panel">
            <h2>Catch up</h2>
            {!data.groups.length && <p className="insight-muted">No new updates need your attention.</p>}
            {data.groups.map((group) => (
              <div key={group.title} className="goal-group">
                <strong>{group.title}</strong>
                <p>{group.summary}</p>
                <ItemLinks ids={group.itemIds} />
              </div>
            ))}
          </section>
        )}
      </div>
      <div className="goal-side">
        {data.workSchedule && (
          <PlanningHours
            hours={data.workSchedule}
            zone={timeZone}
            canEditZone={data.timeZone !== undefined}
            revision={data.revision}
            busy={busy || !!editing}
            planning={!!props.prefs.reliability?.planning}
            save={onChange}
          />
        )}
        <Learning {...props} busy={busy || !!editing} />
        {data.evaluation && <FeedbackReview report={data.evaluation} />}
        {data.suggestions?.map((s) => (
          <section className="insight-panel" key={s.id}>
            <h3>
              {s.question
                ? 'Check my understanding'
                : s.effect
                  ? 'Delivery suggestion'
                  : 'Ranking suggestion'}
            </h3>
            {s.evidence && <small>{s.evidence}</small>}
            <p>{s.text}</p>
            <div className="insight-actions">
              {s.effect === 'channels' ? (
                <button disabled={busy || !!editing} onClick={() => props.settings('channels')}>
                  Review delivery settings
                </button>
              ) : (
                <button
                  disabled={busy || !!editing}
                  onClick={() => void onChange({ action: 'accept_suggestion', id: s.id })}
                >
                  {s.effect === 'briefing'
                    ? s.undo
                      ? 'Restore timing'
                      : 'Use briefing'
                    : s.undo
                      ? 'Restore ranking'
                      : 'Accept'}
                </button>
              )}
              {!s.undo && (
                <button
                  disabled={busy || !!editing}
                  onClick={() => void onChange({ action: 'dismiss_suggestion', id: s.id })}
                >
                  Dismiss
                </button>
              )}
            </div>
          </section>
        ))}
        {(data.rememberFeedback ||
          data.reviewBehavior ||
          props.prefs.reliability?.learnOutcomes ||
          props.prefs.reliability?.learnBehavior) && (
          <section className="insight-panel">
            <h2>What GAIA learned here</h2>
            {data.reflections.map((text) => (
              <p key={text}>{text}</p>
            ))}
            {data.signals.length === 0 && !data.reflections.length && (
              <p className="insight-muted">Eligible feedback appears here after you review an insight.</p>
            )}
            {data.signals.map((signal) => (
              <div key={signal.id} className="goal-signal">
                <div>
                  <strong>{describe(signal.kind).replace(/^./, (first) => first.toUpperCase())}</strong>
                  {' · '}
                  {actions[signal.reason] ?? describe(signal.reason)}
                  <small>Until {new Date(signal.expiresAt).toLocaleString()}</small>
                </div>
                <button
                  aria-label={
                    'Forget ' +
                    describe(signal.kind) +
                    ' feedback from this list, ' +
                    (actions[signal.reason] ?? describe(signal.reason))
                  }
                  disabled={busy || !!editing}
                  onClick={() => void onChange({ action: 'reset', id: signal.id })}
                >
                  Forget
                </button>
              </div>
            ))}
            {data.signals.length > 0 && (
              <button disabled={busy || !!editing} onClick={() => void onChange({ action: 'reset' })}>
                Reset feedback here
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
