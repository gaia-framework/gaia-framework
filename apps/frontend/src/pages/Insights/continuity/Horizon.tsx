import { useId } from 'react';
import { Form } from 'react-bootstrap';
import type { InsightContinuity, InsightContinuityChange } from '@gaia-framework/browser-sdk';
import { zoneKey } from '../timeZones';
import './Horizon.css';

type Outlook = NonNullable<NonNullable<InsightContinuity['situations']>[number]['outlook']>;
const names = { on_track: 'On track', at_risk: 'At risk', behind: 'Behind', uncertain: 'Needs review' };
function dateTime(value: string, timeZone: string) {
  if (!zoneKey(timeZone)) return value + ' (UTC)';
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  });
}
export function Forecast({ plan, timeZone }: Readonly<{ plan: Outlook; timeZone: string }>) {
  return (
    <section className="goal-forecast" aria-label="Goal forecast">
      <div className="situation-status">
        <strong>{names[plan.status]}</strong>
        {plan.targetAt && <small>Target · {dateTime(plan.targetAt, timeZone)}</small>}
      </div>
      <p>{plan.summary}</p>
      <small>{plan.next}</small>
      {!!plan.milestones.length && (
        <details>
          <summary>Estimated schedule</summary>
          <ol>
            {plan.milestones.map((m) => (
              <li key={m.label}>
                <strong>{m.label}</strong> · {m.minutes} min
                <small>
                  {m.startAt && m.finishAt
                    ? dateTime(m.startAt, timeZone) + ' – ' + dateTime(m.finishAt, timeZone)
                    : 'No time assigned'}
                </small>
              </li>
            ))}
          </ol>
        </details>
      )}
      <details>
        <summary>Evidence and assumptions</summary>
        <strong>What GAIA found</strong>
        {plan.facts.map((fact, i) => (
          <p key={i + fact}>{fact}</p>
        ))}
        {!!plan.risks.length && (
          <>
            <strong>What could change</strong>
            {plan.risks.map((risk) => (
              <p key={risk}>{risk}</p>
            ))}
          </>
        )}
        {!!plan.evidenceIds.length && <small>Review the sources under Linked updates.</small>}
      </details>
    </section>
  );
}

export function FeedbackReview({ report }: { report: NonNullable<InsightContinuity['evaluation']> }) {
  return (
    <section className="insight-panel goal-review">
      <h3>How useful were your insights?</h3>
      <small>Last {report.days} days · This destination</small>
      {report.rated > 0 ? (
        <p>
          <strong>
            {report.helpful} of {report.rated}
          </strong>{' '}
          reports marked useful
        </p>
      ) : (
        <p>No recent ratings yet.</p>
      )}
      <p>{report.summary}</p>
      <details>
        <summary>Review feedback</summary>
        <dl>
          {Object.entries({
            Incorrect: report.inaccurate,
            'Poor timing': report.mistimed,
            'Reported missed': report.missed,
            'Dismissed separately': report.dismissed,
          }).map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <small>
          Previous {report.days} days ·{' '}
          {report.previousRated
            ? report.previousHelpful + ' of ' + report.previousRated + ' useful'
            : 'No ratings'}
          . Only retained feedback counts. Silence is never a rating.
        </small>
        <p>{report.advice}</p>
      </details>
    </section>
  );
}
export function SpokenSettings({
  data,
  voice,
  busy,
  change,
}: {
  data: InsightContinuity;
  voice: boolean;
  busy: boolean;
  change: (action: InsightContinuityChange) => Promise<boolean>;
}) {
  const id = useId();
  if (data.spokenBriefings === undefined) return null;
  return (
    <>
      <div className="goal-switch">
        <div>
          <label htmlFor={id}>Spoken briefings</label>
          <small id={id + '-note'}>
            {voice
              ? 'Ask before reading personal updates in an active voice call. Fresh chats are excluded.'
              : 'Enable voice offers in delivery settings first.'}
          </small>
        </div>
        <Form.Check
          id={id}
          type="switch"
          aria-describedby={id + '-note'}
          disabled={busy || !voice}
          checked={data.spokenBriefings}
          onChange={() => void change({ action: 'settings', spokenBriefings: !data.spokenBriefings })}
        />
      </div>
      {data.spokenBriefings && (
        <label className="goal-limit">
          Briefing length
          <select
            value={data.briefingLength ?? 'brief'}
            disabled={busy}
            onChange={(e) =>
              void change({
                action: 'settings',
                briefingLength: e.target.value === 'detailed' ? 'detailed' : 'brief',
              })
            }
          >
            <option value="brief">Brief · up to 3</option>
            <option value="detailed">Detailed · up to 5</option>
          </select>
        </label>
      )}
    </>
  );
}
