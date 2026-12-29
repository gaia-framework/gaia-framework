import { useEffect, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import type { IdentityJournalPage } from '@gaia-framework/browser-sdk';

type Load = (
  projectId?: string,
  cursor?: string,
  options?: { signal?: AbortSignal },
) => Promise<IdentityJournalPage>;

export function IdentityChanges({
  load,
  projectId,
  inspect,
}: Readonly<{
  load: Load;
  projectId?: string;
  inspect: (id: string) => void;
}>) {
  const [page, setPage] = useState<IdentityJournalPage>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [cursor, setCursor] = useState<string>();

  useEffect(() => {
    const abort = new AbortController();
    setError(false);
    load(projectId, cursor, { signal: abort.signal })
      .then((result) => {
        if (!abort.signal.aborted)
          setPage((previous) => ({
            entries: cursor ? [...(previous?.entries ?? []), ...result.entries] : result.entries,
            nextCursor: result.nextCursor,
          }));
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(true);
      });
    return () => abort.abort();
  }, [load, projectId, cursor, attempt]);

  return (
    <section aria-label="Profile changes">
      <h3 className="h5">Profile changes</h3>
      <p>See when a tendency became part of this profile or was withdrawn.</p>
      {error && (
        <Alert variant="danger">
          Could not load profile changes.{' '}
          <Button variant="link" onClick={() => setAttempt((a) => a + 1)}>
            Retry
          </Button>
        </Alert>
      )}
      {!error && !page && <p role="status">Loading changes…</p>}
      {page?.entries.length === 0 && <p>No profile changes in this destination yet.</p>}
      {page?.entries.map((entry, index) => (
        <article key={entry.id + ':' + entry.revision + ':' + index} className="identity-journal-card">
          <small>
            {entry.retired ? 'Withdrew tendency' : 'Updated tendency'} ·{' '}
            {new Date(entry.recordedAt).toLocaleString()}
          </small>
          {entry.previousContent && entry.previousContent !== entry.content && (
            <p className="my-1">
              <strong>Before</strong> · {entry.previousContent}
            </p>
          )}
          <p className="my-1">
            <strong>
              {entry.retired
                ? 'Withdrawn'
                : entry.previousContent === entry.content
                  ? 'Wording retained'
                  : 'After'}
            </strong>{' '}
            · {entry.content}
          </p>
          <blockquote className="identity-source-excerpt">
            <small>Source excerpt</small>
            <p>{entry.evidence}</p>
          </blockquote>
          {entry.causeEntryId && (
            <Button variant="link" size="sm" onClick={() => inspect(entry.causeEntryId!)}>
              View supporting entry
            </Button>
          )}
        </article>
      ))}
      {page?.nextCursor && (
        <Button
          variant="link"
          disabled={page.nextCursor === cursor}
          onClick={() => setCursor(page.nextCursor)}
        >
          Load older changes
        </Button>
      )}
    </section>
  );
}
