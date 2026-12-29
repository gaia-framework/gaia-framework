import { useEffect, useRef, useState } from 'react';
import type { InsightDiagnostics, InsightSource, InsightsClient } from '@gaia-framework/browser-sdk';

function When({ value }: Readonly<{ value: string }>) {
  return (
    <time dateTime={value}>
      {new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  );
}

function Activity({ data, sources }: Readonly<{ data: InsightDiagnostics; sources: InsightSource[] }>) {
  const labels = new Map(sources.map((s) => [s.id, s.label]));
  return (
    <>
      <dl className="insight-activity">
        <div>
          <dt>Last successful check</dt>
          <dd>{data.lastSweepAt ? <When value={data.lastSweepAt} /> : 'None yet'}</dd>
        </div>
        <div>
          <dt>Pending checks</dt>
          <dd>{data.pending}</dd>
        </div>
        <div>
          <dt>Model requests · 24h</dt>
          <dd>{data.modelRequests}</dd>
        </div>
        <div>
          <dt>Interruptions · 24h</dt>
          <dd>{data.interruptions}</dd>
        </div>
      </dl>
      {data.staleLease && <p role="alert">A check has stalled. The next worker can retry it.</p>}
      {!!data.sources.length && (
        <ul className="insight-sources">
          {data.sources.map((s) => (
            <li key={s.source}>
              <strong>{labels.get(s.source) ?? 'Authorized source'}</strong>
              <span>{s.status.replaceAll('_', ' ')}</span>
              <small>
                Checked <When value={s.checkedAt} />
                {s.retryAt && (
                  <>
                    {' '}
                    · Retry <When value={s.retryAt} />
                  </>
                )}
              </small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function InsightActivity({
  api,
  sources,
}: Readonly<{ api: InsightsClient; sources: InsightSource[] }>) {
  const [data, setData] = useState<InsightDiagnostics>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function load() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(false);
    try {
      const result = await api.diagnostics({ signal: controller.signal });
      if (!controller.signal.aborted) setData(result);
    } catch {
      if (!controller.signal.aborted) {
        setData(undefined);
        setError(true);
      }
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        request.current = null;
      }
    }
  }
  return (
    <section className="insight-activity-panel" aria-labelledby="insight-activity-title">
      <div className="insight-toolbar">
        <h3 id="insight-activity-title">Background activity</h3>
        <button type="button" disabled={busy} onClick={() => void load()}>
          {data ? 'Refresh activity' : 'Check activity'}
        </button>
      </div>
      <div aria-live="polite" aria-busy={busy}>
        {busy && <p>Checking activity…</p>}
        {error && <p>Activity is unavailable. Check your connection and server version.</p>}
        {data && <Activity data={data} sources={sources} />}
      </div>
    </section>
  );
}
