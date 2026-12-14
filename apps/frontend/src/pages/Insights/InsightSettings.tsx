import { useState, type FormEvent } from 'react';
import { Form } from 'react-bootstrap';
import { InsightDelivery, ScheduleHint } from './InsightDelivery';
import InsightSources from './InsightSources';
import InsightActivity from './InsightActivity';
import {
  InsightCategories,
  type InsightPreferences,
  type InsightSource,
  type InsightStatus,
  type InsightsClient,
} from '@gaia-framework/browser-sdk';

export const labels: Record<string, string> = {
  commitment: 'Commitments',
  dependency: 'Dependencies',
  meeting: 'Meeting preparation',
  follow_up: 'Follow-ups',
  failure: 'Failed tasks',
  trend: 'Patterns',
  automation: 'Workflow ideas',
  conflict: 'Conflicting memories',
  device: 'Devices',
  recommendation: 'Recommendations',
};
type Props = {
  api: InsightsClient;
  initial: InsightPreferences;
  sources: InsightSource[];
  status: InsightStatus;
  busy: boolean;
  save: (input: InsightPreferences) => void;
};
function toggle<T>(list: T[], key: T) {
  return list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
}
function supportsDateQuestions(p: InsightPreferences) {
  return p.enabled && p.sources.includes('learned') && p.categories.includes('commitment');
}

export default function InsightSettings({ api, initial, sources, status, busy, save }: Readonly<Props>) {
  const [baseline] = useState(() =>
    initial.revision ? initial : { ...initial, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  );
  const [draft, set] = useState(baseline);
  const changed = JSON.stringify(draft) !== JSON.stringify(baseline);
  const disabling = initial.enabled && !draft.enabled;
  const [zoneError, invalid] = useState(false);
  const patch = (input: Partial<InsightPreferences>) => {
    const next = { ...draft, ...input };
    if (next.clarifyDates && !supportsDateQuestions(next)) next.clarifyDates = false;
    if (next.semantic && (!next.enabled || !next.investigate || !next.sources.includes('recall'))) {
      next.semantic = false;
    }
    if (!next.personalize || !next.sources.includes('identity')) next.reflectOnFeedback = false;
    set(next);
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!changed || disabling || busy || !draft.enabled) return;
    try {
      new Intl.DateTimeFormat('en', { timeZone: draft.timeZone });
    } catch {
      invalid(true);
      return;
    }
    save(draft);
  }
  function setting(
    key:
      | 'enabled'
      | 'paused'
      | 'personalize'
      | 'investigate'
      | 'model'
      | 'semantic'
      | 'shadow'
      | 'respectAvailability'
      | 'reflectOnFeedback',
    title: string,
    help: string,
  ) {
    const paused =
      (key === 'model' && !status.modelEnabled) || (key === 'investigate' && !status.actionsEnabled);
    return (
      <Form.Check
        type="switch"
        id={'insight-' + key}
        checked={!!draft[key]}
        disabled={(!status.available || paused) && (key === 'paused' ? initial.paused : !initial[key])}
        onChange={() => patch({ [key]: !draft[key] })}
        label={
          <>
            <strong>{title}</strong>
            <small>{paused ? 'Paused by this server. You can still turn this off.' : help}</small>
          </>
        }
      />
    );
  }
  return (
    <form className="insight-settings" onSubmit={submit}>
      <div className="insight-panel">
        <h2>Proactive insights</h2>
        <p className="insight-muted">
          Updates appear in Insights → Inbox. GAIA won’t start a chat unless you ask.
        </p>
        <div className="insight-options">
          {setting(
            'enabled',
            'Look for useful updates',
            'Check only the sources you select. Fresh chats are excluded.',
          )}
          {draft.enabled &&
            setting('paused', 'Pause checks', 'Keep your history and settings while checks and alerts stop.')}
          {draft.enabled &&
            status.serverShadow !== undefined &&
            setting(
              'shadow',
              'Preview only',
              'Keep checking privately. Hide updates and stop alerts, actions and date questions.',
            )}
        </div>
        {status.serverShadow && (
          <p className="insight-muted">
            The server requires preview mode. Your choice applies when that restriction ends.
          </p>
        )}
        {disabling && (
          <section className="insight-review" aria-label="Confirm turning off Insights">
            <h3>Turn off Insights and clear its history?</h3>
            <p>
              This removes your insights, goals, feedback, permissions and alert choices. Your memories,
              tasks, Watchers and workflow drafts stay in place.
            </p>
            <div className="insight-actions">
              <button type="button" disabled={busy} onClick={() => set(baseline)}>
                Cancel
              </button>
              <button
                type="button"
                className="insight-destructive"
                disabled={busy}
                onClick={() => save({ ...initial, enabled: false })}
              >
                Turn off and clear
              </button>
            </div>
          </section>
        )}
        {initial.enabled && draft.enabled && status.available && (
          <InsightActivity api={api} sources={sources} />
        )}
      </div>
      {draft.enabled && (
        <>
          <InsightDelivery initial={initial} draft={draft} status={status} patch={patch} />
          <fieldset className="insight-panel">
            <legend>Sources and access</legend>
            <p>Choose where GAIA can look. Project and assistant selections each have a separate inbox.</p>
            {!status.available && (
              <p role="status">While the server is off, you can remove access or turn Insights off.</p>
            )}
            {status.available && !initial.enabled && (
              <p>After you enable Insights, return here to select eligible connected accounts.</p>
            )}
            {status.available && initial.enabled && !initial.paused && (
              <p>
                <a href="/integrations">Manage connected accounts</a> to add calendars, mail and repositories.
              </p>
            )}
            <InsightSources
              sources={sources}
              selected={draft.sources}
              toggle={(id) => patch({ sources: toggle(draft.sources, id) })}
            />
            {!draft.sources.some(
              (id) => !id.startsWith('project:') && !id.startsWith('assistant:') && id !== 'recall',
            ) && (
              <p role="status">
                Choose a source for automatic checks. Conversation recall is only used when you request a
                search.
              </p>
            )}
          </fieldset>
          <fieldset className="insight-panel">
            <legend>What to look for</legend>
            <div className="insight-choices insight-topics">
              {InsightCategories.map((kind) => (
                <Form.Check
                  id={'kind-' + kind}
                  key={kind}
                  disabled={!status.available && !initial.categories.includes(kind)}
                  checked={draft.categories.includes(kind)}
                  label={labels[kind]}
                  onChange={() => patch({ categories: toggle(draft.categories, kind) })}
                />
              ))}
            </div>
            {!draft.categories.length && (
              <p role="status">Select at least one topic for updates to appear.</p>
            )}
            {initial.clarifyDates !== undefined && (
              <div className="insight-options insight-date-questions">
                <Form.Check
                  type="switch"
                  id="insight-clarifyDates"
                  checked={supportsDateQuestions(draft) && !!draft.clarifyDates}
                  disabled={!supportsDateQuestions(draft) || (!status.available && !initial.clarifyDates)}
                  onChange={() => patch({ clarifyDates: !draft.clarifyDates })}
                  label={
                    <>
                      <strong>Ask about missing dates</strong>
                      <small>
                        {supportsDateQuestions(draft)
                          ? 'If you give a time without a day, GAIA can ask which day in the same chat or call. Fresh chats are excluded.'
                          : 'Select learned memory and Commitments to let GAIA ask which day you mean.'}
                      </small>
                    </>
                  }
                />
              </div>
            )}
          </fieldset>
          <fieldset className="insight-panel">
            <legend>Personalization and model access</legend>
            <div className="insight-options">
              {setting(
                'personalize',
                'Adapt to my feedback',
                'Use recent feedback to change how suggestions are ordered.',
              )}
              {draft.personalize &&
                draft.sources.includes('identity') &&
                status.serverShadow !== undefined &&
                setting(
                  'reflectOnFeedback',
                  'Reflect on my feedback',
                  'Let GAIA reflect on new feedback in Adaptive Identity when learning is on. You can review and remove reflections there.',
                )}
              {(status.modelEnabled || initial.model) &&
                setting(
                  'model',
                  'Use the Insights model',
                  'Share short titles to rank eligible alerts. Model-assisted actions require a separate review.',
                )}
              {(status.actionsEnabled || initial.investigate) &&
                setting(
                  'investigate',
                  'Allow investigation previews',
                  'Each search requires Conversation recall and your confirmation. Eligible actions have their own previews.',
                )}
              {(status.actionsEnabled || initial.semantic) &&
                draft.investigate &&
                draft.sources.includes('recall') &&
                initial.semantic !== undefined &&
                setting(
                  'semantic',
                  'Use semantic search for investigations',
                  'When you confirm an investigation, GAIA may send the first 180 characters of the item summary to the configured embedding provider. Leave this off for keyword search only.',
                )}
            </div>
            {status.modelRequestCeiling !== undefined && (
              <ModelLimit
                draft={draft}
                initial={initial}
                status={status}
                ceiling={status.modelRequestCeiling}
                patch={patch}
              />
            )}
          </fieldset>
          <fieldset className="insight-panel">
            <legend>Schedule and limits</legend>
            {status.serverShadow !== undefined && (
              <>
                <div className="insight-options">
                  {setting(
                    'respectAvailability',
                    'Wait until I’m free',
                    'Hold interruptions during active calls and busy periods on calendars and devices you select. Inbox updates continue.',
                  )}
                </div>
                <FocusPeriod until={draft.focusUntil} change={(focusUntil) => patch({ focusUntil })} />
              </>
            )}
            <div className="insight-choices insight-schedule">
              <label>
                Alert level
                <select
                  disabled={!status.available}
                  value={draft.level}
                  onChange={(e) => patch({ level: e.target.value as InsightPreferences['level'] })}
                >
                  <option value="minimal">Briefing only</option>
                  <option value="balanced">Time-sensitive updates</option>
                  <option value="proactive">All supported updates</option>
                  <option value="custom">Custom</option>
                </select>
              </label>
              <label>
                Daily limit
                <input
                  type="number"
                  min="0"
                  max={status.available ? (status.notificationCeiling ?? 100) : initial.dailyLimit}
                  required
                  aria-describedby="insight-alert-budget"
                  value={draft.dailyLimit}
                  onChange={(e) => patch({ dailyLimit: Number(e.target.value) })}
                />
                <small id="insight-alert-budget">
                  Up to {status.notificationCeiling ?? 100} alerts per day. Zero keeps updates in your inbox.
                </small>
              </label>
              <label>
                Time zone
                <input
                  required
                  list="insight-zones"
                  disabled={!status.available}
                  value={draft.timeZone}
                  aria-invalid={zoneError}
                  onChange={(e) => {
                    invalid(false);
                    patch({ timeZone: e.target.value });
                  }}
                />
              </label>
              <datalist id="insight-zones">
                {Intl.supportedValuesOf?.('timeZone').map((zone) => (
                  <option value={zone} key={zone} />
                ))}
              </datalist>
              <label>
                Daily briefing <small>Optional</small>
                <input
                  type="time"
                  disabled={!status.available && !initial.briefingTime}
                  value={draft.briefingTime ?? ''}
                  onChange={(e) => patch({ briefingTime: e.target.value || null })}
                />
              </label>
              <label>
                Quiet from
                <input
                  type="time"
                  required
                  disabled={!status.available}
                  value={draft.quietStart}
                  onChange={(e) => patch({ quietStart: e.target.value })}
                />
              </label>
              <label>
                Quiet until
                <input
                  type="time"
                  required
                  disabled={!status.available}
                  value={draft.quietEnd}
                  onChange={(e) => patch({ quietEnd: e.target.value })}
                />
              </label>
            </div>
            <ScheduleHint draft={draft} />
            {zoneError && <p role="alert">Choose a valid time zone.</p>}
          </fieldset>
          <div className="insight-save" data-changed={changed}>
            {changed && (
              <>
                <span role="status">Unsaved changes</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    invalid(false);
                    set(baseline);
                  }}
                >
                  Discard
                </button>
              </>
            )}
            <button
              className="insight-primary"
              type="submit"
              disabled={busy || !changed || (!status.available && !initial.enabled)}
            >
              Save settings
            </button>
          </div>
        </>
      )}
    </form>
  );
}

function ModelLimit({
  draft,
  initial,
  status,
  ceiling,
  patch,
}: Readonly<
  Pick<Props, 'initial' | 'status'> & {
    draft: InsightPreferences;
    ceiling: number;
    patch: (changes: Partial<InsightPreferences>) => void;
  }
>) {
  const max = status.available ? ceiling : Math.min(initial.dailyModelLimit ?? ceiling, ceiling);
  return (
    <div className="insight-model-limit">
      <label>
        Daily model requests
        <input
          type="number"
          min="0"
          max={max}
          required
          disabled={max === 0}
          aria-describedby="insight-model-budget"
          value={Math.min(draft.dailyModelLimit ?? ceiling, ceiling)}
          onChange={(e) => patch({ dailyModelLimit: Math.min(Number(e.target.value), max) })}
        />
      </label>
      <small id="insight-model-budget">
        Server maximum of {ceiling} per day. Zero stops model requests for ranking, investigations and
        actions. Keyword search and your regular chats still work.
      </small>
    </div>
  );
}

function FocusPeriod({
  until,
  change,
}: Readonly<{ until?: string | null; change: (value: string | null) => void }>) {
  const active = until && Date.parse(until) > Date.now();
  return (
    <div className="insight-focus">
      <strong>Pause alerts</strong>
      <small role="status">
        {active ? 'Paused until ' + new Date(until).toLocaleString() : 'Keep checking while you focus.'}
      </small>
      <div className="insight-actions">
        {[1, 4, 24].map((hours) => (
          <button
            type="button"
            key={hours}
            onClick={() => change(new Date(Date.now() + hours * 3600000).toISOString())}
          >
            {hours === 1 ? '1 hour' : hours + ' hours'}
          </button>
        ))}
        {active && (
          <button type="button" onClick={() => change(null)}>
            Resume alerts
          </button>
        )}
      </div>
    </div>
  );
}
