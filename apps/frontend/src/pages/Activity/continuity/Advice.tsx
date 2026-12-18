import { useEffect, useRef, useState } from 'react';
import type { ActivityDestination, OutcomeAdvice } from '@gaia-framework/browser-sdk';
import { Link } from 'react-router-dom';
import { useServices } from '../../../hooks/useServices';
import type { Act } from './Planner';

export type AdviceContext = ActivityDestination & { revision: number };

type Props = {
  context: AdviceContext;
  act: Act;
} & ({ routineId: string } | { steps: string[]; planId: string; add: (check: string) => void });

function commitPin(line: string, repo: string) {
  const [kind, target, first, second, third] = line.split(' ');
  if (kind === 'merged' && target?.split('#')[0] === repo) return third;
  if (target !== repo) return;
  switch (kind) {
    case 'sync':
    case 'build':
    case 'dependency':
      return first;
    case 'published':
      return second;
    case 'provenance':
      return third;
  }
}

function safeCheck(check: string, steps: string[]) {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(check) || check.length > 240 || steps.length >= 16) return false;
  const match = /^build ([\w-]{1,100}\/[\w][\w.-]{0,99}) ([a-f0-9]{40}) \S+(?: \S+)*$/.exec(check);
  if (!match) return false;
  const lines = steps.map((line) => line.replace(/^after (?:none|[\d,]+): /, ''));
  const pins = new Set(lines.map((line) => commitPin(line, match[1])).filter(Boolean));
  return pins.size === 1 && pins.has(match[2]) && !lines.includes(check);
}

export function Advice(props: Props) {
  const { activityService } = useServices();
  const request = useRef<AbortController | undefined>(undefined);
  const [result, setResult] = useState<OutcomeAdvice>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  async function review() {
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(false);
    try {
      const target = 'routineId' in props
        ? { routineId: props.routineId }
        : { steps: props.steps, planId: props.planId };
      const outcome = await activityService.getDelegationAdvice(
        { ...props.context, ...target },
        { signal: controller.signal },
      );
      if (outcome.revision !== props.context.revision) throw new Error('Activity changed');
      if (!controller.signal.aborted) setResult(outcome);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const advice = result?.advice;
  const check = advice?.check;
  return (
    <div className="activity-advice">
      {!result && (
        <button type="button" disabled={pending} onClick={() => void review()}>
          {pending ? 'Checking past outcomes…' : 'Review past outcomes'}
        </button>
      )}
      {error && <p role="alert">Couldn’t compare these steps. Refresh Activity to check for changes.</p>}
      {result && !advice && <small role="status">No consistent pattern found in similar assignments yet.</small>}
      {advice && (
        <section aria-label="Based on previous assignments">
          <strong>{advice.title}</strong>
          <p>{advice.detail}</p>
          {check && (
            <p>
              <code>{check}</code>
            </p>
          )}
          <details>
            <summary>Supporting assignments</summary>
            <ul>
              {advice.examples.map((example) => (
                <li key={example.assignmentId}>
                  <Link to={'/activity/' + example.assignmentId} target="_blank" rel="noopener noreferrer">
                    {example.title}
                    <span className="visually-hidden"> (opens in a new tab)</span>
                  </Link>
                </li>
              ))}
            </ul>
          </details>
          <div className="briefing-actions">
            {'steps' in props && check && safeCheck(check, props.steps) && (
              <button type="button" onClick={() => props.add(check)}>
                Add check to draft
              </button>
            )}
            <button
              type="button"
              onClick={() => void props.act({ action: 'dismissAdvice', adviceId: advice.id })}
            >
              Dismiss
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
