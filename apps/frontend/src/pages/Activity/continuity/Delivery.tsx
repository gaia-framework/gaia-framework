import type { ActivityContinuity, AssignmentAlerts } from '@gaia-framework/browser-sdk';
import { Link } from 'react-router-dom';
import type { Act } from './Planner';

type Preferences = Pick<ActivityContinuity, 'alerts' | 'learning'>;
export type DeliveryDraft = { original: Preferences; values: Preferences };

type Props = {
  state: Preferences;
  act: Act;
  draft?: DeliveryDraft;
  onChange: (value?: DeliveryDraft) => void;
  scope: 'assistant' | 'project' | 'personal';
};

const same = (a: Preferences, b: Preferences) => a.alerts === b.alerts && a.learning === b.learning;

export function Delivery({ state, act, scope, draft, onChange }: Readonly<Props>) {
  const original = draft?.original ?? { alerts: state.alerts, learning: state.learning };
  const values = draft?.values ?? original;
  const stale = !same(original, state);
  const update = (patch: Partial<Preferences>) => {
    const next = { ...values, ...patch };
    onChange(same(next, original) ? undefined : { original, values: next });
  };
  const save = async () => {
    if (draft && !stale && await act({ action: 'settings', ...values })) onChange();
  };

  return (
    <details className="briefing-options">
      <summary>Alerts and learning</summary>
      <label>
        {"Assignment alerts"}
        <select
          value={values.alerts}
          onChange={(e) => update({ alerts: e.target.value as AssignmentAlerts })}
          disabled={scope === 'assistant'}
        >
          <option value="inbox">Inbox only</option>
          <option value="important">Decisions and issues</option>
          <option value="all">Decisions, issues and completions</option>
        </select>
      </label>
      <p>
        {scope === 'assistant'
          ? 'Assistant updates stay in your inbox.'
          : 'Enable push in Insights for device alerts. Quiet hours and daily limits apply.'}{' '}
        {scope === 'project' && 'Check project access and project alerts. '}
        {scope === 'personal' && 'For spoken updates, enable voice and spoken briefings. '}
        <Link to="/insights?view=settings">Insights settings</Link>
      </p>
      <label className="briefing-check">
        <input
          type="checkbox"
          checked={values.learning}
          onChange={(e) => update({ learning: e.target.checked })}
        />
        {"Learn from future assignments here"}
      </label>
      <p>
        {!values.learning && original.learning
          ? 'Saving will clear lessons and suggestions. Your saved routines stay.'
          : 'Use outcomes and feedback to suggest steps and routines here. Permissions stay unchanged.'}
      </p>
      {stale && <p role="alert">Alerts or learning changed on another device. Reload before saving.</p>}
      <div className="briefing-actions">
        <button disabled={!draft || stale} onClick={save}>Save preferences</button>
        {draft && (
          <button onClick={() => onChange()}>
            {stale ? 'Reload alert settings' : 'Discard alert changes'}
          </button>
        )}
      </div>
    </details>
  );
}
