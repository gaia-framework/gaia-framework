import DeliveryRecord from './reliability/DeliveryRecord';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import HistoryOutlined from '@mui/icons-material/HistoryOutlined';
import ScheduleOutlined from '@mui/icons-material/ScheduleOutlined';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import type {
  Insight,
  InsightFeedback,
  InsightPreview,
  InsightResult,
  InsightsClient,
} from '@gaia-framework/browser-sdk';
import ReminderPicker, { type Schedule } from './ReminderPicker';
import InsightDiscussion from './InsightDiscussion';
import { labels } from './InsightSettings';
export type CardOptions = {
  learning?: boolean;
  reminderZone?: string;
};
type Props = CardOptions & {
  canDelegate?: boolean;
  item: Insight;
  api: InsightsClient;
  changed: () => void;
};
const date = (time: string) =>
  new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
const actionName = (action: string) =>
  ({
    draft: 'Prepare a draft',
    investigate: 'Investigate',
    allow_checklist_refresh: 'Allow checklist updates',
    revoke_checklist_refresh: 'Stop checklist updates',
    review_checklist: 'Review checklist',
    delegate_checklist: 'Delegate a checklist',
    allow_report_refresh: 'Allow report updates',
    revoke_report_refresh: 'Stop report updates',
    review_report: 'Review report',
    create_reminder: 'Create reminder',
    create_watcher: 'Create watcher',
    create_workflow_draft: 'Draft workflow',
  })[action] ?? action.replaceAll('_', ' ');
function Evidence({ item }: Readonly<{ item: Insight }>) {
  const { id } = useParams();
  const { search } = useLocation();
  return (
    <details className="insight-evidence">
      <summary>
        <FactCheckOutlined fontSize="small" /> Evidence · {item.evidence.length}
      </summary>
      <ul>
        {item.evidence.map((e, i) => (
          <li key={e.source + e.observedAt + i}>
            <strong>{e.label}</strong> <small>{date(e.observedAt)}</small>
            <p>{e.excerpt}</p>
            {e.conversationId && (
              <Link
                to={
                  '/conversations/' +
                  encodeURIComponent(e.conversationId) +
                  (e.messageId ? '?messageId=' + encodeURIComponent(e.messageId) : '')
                }
              >
                Open source conversation
              </Link>
            )}
            {e.url && /^https:\/\//i.test(e.url) && (
              <a href={e.url} target="_blank" rel="noreferrer">
                Open source
              </a>
            )}
          </li>
        ))}
      </ul>
      <small>
        Verified {date(item.verifiedAt)} · Expires {date(item.expiresAt)}
      </small>
      {item.revisions?.length ? (
        <details className="insight-revisions">
          <summary>Change history</summary>
          <ol className="insight-sources">
            {item.revisions.map((r) => (
              <li key={r.revision}>
                <span>
                  Revision {r.revision} · {r.reason.replaceAll('_', ' ')}
                </span>
                <small>{date(r.at)}</small>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        !id && (
          <Link
            className="insight-open-chat"
            data-insight-detail={item.id}
            to={{ pathname: '/insights/' + encodeURIComponent(item.id), search }}
          >
            View details
          </Link>
        )
      )}
    </details>
  );
}
export default function InsightCard({ item, api, changed, learning, reminderZone, canDelegate }: Readonly<Props>) {
  const [choosing, setChoosing] = useState(false);
  const [discuss, setDiscuss] = useState(false);
  const discussButton = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<InsightPreview>();
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const actionButton = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (preview) reviewTitle.current?.focus();
  }, [preview]);
  function cancelAction() {
    setChoosing(false);
    setPreview(undefined);
    setError('');
    requestAnimationFrame(() => actionButton.current?.focus());
  }
  const [result, setResult] = useState<InsightResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch {
      setError('This item may have changed. Refresh before trying again.');
    } finally {
      setBusy(false);
    }
  }
  const feedback = (action: InsightFeedback['action'], until?: string) =>
    run(async () => {
      await api.feedback(item.id, { revision: item.revision, action, until });
      changed();
    });
  function prepare(action: Insight['actions'][number], schedule?: Schedule) {
    if (!schedule && document.activeElement instanceof HTMLElement)
      actionButton.current = document.activeElement;
    setError('');
    if (action === 'create_reminder' && reminderZone && !schedule) {
      setResult(undefined);
      setChoosing(true);
      return;
    }
    void run(async () => {
      setPreview(undefined);
      setResult(undefined);
      setPreview(await api.preview(item.id, { revision: item.revision, action, ...schedule }));
      setChoosing(false);
    });
  }
  function confirm() {
    if (!preview) return;
    void run(async () => {
      setPreview(undefined);
      const receipt = await api.confirm(item.id, { revision: item.revision, previewId: preview.id });
      setResult(receipt);
      changed();
    });
  }
  const snoozeMinutes = [5, 15, 60].filter(
    (minutes) => Date.parse(item.expiresAt) > Date.now() + minutes * 60000,
  );
  const live = item.state === 'active';
  return (
    <article className="insight-panel" aria-labelledby={'title-' + item.id}>
      <div className="insight-meta">
        <strong>{labels[item.kind] ?? 'Update'}</strong>
        {item.historical && <span>Imported · Inbox only</span>}
        <span>{item.classification}</span>
        {item.priority && item.priority !== 'normal' ? (
          <strong
            className="alert-priority"
            data-priority={item.priority}
            data-high={item.priority === 'critical' || item.priority === 'urgent'}
          >
            {item.priority}
          </strong>
        ) : (
          item.urgent && <strong>Time-sensitive</strong>
        )}
        {live && item.confirmedDueAt ? (
          <time className="insight-deadline" dateTime={item.confirmedDueAt}>
            <ScheduleOutlined /> Due {date(item.confirmedDueAt)}
          </time>
        ) : (
          <time dateTime={item.createdAt}>Added {date(item.createdAt)}</time>
        )}
      </div>
      <h2 id={'title-' + item.id}>{item.title}</h2>
      <p>{item.summary}</p>
      <p className="insight-muted">{item.why}</p>
      {item.investigation && (
        <section className="insight-investigation">
          <strong>Background investigation</strong>
          <div>{item.investigation}</div>
        </section>
      )}
      <Evidence item={item} />
      {canDelegate && item.kind === 'meeting' && item.state === 'active' && item.classification === 'verified' &&
        !item.historical && !item.assistantId && !item.projectId && (
        <Link to={'/activity/new?' + new URLSearchParams({
          appointment: ['appointment', item.id, item.revision, item.expiresAt].join(' '),
        })}>
          Delegate meeting preparation
        </Link>
      )}
      <DeliveryRecord
        item={item}
        learning={learning}
        disabled={busy || discuss || choosing || !!preview}
        respond={(action) =>
          void run(async () => {
            await api.response(item.id, { revision: item.revision, action });
            changed();
          })
        }
      />
      {!!item.activity?.length && (
        <details className="insight-evidence">
          <summary>
            <HistoryOutlined fontSize="small" /> Recent actions · {item.activity.length}
          </summary>
          <ul>
            {item.activity.map((entry, i) => (
              <li key={entry.at + i}>
                <strong>{actionName(entry.action)}</strong> · {entry.status}
                <small> · {date(entry.at)}</small>
                {entry.conversationId && (
                  <p>
                    <Link to={'/conversations/' + encodeURIComponent(entry.conversationId)}>
                      Open delegated work
                    </Link>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {live && (
        <AdditionalActions
          item={item}
          disabled={busy || discuss || choosing || !!preview}
          prepare={prepare}
        />
      )}
      <fieldset disabled={busy || discuss || choosing || !!preview} className="insight-actions">
        <legend className="visually-hidden">Actions</legend>
        {live ? (
          <>
            <button
              className="insight-primary"
              ref={discussButton}
              onClick={() => {
                setResult(undefined);
                setDiscuss(true);
              }}
            >
              Discuss with GAIA
            </button>
            {item.actions
              .filter((action) => action === 'draft' || action.startsWith('revoke_'))
              .map((action) => (
                <button key={action} onClick={() => prepare(action)}>
                  {actionName(action)}
                </button>
              ))}
            <button onClick={() => void feedback('resolve')}>Resolve</button>
            <button onClick={() => void feedback('dismiss')}>Dismiss</button>
            <select
              aria-label="More actions"
              value=""
              onChange={(e) => {
                const [action, value] = e.target.value.split(':');
                if (action === 'snooze') {
                  void feedback('snooze', new Date(Date.now() + Number(value) * 60000).toISOString());
                } else if (action) void feedback(action as InsightFeedback['action']);
              }}
            >
              <option value="">Snooze &amp; feedback</option>
              {!item.read && <option value="read">Mark as read</option>}
              {snoozeMinutes.map((minutes) => (
                <option key={minutes} value={'snooze:' + minutes}>
                  {minutes === 60 ? 'Snooze for an hour' : 'Snooze for ' + minutes + ' minutes'}
                </option>
              ))}
              <option value="inaccurate">Inaccurate</option>
              <option value="wrong_timing">Wrong timing</option>
              <option value="fewer">Show fewer</option>
              <option value="mute">Mute this category</option>
            </select>
          </>
        ) : (
          <>
            <span>{item.snoozedUntil ? 'Snoozed until ' + date(item.snoozedUntil) : item.state}</span>
            <button onClick={() => void feedback('undo')}>Undo</button>
          </>
        )}
      </fieldset>
      {live && discuss && (
        <InsightDiscussion
          item={item}
          api={api}
          close={() => {
            setDiscuss(false);
            requestAnimationFrame(() => discussButton.current?.focus());
          }}
        />
      )}
      {choosing && reminderZone && (
        <ReminderPicker
          zone={reminderZone}
          deadline={item.confirmedDueAt}
          busy={busy}
          cancel={cancelAction}
          choose={(value) => prepare('create_reminder', value)}
        />
      )}
      {preview && (
        <section className="insight-review">
          <h3 ref={reviewTitle} tabIndex={-1}>
            Review before continuing
          </h3>
          <ActionDescription description={preview.description} />
          <small>Expires {date(preview.expiresAt)}</small>
          <div className="insight-actions">
            <button className="insight-primary" disabled={busy} onClick={confirm}>
              Confirm
            </button>
            <button disabled={busy} onClick={cancelAction}>
              Cancel
            </button>
          </div>
        </section>
      )}
      {result && (
        <p role="status" className="insight-review">
          {result.summary}
          {result.conversationId && (
            <Link
              className="insight-open-chat"
              to={'/conversations/' + encodeURIComponent(result.conversationId)}
            >
              Open chat
            </Link>
          )}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

// Linked automations include their exact arguments after the approval terms.
// This only affects presentation. Confirmation always uses the server preview ID.
function isAutomationPlan(parameters: string) {
  try {
    const plan = JSON.parse(parameters);
    return typeof plan?.commitmentMemoryId === 'string' || typeof plan?.procedureMemoryId === 'string';
  } catch {
    return false;
  }
}

function ActionDescription({ description }: Readonly<{ description: string }>) {
  const boundary = description.indexOf('\n\n{');
  const parameters = description.slice(boundary + 2);
  if (boundary <= 0 || !isAutomationPlan(parameters)) return <p>{description}</p>;
  return (
    <>
      <p>{description.slice(0, boundary)}</p>
      <details className="insight-evidence insight-parameters">
        <summary>Exact parameters for approval</summary>
        <pre>{parameters}</pre>
      </details>
    </>
  );
}

function AdditionalActions({
  item,
  disabled,
  prepare,
}: Readonly<{
  item: Insight;
  disabled: boolean;
  prepare: (action: Insight['actions'][number]) => void;
}>) {
  const options = item.actions.filter((action) => action !== 'draft' && !action.startsWith('revoke_'));
  if (!options.length) return null;
  return (
    <details className="insight-additional insight-evidence">
      <summary>
        <AutoAwesomeOutlined fontSize="small" />
        More ways GAIA can help
      </summary>
      <small>Review each action and its permissions before confirming.</small>
      <div className="insight-actions">
        {options.map((action) => (
          <button key={action} disabled={disabled} onClick={() => prepare(action)}>
            {actionName(action)}
          </button>
        ))}
      </div>
    </details>
  );
}
