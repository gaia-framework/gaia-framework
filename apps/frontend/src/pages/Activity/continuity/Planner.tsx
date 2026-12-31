import { Advice, type AdviceContext } from './Advice';
import { useEffect, useMemo, useState } from 'react';
import { deviceZone, targetInstant } from '../../Insights/timeZones';
import { Link } from 'react-router-dom';
import type { ActivityPlan, ActivityAction, OngoingObjective } from '@gaia-framework/browser-sdk';

export type Act = (action: ActivityAction) => Promise<boolean>;
const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

function lineIssue(steps: string[], limit: number, name: 'milestone' | 'step') {
  if (steps.length > limit) return 'Use at most ' + limit + ' ' + name + 's.';
  const tooLong = steps.findIndex((line) => line.length > 300);
  if (tooLong !== -1) return 'Shorten ' + name + ' ' + (tooLong + 1) + ' to 300 characters or fewer.';
  if (new Set(steps).size !== steps.length) return 'Give each ' + name + ' a distinct name.';
}

type Links = { id: string; title: string }[];
function Planner({ act, onDirty, links }: Readonly<{ links?: Links; act: Act; onDirty: (value: boolean) => void }>) {
  const [objective, setObjective] = useState('');
  const [steps, setSteps] = useState('');
  const [ongoing, setOngoing] = useState(false);
  const [target, setTarget] = useState('');
  const [linked, setLinked] = useState('');
  const dirty = !!(objective || steps || target || linked);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const zone = deviceZone();
  const instant = useMemo(() => targetInstant(target, zone), [target, zone]);
  const invalidTime = ongoing && !!target && (instant === undefined || instant <= Date.now());
  const milestones = lines(steps);
  const limit = ongoing ? 50 : 16;
  const issue = ongoing && objective.length > 200
    ? 'Shorten the objective to 200 characters or fewer.'
    : lineIssue(milestones, limit, 'milestone');
  const cannotSubmit = !objective.trim() || invalidTime || !!issue || (ongoing && !milestones.length);
  return (
    <form
      className="activity-card"
      onSubmit={(e) => {
        e.preventDefault();
        if (cannotSubmit) return;
        const action: ActivityAction = ongoing
          ? {
              action: 'objective',
              title: objective,
              insightGoalId: linked || undefined,
              milestones,
              targetAt: instant === undefined ? undefined : new Date(instant).toISOString(),
            }
          : { action: 'plan', objective, milestones: milestones.length ? milestones : undefined };
        void act(action).then((ok) => {
          if (!ok) return;
          setObjective('');
          setSteps('');
          setTarget('');
          setLinked('');
        });
      }}
    >
      <h2>Plan next steps</h2>
      <p>Preview a one-time plan or save a longer objective. You choose when to start each assignment.</p>
      <label>
        {"What would you like to accomplish?"}
        <input
          value={objective}
          required
          onChange={(e) => setObjective(e.target.value)}
          maxLength={ongoing ? 200 : 500}
          placeholder="Prepare the next release"
        />
      </label>
      <label className="briefing-check">
        <input type="checkbox" checked={ongoing} onChange={(e) => setOngoing(e.target.checked)} />
        {"Track across multiple assignments"}
      </label>
      <label>
        Milestones {ongoing ? '' : '(optional)'}
        <textarea
          rows={3}
          required={ongoing}
          value={steps}
          onChange={(e) => setSteps(e.target.value)}
          placeholder={ongoing ? 'One milestone per line' : 'Leave blank for a suggested outline'}
        />
      </label>
      {ongoing && !!(links?.length || linked) && (
        <label>
          {"Link an Insights goal (optional)"}
          <select value={linked} onChange={(e) => setLinked(e.target.value)}>
            <option value="">No linked goal</option>
            {links?.map((g) => (
              <option value={g.id} key={g.id}>
                {g.title}
              </option>
            ))}
          </select>
          <small>If this goal changes, GAIA pauses work for your review.</small>
        </label>
      )}
      {issue && <small role="alert">{issue}</small>}
      <small>
        {milestones.length} of {limit} · One step per line, up to 300 characters each. Plain text needs your
        confirmation.
      </small>
      {ongoing && (
        <label>
          Target in your local time (optional) · {zone}
          <input
            type="datetime-local"
            value={target}
            aria-invalid={invalidTime}
            onChange={(e) => setTarget(e.target.value)}
          />
          {invalidTime && (
            <small role="alert">Choose a future time that occurs exactly once in {zone}.</small>
          )}
        </label>
      )}
      <button
        type="submit"
        className="activity-primary"
        disabled={cannotSubmit}
      >
        {ongoing ? 'Save objective' : 'Preview plan'}
      </button>
    </form>
  );
}

export type PlanEdits = { id: string; title: string; text: string };

export function Preview({
  context,
  plan,
  act,
  edits,
  onChange,
}: Readonly<{
  context?: AdviceContext;
  plan?: ActivityPlan;
  act: Act;
  edits?: PlanEdits;
  onChange: (value?: PlanEdits) => void;
}>) {
  if (edits && edits.id !== plan?.id) {
    return (
      <section className="activity-card">
        <h2>Unsaved edits</h2>
        <p role="alert">
          The original draft changed or was removed. Copy your edits before continuing. They won’t be applied
          to a different plan.
        </p>
        <label>
          {"Your edited outline"}
          <textarea
            readOnly
            value={edits.title + '\n' + edits.text}
            rows={5}
            onFocus={(e) => e.target.select()}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            if (window.confirm('Discard your unsaved edits?')) onChange();
          }}
        >
          {plan ? 'Discard edits and show current draft' : 'Discard edits'}
        </button>
      </section>
    );
  }
  if (!plan) return null;
  const title = edits?.title ?? plan.title;
  const original = plan.steps.join('\n');
  const text = edits?.text ?? original;
  const edit = (title: string, text: string) => {
    onChange(title === plan.title && text === original ? undefined : { id: plan.id, title, text });
  };
  const steps = lines(text);
  const issue = lineIssue(steps, 16, 'step');
  return (
    <section className="activity-card">
      <span className="activity-type">
        Draft ·{' '}
        {
          { track: 'Track only', prepare: 'Private preparation', review: 'Review each change' }[
            plan.permission
          ]
        }{' '}
        · Nothing is running
      </span>
      <h2>Review the outline</h2>
      {plan.explanation.map((message) => (
        <p key={message}>{message}</p>
      ))}
      {plan.sourceId && <Link to={'/activity/' + plan.sourceId}>Original assignment</Link>}
      {(
        [
          ['Earlier evidence', plan.preserved],
          ['Steps left out', plan.removed],
        ] as const
      ).map(
        ([name, rows]) =>
          rows.length > 0 && (
            <details key={name}>
              <summary>
                {name} ({rows.length})
              </summary>
              <ul>
                {rows.map((row) => (
                  <li key={row}>{row}</li>
                ))}
              </ul>
            </details>
          ),
      )}
      <label>
        {"Plan title"}
        <input value={title} onChange={(e) => edit(e.target.value, text)} maxLength={200} />
      </label>
      <label>
        {"Steps"}
        <textarea
          rows={Math.min(12, steps.length + 2)}
          value={text}
          onChange={(e) => edit(title, e.target.value)}
        />
      </label>
      {issue && <small role="alert">{issue}</small>}
      <small>
        {steps.length} of 16 · Each line can contain up to 300 characters. You’ll review sources and
        permissions before starting.
      </small>
      {context && !issue && steps.length > 0 && (
        <Advice
          key={JSON.stringify([context, plan.id, steps])}
          context={context}
          act={act}
          planId={plan.id}
          steps={steps}
          add={check => edit(title, [...steps, check].join('\n'))}
        />
      )}
      <div className="briefing-actions">
        <button
          className="activity-primary"
          disabled={!title.trim() || !steps.length || !!issue}
          onClick={() => void act({ action: 'propose', planId: plan.id, title, steps })}
        >
          Continue to approval
        </button>
        <button
          type="button"
          onClick={() => {
            if (!edits || window.confirm('Discard the draft and your unsaved edits?'))
              void act({ action: 'discard', planId: plan.id });
          }}
        >
          Discard draft
        </button>
      </div>
    </section>
  );
}

export function Objectives({
  goals,
  links,
  act,
  onDirty,
}: Readonly<{
  goals: OngoingObjective[];
  links?: Links;
  act: Act;
  onDirty: (value: boolean) => void;
}>) {
  const finished = goals.filter((goal) => goal.status === 'completed');
  const renderGoal = (goal: OngoingObjective) => (
    // A refresh can move the next milestone while a confirmation is open.
    <Objective key={[goal.id, goal.status, goal.completed].join('/')} goal={goal} act={act} />
  );
  return (
    <div>
      {goals.filter((goal) => goal.status !== 'completed').map(renderGoal)}
      <Planner links={links} act={act} onDirty={onDirty} />
      {!!finished.length && (
        <details>
          <summary>Completed objectives ({finished.length})</summary>
          {finished.map(renderGoal)}
        </details>
      )}
    </div>
  );
}

function Objective({ goal, act }: Readonly<{ goal: OngoingObjective; act: Act }>) {
  const [confirm, setConfirm] = useState<'advance' | 'deleteGoal' | 'finish'>();
  const run = (action: 'pause' | 'resume' | 'advance' | 'deleteGoal' | 'finish') =>
    void act({ action, goalId: goal.id }).then(() => setConfirm(undefined));
  return (
    <article className="activity-card">
      <span className="activity-type">
        {goal.status} · {goal.completed} of {goal.milestones.length}{' '}
        {goal.milestones.length === 1 ? 'milestone' : 'milestones'}
      </span>
      <h2>{goal.title}</h2>
      {goal.insightGoalId && <Link to="/insights">Linked to Insights</Link>}
      <progress value={goal.completed} max={goal.milestones.length} aria-label={goal.title} />
      {goal.targetAt && <small>Target {new Date(goal.targetAt).toLocaleString()}</small>}
      {goal.next && <p>Next · {goal.next}</p>}
      <details>
        <summary>Milestones and assignments</summary>
        <ol>
          {goal.milestones.map((m, i) => (
            <li key={m}>
              {i < goal.completed ? '✓ ' : ''}
              {m}
            </li>
          ))}
        </ol>
        {goal.assignmentIds.map((id, i) => (
          <div key={id}>
            <Link to={'/activity/' + id}>Assignment {i + 1}</Link>
          </div>
        ))}
      </details>
      {confirm ? (
        <>
          <p>
            {confirm === 'advance'
              ? 'Confirm this milestone is done? ' + goal.milestones[goal.completed]
              : confirm === 'finish'
                ? 'Mark every remaining milestone complete?'
                : 'Delete this objective?'}{' '}
            Linked assignments remain unchanged.
          </p>
          <div className="briefing-actions">
            <button onClick={() => run(confirm)}>Confirm</button>
            <button onClick={() => setConfirm(undefined)}>Cancel</button>
          </div>
        </>
      ) : (
        <div className="briefing-actions">
          {goal.status === 'active' && (
            <>
              <button
                className="activity-primary"
                onClick={() => void act({ action: 'plan', goalId: goal.id })}
              >
                Plan next steps
              </button>
              <button onClick={() => setConfirm('advance')}>Complete milestone</button>
            </>
          )}
          {goal.status === 'paused' && <button onClick={() => run('resume')}>Resume objective</button>}
          <details className="briefing-manage">
            <summary>Manage objective</summary>
            <div className="briefing-actions">
              {goal.status === 'active' && (
                <>
                  <button onClick={() => run('pause')}>Pause objective</button>
                  <button onClick={() => setConfirm('finish')}>Finish objective</button>
                </>
              )}
              <button onClick={() => setConfirm('deleteGoal')}>Delete objective</button>
            </div>
          </details>
        </div>
      )}
    </article>
  );
}
