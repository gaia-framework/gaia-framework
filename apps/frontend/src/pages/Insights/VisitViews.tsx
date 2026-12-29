import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  Insight,
  InsightCatchUp,
  InsightDestination,
  InsightPreferences,
  InsightQuiet,
  InsightQuietDecision,
  InsightsClient,
} from '@gaia-framework/browser-sdk';
import InsightCard, { type CardOptions } from './InsightCard';

type ViewProps = { api: InsightsClient; scope: InsightDestination };
const date = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const groups = ['Time-sensitive', 'For review', 'Suggestions'];
function group(item: Insight) {
  if (item.urgent) return 0;
  return item.classification === 'suggestion' ? 2 : 1;
}

export function CatchUp({
  api,
  scope,
  page,
  changed,
  cardOptions,
}: Readonly<ViewProps & { page: InsightCatchUp; cardOptions: CardOptions; changed: () => void }>) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  async function acknowledge() {
    if (!page.checkpoint || saving) return;
    setSaving(true);
    setMessage('');
    try {
      const { reviewed } = await api.acknowledge({ ...scope, checkpoint: page.checkpoint });
      setMessage(reviewed === 1 ? 'Reviewed one update.' : 'Reviewed ' + reviewed + ' updates.');
    } catch {
      setMessage('Could not confirm this page. Check the latest updates before trying again.');
    } finally {
      changed();
      setSaving(false);
    }
  }
  return (
    <div className="insight-feed">
      <section className="insight-visit insight-panel">
        <div>
          <h2>{page.items.length ? 'New and changed insights' : 'You’re caught up'}</h2>
          <p className="insight-muted">
            {page.lastVisitAt
              ? 'Last reviewed ' + date(page.lastVisitAt) + '.'
              : 'Your first review starts with current insights.'}{' '}
            Reviewing updates leaves the inbox and read status unchanged.
          </p>
          {page.remaining > 0 && <p>{page.remaining} more after this page.</p>}
        </div>
        {page.checkpoint && (
          <button
            type="button"
            className="insight-primary"
            disabled={saving}
            onClick={() => void acknowledge()}
          >
            Mark updates reviewed
          </button>
        )}
      </section>
      {message && <p role="status">{message}</p>}
      {groups.map((title, index) => {
        const items = page.items.filter((item) => group(item) === index);
        if (!items.length) return null;
        return (
          <section className="insight-group" key={title} aria-label={title}>
            <h2>
              {title} · {items.length}
            </h2>
            {items.map((item) => (
              <InsightCard
                key={item.id + ':' + item.revision}
                item={item}
                api={api}
                changed={changed}
                {...cardOptions}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}

function Reasons({ title, result }: Readonly<{ title: string; result: InsightQuietDecision }>) {
  return (
    <section className="insight-panel insight-result">
      <h3>{title}</h3>
      <p>
        {result.eligible === 1
          ? '1 item qualifies for an alert'
          : result.eligible + ' items qualify for an alert'}
      </p>
      <ul className="insight-sources">
        {result.reasons.map((reason) => (
          <li key={reason.code}>
            <span>{reason.label}</span>
            {reason.count > 0 && <small>{reason.count === 1 ? '1 item' : reason.count + ' items'}</small>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function reasonCount(result: InsightQuietDecision, code: string) {
  const reason = result.reasons.find((entry) => entry.code === code);
  if (!reason) return <span className="insight-muted">None</span>;
  if (!reason.count) return 'Applies';
  return reason.count === 1 ? '1 item' : reason.count + ' items';
}

function AlertComparison({
  current,
  preview,
}: Readonly<{
  current: InsightQuietDecision;
  preview: InsightQuietDecision;
}>) {
  const reasons = new Map([...current.reasons, ...preview.reasons].map(({ code, label }) => [code, label]));
  return (
    <div className="insight-panel">
      <table className="insight-comparison">
        <caption className="visually-hidden">
          Alert eligibility before and after your proposed changes
        </caption>
        <thead>
          <tr>
            <th scope="col">Alert rules</th>
            <th scope="col">Current settings</th>
            <th scope="col">With your changes</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Items eligible for an alert</th>
            <td>{current.eligible}</td>
            <td>{preview.eligible}</td>
          </tr>
          {Array.from(reasons, ([code, label]) => (
            <tr key={code}>
              <th scope="row">{label}</th>
              <td>{reasonCount(current, code)}</td>
              <td>{reasonCount(preview, code)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QuietView({
  api,
  scope,
  prefs,
  ceiling = 100,
  current,
  settings,
}: Readonly<
  ViewProps & {
    prefs: InsightPreferences;
    ceiling?: number;
    current: InsightQuiet;
    settings: () => void;
  }
>) {
  const [comparison, setComparison] = useState<InsightQuiet>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setComparison(undefined);
    setBusy(false);
    return () => request.current?.abort();
  }, [current]);
  async function simulate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const preview = {
      level: values.get('level') as InsightPreferences['level'],
      quietStart: String(values.get('start')),
      quietEnd: String(values.get('end')),
      dailyLimit: Number(values.get('limit')),
      toast: values.has('toast'),
      push: values.has('push'),
      voice: values.has('voice'),
    };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await api.quiet({ ...scope, preview }, { signal: controller.signal });
      if (!controller.signal.aborted) setComparison(result);
    } catch {
      if (!controller.signal.aborted) setError('Could not check those settings. Try again.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const result = comparison ?? current;
  return (
    <div className="insight-feed">
      <div>
        <h2>Why was GAIA quiet?</h2>
        <p className="insight-muted">
          Current alert rules as of {date(result.asOf)}. This check doesn’t send alerts or replay past
          decisions.
        </p>
      </div>
      <div className="insight-results" aria-live="polite" aria-atomic="true">
        {result.preview ? (
          <AlertComparison current={result} preview={result.preview} />
        ) : (
          <Reasons title="Current settings" result={result} />
        )}
      </div>
      <form
        className="insight-panel insight-simulator"
        onSubmit={(e) => void simulate(e)}
        onChange={() => setComparison(undefined)}
      >
        <fieldset disabled={busy}>
          <legend>Try different settings</legend>
          <p className="insight-muted">
            Preview only · Quiet hours use {prefs.timeZone}. Set both times equal to try without quiet hours.
          </p>
          <div className="insight-choices">
            <label>
              {"Alert level"}
              <select name="level" defaultValue={prefs.level}>
                <option value="minimal">Briefing only</option>
                <option value="balanced">Time-sensitive updates</option>
                <option value="proactive">All supported updates</option>
                <option value="custom">Custom</option>
              </select>
            </label>
            <label>
              {"Quiet from"}
              <input required name="start" type="time" defaultValue={prefs.quietStart} />
            </label>
            <label>
              {"Quiet until"}
              <input required name="end" type="time" defaultValue={prefs.quietEnd} />
            </label>
            <label>
              {"Daily limit"}
              <input
                required
                name="limit"
                type="number"
                min="0"
                max={ceiling}
                defaultValue={prefs.dailyLimit}
              />
            </label>
          </div>
          <div className="insight-actions">
            <label>
              <input type="checkbox" name="toast" defaultChecked={prefs.toast} /> In-app alerts
            </label>
            <label>
              <input type="checkbox" name="push" defaultChecked={prefs.push} /> Push notifications
            </label>
            <label>
              <input type="checkbox" name="voice" defaultChecked={prefs.voice} /> Voice
            </label>
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="insight-actions">
            <button type="submit" className="insight-primary">
              Preview changes
            </button>
            <button type="button" onClick={settings}>
              Open settings
            </button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
