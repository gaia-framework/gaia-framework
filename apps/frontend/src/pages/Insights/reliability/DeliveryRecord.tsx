import { useState } from 'react';
import NotificationsOutlined from '@mui/icons-material/NotificationsOutlined';
import DoneAllOutlined from '@mui/icons-material/DoneAllOutlined';
import NotificationImportantOutlined from '@mui/icons-material/NotificationImportantOutlined';
import type { Insight, InsightOutcome, InsightReaction } from '@gaia-framework/browser-sdk';

const stages: Record<string, string> = {
  detected: 'In inbox',
  verified: 'Source checked',
  protected: 'Deadline protected',
  unprotected: 'Protection removed',
  created: 'Notification created',
  accepted: 'Push accepted by provider',
  received: 'Received by a client',
  failed: 'Push failed',
  unavailable: 'No push device available',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
  suppressed: 'Push withheld',
  voice_offered: 'Offered in a call',
  scheduled: 'Reminder scheduled',
  pending: 'Preparing reminder',
  uncertain: 'Review scheduled tasks',
  completed: 'Reminder completed',
};
const ratings: Record<InsightOutcome, string> = {
  useful: 'Helpful',
  bad_timing: 'Bad timing',
  prefer_push: 'Prefer push',
  prefer_voice: 'Prefer voice',
  accurate: 'Accurate',
  incorrect: 'Incorrect',
  already_done: 'Already handled',
  missed: 'Needed attention sooner',
};
type Props = {
  item: Insight;
  learning?: boolean;
  disabled: boolean;
  respond: (action: Exclude<InsightReaction['action'], 'received'>) => void;
};
export default function DeliveryRecord({ item, learning, disabled, respond }: Readonly<Props>) {
  const [review, setReview] = useState(false);
  const d = item.delivery;
  if (!d) return null;
  const active = item.state === 'active' && !item.historical;
  const canProtect = !d.protected && d.canProtect && !d.acknowledged;
  const canAcknowledge = !d.acknowledged && (d.attempts > 0 || d.protected || item.priority === 'critical');
  const showControls = d.protected || canProtect || canAcknowledge || d.acknowledged;
  const stage = stages[d.stage] ?? d.stage.replaceAll('_', ' ');
  // Rechecking evidence can advance its timestamp past earlier user actions.
  const timeline = [...d.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return (
    <>
      {item.planningNote && (
        <section className="insight-investigation">
          <strong>Time before the deadline</strong>
          <div>{item.planningNote}</div>
        </section>
      )}
      <details className="insight-evidence">
        <summary>
          <NotificationsOutlined fontSize="small" />
          <span>
            Delivery{' '}
            <span className="insight-muted">
              · {stage}
              {d.attempts > 0 ? ' · ' + d.attempts + (d.attempts === 1 ? ' attempt' : ' attempts') : ''}
            </span>
          </span>
        </summary>
        <ol className="delivery-log" aria-label="Delivery history">
          {timeline.map((event, i) => (
            <li key={event.stage + event.at + i}>
              {event.detail}
              <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
            </li>
          ))}
        </ol>
      </details>
      {active && (showControls || learning) && (
        <fieldset disabled={disabled} className="alert-protection">
          <legend className="visually-hidden">Alert options and feedback</legend>
          {showControls && (
            <div className="insight-actions">
              {d.protected && <button onClick={() => respond('unprotect')}>Remove protection</button>}
              {canProtect && (
                <button aria-expanded={review} onClick={() => setReview(!review)}>
                  <NotificationImportantOutlined fontSize="small" />
                  Always remind me
                </button>
              )}
              {d.acknowledged && (
                <span role="status">
                  <DoneAllOutlined fontSize="small" /> Acknowledged across devices
                </span>
              )}
              {canAcknowledge && <button onClick={() => respond('acknowledge')}>Acknowledge</button>}
            </div>
          )}
          {review && canProtect && (
            <section className="insight-review">
              <strong>Protect this deadline?</strong>
              <p>
                GAIA can alert you in the final 30 minutes even if you’ve already read this. Your alert limits
                and quiet hours settings still apply. This won’t create a scheduled task.
              </p>
              <div className="insight-actions">
                <button onClick={() => setReview(false)}>Cancel</button>
                <button className="insight-primary" onClick={() => respond('protect')}>
                  Protect deadline
                </button>
              </div>
            </section>
          )}
          {learning && (
            <label className="alert-rating">
              {"Your feedback"}
              <select
                value={d.outcome ?? ''}
                onChange={(e) =>
                  respond((e.target.value || 'clear_outcome') as InsightOutcome | 'clear_outcome')
                }
              >
                <option value="">{d.outcome ? 'Clear rating' : 'Rate this update'}</option>
                {Object.entries(ratings).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      )}
    </>
  );
}
