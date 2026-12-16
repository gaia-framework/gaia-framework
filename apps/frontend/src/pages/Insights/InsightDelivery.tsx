import type { InsightPreferences, InsightStatus } from '@gaia-framework/browser-sdk';
import { Form } from 'react-bootstrap';

type Channel = 'toast' | 'push' | 'voice';
type Props = {
  draft: InsightPreferences;
  initial: InsightPreferences;
  status: InsightStatus;
  sourceCount: number;
  patch: (changes: Partial<InsightPreferences>) => void;
};

const channels: Array<[Channel, string, string]> = [
  ['toast', 'In-app alerts', 'Show a brief alert while GAIA is open.'],
  [
    'push',
    'Push notifications',
    'Turn on notifications for this device in GAIA settings and allow them in your system.',
  ],
  ['voice', 'Voice offers', 'Offer an urgent commitment during a pause in a supported personal call.'],
];

function available(key: Channel, status: InsightStatus) {
  return status.available && (key === 'voice' ? status.voiceEnabled : status.notificationsEnabled) !== false;
}

function explanation(draft: InsightPreferences, status: InsightStatus, sourceCount: number) {
  if (!status.available || (status.serverShadow ?? status.shadow))
    return 'The server is not delivering updates.';
  if (draft.paused) return 'Checks and alerts are paused. Your choices are kept.';
  if (draft.shadow) return 'Preview only keeps these choices for when you resume delivery.';
  if (Date.parse(draft.focusUntil ?? '') > Date.now())
    return 'Alerts are paused while you focus. Inbox updates continue.';
  if (!sourceCount || !draft.categories.length) return 'Select a source and a topic to receive updates.';
  if (!draft.dailyLimit) return 'Inbox only. A daily limit of zero stops all interruptions.';
  const notify = available('toast', status) && (draft.toast || draft.push);
  if (draft.level === 'minimal') {
    if (!notify) return 'Inbox only. Briefings need in-app alerts or push notifications.';
    if (!draft.briefingTime) return 'Inbox only. Choose a daily briefing time to get an alert.';
    return 'Only a scheduled briefing can interrupt you. Voice offers are off at this level.';
  }
  if (!notify && !(available('voice', status) && draft.voice)) return 'Inbox only. No interruptions.';
  if (draft.reliability?.alertProjects.length)
    return 'Personal and selected projects can alert you. Voice stays Personal.';
  return 'Only Personal updates can interrupt you. Project and assistant updates stay in their own inboxes.';
}

export function InsightDelivery({ initial, draft, status, patch, sourceCount }: Readonly<Props>) {
  const selected = channels.some(([key]) => draft[key]);
  return (
    <fieldset className="insight-panel" data-section="channels" tabIndex={-1}>
      <legend>How GAIA reaches you</legend>
      <a href="/activity?section=briefing">Manage assignment alerts and learning</a>
      <div className="insight-delivery-summary">
        <span role="status">{explanation(draft, status, sourceCount)}</span>
        {selected && (
          <button type="button" onClick={() => patch({ toast: false, push: false, voice: false })}>
            Use inbox only
          </button>
        )}
      </div>
      <div className="insight-options">
        {channels.map(([key, title, description]) => {
          const canUse = available(key, status);
          return (
            <Form.Check
              type="switch"
              id={'insight-' + key}
              key={key}
              checked={draft[key]}
              disabled={!canUse && !initial[key]}
              onChange={() => patch({ [key]: !draft[key] })}
              label={
                <>
                  <strong>{title}</strong>
                  <small>{canUse ? description : 'Unavailable on this server.'}</small>
                </>
              }
            />
          );
        })}
      </div>
      <p className="insight-muted">Alerts use generic text. Open Insights to see the details.</p>
    </fieldset>
  );
}

export function ScheduleHint({ draft }: Readonly<{ draft: InsightPreferences }>) {
  const { quietStart, quietEnd, briefingTime } = draft;
  const overlaps =
    briefingTime &&
    (quietStart < quietEnd
      ? briefingTime >= quietStart && briefingTime < quietEnd
      : quietStart > quietEnd && (briefingTime >= quietStart || briefingTime < quietEnd));
  return (
    <>
      <small>Set the same start and end to turn off quiet hours.</small>
      {overlaps && (
        <p role="status">
          Your briefing starts during quiet hours and may be skipped. Choose a time outside that window.
        </p>
      )}
      {draft.level === 'custom' && (
        <p>
          Custom uses your selected topics and sends time-sensitive alerts only, plus any scheduled briefing.
        </p>
      )}
    </>
  );
}
