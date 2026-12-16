import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ActivityPlan, ActivityAction, OngoingObjective } from '@gaia-framework/browser-sdk';

export type Act = (action: ActivityAction) => Promise<boolean>;
const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

export function Planner({ act }: { act: Act }) {
  const [objective, setObjective] = useState('');
  const [steps, setSteps] = useState('');
  const [ongoing, setOngoing] = useState(false);
  const [target, setTarget] = useState('');
  const milestones = lines(steps);
  const limit = ongoing ? 50 : 16;
  return (
    <form
      className="activity-card"
      onSubmit={(e) => {
        e.preventDefault();
        if (ongoing)
          void act({
            action: 'objective',
            title: objective,
            milestones,
            targetAt: target ? new Date(target).toISOString() : undefined,
          }).then((ok) => {
            if (ok) {
              setObjective('');
              setSteps('');
              setTarget('');
            }
          });
        else void act({ action: 'plan', objective, milestones: milestones.length ? milestones : undefined });
      }}
    >
      <h2>Plan next steps</h2>
      <p>Preview a one-time plan or save a longer objective. You choose when to start each assignment.</p>
      <label>
        What would you like to accomplish?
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
        Track across multiple assignments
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
      {new Set(milestones).size !== milestones.length && (
        <small role="alert">Give each milestone a distinct name.</small>
      )}
      <small>
        {milestones.length} of {limit} · One step per line, up to 300 characters each. Plain text needs your
        confirmation.
      </small>
      {ongoing && (
        <label>
          Target in your local time (optional)
          <input type="datetime-local" value={target} onChange={(e) => setTarget(e.target.value)} />
        </label>
      )}
      <button
        type="submit"
        className="activity-primary"
        disabled={
          !objective.trim() ||
          (ongoing && (objective.length > 200 || !milestones.length)) ||
          new Set(milestones).size !== milestones.length ||
          milestones.length > limit ||
          milestones.some((m) => m.length > 300)
        }
      >
        {ongoing ? 'Save objective' : 'Preview plan'}
      </button>
    </form>
  );
}

export function Preview({ plan, act }: { plan: ActivityPlan; act: Act }) {
  const [title, setTitle] = useState(plan.title);
  const [text, setText] = useState(plan.steps.join('\n'));
  const steps = lines(text);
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
        Plan title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </label>
      <label>
        Steps
        <textarea
          rows={Math.min(12, steps.length + 2)}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {new Set(steps).size !== steps.length && <small role="alert">Give each step a distinct name.</small>}
      <small>
        {steps.length} of 16 · Each line can contain up to 300 characters. You’ll review sources and
        permissions before starting.
      </small>
      <div className="briefing-actions">
        <button
          className="activity-primary"
          disabled={
            !title.trim() ||
            new Set(steps).size !== steps.length ||
            !steps.length ||
            steps.length > 16 ||
            steps.some((s) => s.length > 300)
          }
          onClick={() => void act({ action: 'propose', planId: plan.id, title, steps })}
        >
          Continue to approval
        </button>
        <button onClick={() => void act({ action: 'discard', planId: plan.id })}>Discard draft</button>
      </div>
    </section>
  );
}

export function Objective({ goal, act }: { goal: OngoingObjective; act: Act }) {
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
              ? 'Confirm this milestone is done?'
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
