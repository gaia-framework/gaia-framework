import { Form } from 'react-bootstrap';
import type {
  InsightPreferences,
  InsightReliability,
  InsightSource,
  InsightStatus,
} from '@gaia-framework/browser-sdk';
import './Reliability.css';

type Props = {
  draft: InsightPreferences;
  status: InsightStatus;
  sources: InsightSource[];
  names: Record<string, string>;
  patch: (next: Partial<InsightPreferences>) => void;
};
type Numeric = 'effortMinutes' | 'travelMinutes' | 'retryMinutes' | 'retryLimit' | 'leadMinutes' | 'reserve';
type Switch =
  | 'autoReminders'
  | 'planning'
  | 'discoverDependencies'
  | 'learnOutcomes'
  | 'learnBehavior'
  | 'predictiveAlerts'
  | 'allowBusy'
  | 'criticalQuiet'
  | 'bypassCooldown';

export function constrained(draft: InsightPreferences, r: InsightReliability) {
  const source = (id: string) => draft.sources.includes(id);
  return {
    ...r,
    reserve: Math.min(r.reserve, draft.dailyLimit),
    criticalCategories: r.criticalCategories.filter((k) => draft.categories.includes(k)),
    criticalSources: r.criticalSources.filter(source),
    alertProjects: r.alertProjects.filter((id) => source('project:' + id)),
    learnOutcomes: r.learnOutcomes && draft.personalize,
    ...(r.learnBehavior !== undefined && { learnBehavior: r.learnBehavior && draft.personalize }),
    ...(r.predictiveAlerts !== undefined && { predictiveAlerts: r.predictiveAlerts && r.planning }),
    autoReminders:
      r.autoReminders && source('learned') && source('activity') && draft.categories.includes('commitment'),
    discoverDependencies:
      r.discoverDependencies &&
      draft.investigate &&
      draft.sources.some((s) => s.startsWith('github:')) &&
      draft.categories.includes('dependency'),
  };
}
export const priorityTopics = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean);
function priorityError(r?: InsightReliability) {
  if (!r) return;
  const topics = priorityTopics(r.priorities);
  if (topics.length > 10) return 'Keep up to 10 topics. Blank lines are ignored.';
  const long = topics.findIndex((topic) => topic.length > 140);
  if (long >= 0) return 'Shorten topic ' + (long + 1) + ' to 140 characters or fewer.';
  if (topics.some((topic) => /\p{Cc}/u.test(topic))) return 'Replace tabs or control characters with spaces.';
}
export const prioritiesValid = (r?: InsightReliability) => !priorityError(r);

function Choices<T extends string>({
  title,
  options,
  selected,
  change,
}: Readonly<{ title: string; options: [T, string][]; selected: T[]; change: (keys: T[]) => void }>) {
  if (!options.length) return null;
  return (
    <div className="alert-choices" role="group" aria-label={title}>
      <strong>{title}</strong>
      <div>
        {options.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={selected.includes(id)}
            onClick={() =>
              change(selected.includes(id) ? selected.filter((k) => k !== id) : [...selected, id])
            }
          >
            {selected.includes(id) && <span aria-hidden>✓ </span>}
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
export default function AlertSettings({ draft, status, sources, names, patch }: Readonly<Props>) {
  const r = draft.reliability;
  if (!r) return null;
  const update = (changes: Partial<InsightReliability>) => patch({ reliability: { ...r, ...changes } });
  const checked = (key: Switch, title: string, hint: string, disabled = false) => (
    <Form.Check
      type="switch"
      id={'policy-' + key}
      checked={r[key]}
      disabled={(disabled || !status.available) && !r[key]}
      onChange={() => update({ [key]: !r[key] })}
      label={
        <>
          <strong>{title}</strong>
          <small>{hint}</small>
        </>
      }
    />
  );
  const numeric = (key: Numeric, title: string, min: number, max: number) => (
    <label>
      {title}
      <input
        required
        type="number"
        step={1}
        min={min}
        max={max}
        value={Number.isFinite(r[key]) ? r[key] : ''}
        onChange={(e) => {
          const value = e.target.valueAsNumber;
          update({
            [key]: value,
            ...(key === 'retryLimit' && value > 0 && r.retryMinutes < 5 ? { retryMinutes: 15 } : {}),
          });
        }}
      />
    </label>
  );
  const projects = sources.filter((x) => x.id.startsWith('project:') && draft.sources.includes(x.id));
  const personal = sources.filter(
    (x) => !x.id.startsWith('project:') && !x.id.startsWith('assistant:') && draft.sources.includes(x.id),
  );
  const eligible =
    draft.sources.includes('learned') &&
    draft.sources.includes('activity') &&
    draft.categories.includes('commitment') &&
    status.actionsEnabled &&
    status.automaticRemindersEnabled !== false &&
    !draft.paused &&
    !draft.shadow &&
    !status.serverShadow;
  const github =
    draft.sources.some((id) => id.startsWith('github:')) &&
    draft.categories.includes('dependency') &&
    draft.investigate;
  const cap = Math.min(10, draft.dailyLimit);
  const topicCount = priorityTopics(r.priorities).length;
  const error = priorityError(r);
  return (
    <>
      <fieldset className="insight-panel alert-policy" data-section="priorities" tabIndex={-1}>
        <legend>Priorities and interests</legend>
        <label className="priority-editor">
          <span>What should come first?</span>
          <small aria-hidden>{topicCount} / 10 topics</small>
          <textarea
            aria-describedby={error ? 'priority-error priority-hint' : 'priority-hint'}
            rows={3}
            value={r.priorities.join('\n')}
            placeholder={'Production failures\nRelease blockers\nMeeting preparation'}
            onChange={(e) => update({ priorities: e.target.value.split('\n') })}
            aria-invalid={!!error}
          />
        </label>
        <small id="priority-hint">
          List up to 10 topics, one per line, most important first. Critical and urgent alerts come first,
          then your topics, then learned preferences. Leave blank to rank by urgency and relevance.
        </small>
        {error && (
          <p role="alert" id="priority-error">
            {error}
          </p>
        )}
        {checked(
          'planning',
          'Check for schedule conflicts',
          'Use selected meetings, competing commitments and similar tasks you explicitly timed. Estimates can include earlier evidence within your source permissions.',
        )}
        {r.planning && (
          <div className="policy-numbers">
            {numeric('effortMinutes', 'Default preparation (minutes)', 1, 480)}
            {numeric('travelMinutes', 'Before each meeting (minutes)', 0, 240)}
          </div>
        )}
        {r.predictiveAlerts !== undefined &&
          checked(
            'predictiveAlerts',
            'Warn before my last free window',
            r.planning
              ? 'Use your preparation time and available schedule to protect a slot for a deadline. Quiet hours and daily limits still apply.'
              : 'Turn on schedule checks above to plan around upcoming deadlines.',
            !r.planning,
          )}
      </fieldset>
      <fieldset className="insight-panel alert-policy" data-section="important" tabIndex={-1}>
        <legend>Important alerts</legend>
        <p>
          Mark a topic or source as critical. Either match is enough. Suggestions and imported history stay in
          the inbox.
        </p>
        <Choices
          title="Critical topics"
          options={draft.categories.map((k) => [k, names[k]])}
          selected={r.criticalCategories}
          change={(criticalCategories) => update({ criticalCategories })}
        />
        <Choices
          title="Critical sources"
          options={personal.map((s) => [s.id, s.label])}
          selected={r.criticalSources}
          change={(criticalSources) => update({ criticalSources })}
        />
        <Choices
          title="Allow generic alerts from these projects"
          options={projects.map((s) => [s.id.slice(8), s.label])}
          selected={r.alertProjects}
          change={(alertProjects) => update({ alertProjects })}
        />
        <small>
          Only selected projects may send alerts. Assistant items stay in their own inbox. You can also
          protect an individual deadline from its card.
        </small>
      </fieldset>
      <fieldset className="insight-panel alert-policy" data-section="escalation" tabIndex={-1}>
        <legend>Delivery and escalation</legend>
        <p>These exceptions apply only to enabled channels. Focus periods and your daily cap still apply.</p>
        <div className="insight-options">
          {checked(
            'bypassCooldown',
            'Skip the one-hour wait',
            'Urgent and critical alerts can follow a recent notification.',
          )}
          {checked(
            'allowBusy',
            'Allow important alerts while busy',
            'Important, urgent and critical alerts can interrupt meetings and other busy periods.',
          )}
          {checked(
            'criticalQuiet',
            'Allow critical alerts during quiet hours',
            'Only critical alerts may override quiet hours.',
          )}
        </div>
        <div className="policy-numbers">
          {numeric('reserve', 'Reserved alerts (0–' + cap + ')', 0, cap)}
          {numeric('retryLimit', 'Critical follow-ups (0–3)', 0, 3)}
          {!!r.retryLimit && numeric('retryMinutes', 'Minimum wait (minutes)', 5, 120)}
        </div>
        <small>
          {draft.dailyLimit === 0
            ? 'Inbox only. Increase the daily limit in Schedule & limits to allow alerts.'
            : `Up to ${draft.dailyLimit} alerts per day, including ${r.reserve || 0} reserved for urgent or critical updates.`}
          {r.retryLimit > 0 && ' Follow-ups stop after acknowledgment on any device, resolution or expiry. '}
          {r.retryLimit > 0 && !r.bypassCooldown ? 'The one-hour cooldown also applies.' : ''}
        </small>
      </fieldset>
      <fieldset className="insight-panel alert-policy" data-section="permissions" tabIndex={-1}>
        <legend>Learning and standing permissions</legend>
        {checked(
          'learnOutcomes',
          'Learn from my ratings',
          draft.personalize
            ? 'Keep topic and source feedback, including requests for fewer alerts, for up to 30 days. Review and reset in Goals & learning.'
            : 'Turn on “Adapt to my feedback” in Personalization to rate updates.',
          !draft.personalize,
        )}
        {r.learnBehavior !== undefined &&
          checked(
            'learnBehavior',
            'Learn from my actions',
            draft.personalize
              ? 'Keep snoozes, dismissals, early resolutions and prompt investigations for up to 30 days. Patterns take at least three updates. Ignored alerts never count. Review or forget actions in Goals & learning.'
              : 'Turn on “Adapt to my feedback” in Personalization first.',
            !draft.personalize,
          )}
        {checked(
          'discoverDependencies',
          'Find downstream dependencies',
          github
            ? 'Check selected repositories for packages in your public npm goal steps. Requires background investigations in Goals & learning.'
            : 'Select a GitHub repository, Dependencies and investigations first.',
          !github,
        )}
        {checked(
          'autoReminders',
          'Automatically schedule reminders',
          eligible
            ? 'Authorize new reminders for exact Personal commitments in learned conversations. GAIA posts to the original chat. Turning this off leaves existing tasks in Scheduled tasks.'
            : 'Requires commitments, learned memory, activity and active checks with actions allowed.',
          !eligible,
        )}
        {r.autoReminders && (
          <>
            <div className="policy-numbers">{numeric('leadMinutes', 'Minutes before deadline', 0, 1440)}</div>
            <small>
              Zero means at the deadline. If the lead time has passed, GAIA schedules for the deadline.
              Scheduled tasks run separately from Insights alert limits.
            </small>
          </>
        )}
      </fieldset>
    </>
  );
}
