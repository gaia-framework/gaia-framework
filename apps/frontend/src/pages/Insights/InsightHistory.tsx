import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { InsightHistoryPreview, InsightHistoryQuery, InsightsClient } from '@gaia-framework/browser-sdk';

type Props = {
  api: InsightsClient;
  query: InsightHistoryQuery;
  destination: string;
  changed: () => void;
};

function inbox({ projectId, assistantId }: InsightHistoryQuery) {
  const params = new URLSearchParams({ view: 'inbox' });
  if (projectId) params.set('projectId', projectId);
  if (assistantId) params.set('assistantId', assistantId);
  return '/insights?' + params.toString();
}

type Preview = InsightHistoryPreview & { selected: string[] };
function reviewTime(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export default function InsightHistory({ api, query, destination, changed }: Readonly<Props>) {
  const [preview, setPreview] = useState<Preview>();
  const [count, setCount] = useState<number>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const expiresAt = preview?.expiresAt;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!expiresAt || busy) return;
    const timer = setTimeout(
      () => {
        setPreview(undefined);
        setError('This preview expired. Review the current commitments again.');
      },
      Math.min(300_000, Math.max(0, Date.parse(expiresAt) - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [expiresAt, busy]);
  function cancel() {
    request.current?.abort();
    request.current = null;
    setPreview(undefined);
    setBusy(false);
  }
  async function review() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setCount(undefined);
    setError('');
    setBusy(true);
    try {
      const result = await api.previewHistory(query, { signal: controller.signal });
      if (!controller.signal.aborted) setPreview({ ...result, selected: [] });
    } catch {
      if (!controller.signal.aborted)
        setError('Past commitments are unavailable. Check server support and your source permissions.');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  function toggle(id: string) {
    if (!preview) return;
    const selected = preview.selected.includes(id)
      ? preview.selected.filter((x) => x !== id)
      : [...preview.selected, id];
    setPreview({ ...preview, selected });
  }
  async function add() {
    if (!preview?.selected.length || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      if (!(Date.parse(preview.expiresAt) > Date.now())) throw new Error('Expired');
      const result = await api.importHistory(
        { ...query, previewId: preview.previewId, ids: preview.selected },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setCount(result.imported);
    } catch {
      if (!controller.signal.aborted)
        setError('Could not confirm the import. Check your inbox and review again.');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
        setPreview(undefined);
        changed();
      }
    }
  }
  return (
    <section className="insight-panel" aria-labelledby="insight-history-title">
      <h2 id="insight-history-title">Past commitments</h2>
      <p>
        Review open commitments from the last 30 days in <strong>{destination}</strong>. Only your selections go
        to the inbox. No alerts or reminders are created.
      </p>
      {error && <p role="alert">{error}</p>}
      {count !== undefined && (
        <p role="status">
          Added {count} to the inbox. <Link to={inbox(query)}>Open inbox</Link>
        </p>
      )}
      {!preview && !busy && (
        <button type="button" onClick={() => void review()}>
          Review past commitments
        </button>
      )}
      {!preview && busy && (
        <div className="insight-actions">
          <span role="status">Checking eligible memories…</span>
          <button onClick={cancel}>Cancel</button>
        </div>
      )}
      {preview && (
        <>
          <fieldset className="insight-past" disabled={busy}>
            <legend>{preview.items.length ? 'Choose commitments' : 'No eligible commitments found'}</legend>
            {preview.items.map((item) => (
              <label key={item.id} htmlFor={'insight-commitment-' + item.id}>
                <span className="visually-hidden">Include commitment</span>
                <input
                  id={'insight-commitment-' + item.id}
                  type="checkbox"
                  checked={preview.selected.includes(item.id)}
                  onChange={() => toggle(item.id)}
                />
                <span>
                  <strong>{item.title}</strong>
                  <span>{item.summary}</span>
                  <small>
                    {item.source === 'learned' ? 'Learned memory' : 'Saved memory'} ·{' '}
                    <time dateTime={item.observedAt}>{reviewTime(item.observedAt)}</time>
                  </small>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="insight-actions">
            {!!preview.items.length && (
              <button
                disabled={busy || !preview.selected.length}
                className="insight-primary"
                onClick={() => void add()}
              >
                Add to inbox ({preview.selected.length})
              </button>
            )}
            <button disabled={busy} onClick={cancel}>
              {preview.items.length ? 'Cancel' : 'Close'}
            </button>
            <small>Expires {reviewTime(preview.expiresAt)}</small>
          </div>
        </>
      )}
    </section>
  );
}
