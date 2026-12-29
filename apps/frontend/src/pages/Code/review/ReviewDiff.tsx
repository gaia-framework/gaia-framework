import { occurrenceKeys } from '@gaia-framework/code-preview-client/react';
import { useEffect, useMemo, useState } from 'react';
import {
  parseDiff,
  patchDownload,
  type CodeClient,
  type CodeSession,
  type Scope,
  type CodeEvidence,
} from '@gaia-framework/code-preview-client';

export function ReviewDiff({
  api,
  session,
  enabled,
}: Readonly<{
  api: CodeClient;
  session: CodeSession;
  enabled?: boolean;
}>) {
  const [scope, setScope] = useState<Scope>('branch');
  const key = [session.id, session.version, scope].join(':');
  const [result, setResult] = useState<{ key: string; data: CodeEvidence | null }>();
  useEffect(() => {
    if (scope === 'branch') return;
    const c = new AbortController();
    api
      .compare(session.id, scope, c.signal)
      .then((d) => {
        if (!c.signal.aborted) setResult({ key, data: d });
      })
      .catch(() => {
        if (!c.signal.aborted) setResult({ key, data: null });
      });
    return () => c.abort();
  }, [key, api, session.id, scope]);
  const comparison = result?.key === key ? result.data : undefined;
  const data = scope === 'branch' ? session.review : comparison;
  const lineKey = occurrenceKeys();
  const download = useMemo(() => patchDownload(data, scope), [data, scope]);
  const files = useMemo(() => parseDiff(data ?? undefined), [data]);
  const [expanded, setExpanded] = useState<boolean>();
  return (
    <div className="code-changes mb-3">
      <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
        <h3 className="h6 mb-0">Changes</h3>
        {enabled && session.state === 'review' && (
          <select
            aria-label="Compare changes"
            className="form-select form-select-sm w-auto"
            value={scope}
            onChange={(e) => {
              setResult(undefined);
              setScope(e.target.value as Scope);
            }}
          >
            <option value="branch">Branch</option>
            <option value="last">Last turn</option>
            <option value="uncommitted">Uncommitted</option>
            <option value="unstaged">Unstaged</option>
            <option value="staged">Staged</option>
            <option value="committed">Committed</option>
          </select>
        )}
        {download && session.state === 'review' && (
          <a className="btn btn-sm btn-link" {...download}>
            Download patch
          </a>
        )}
        {files.length > 1 && (
          <button className="btn btn-sm btn-link" onClick={() => setExpanded(!(expanded ?? files.length <= 3))}>
            {(expanded ?? files.length <= 3) ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>
      {!data ? (
        <output className="d-block mb-3">{data === null ? 'Comparison unavailable for this review.' : 'Comparing…'}</output>
      ) : (
        <>
          {data.truncated && <p>Partial diff. Some changes are omitted.</p>}
          {!data.files?.length ? (
            <pre>{data.diff || 'No file changes'}</pre>
          ) : (
            files.map((f) => (
              <details
                className={['A', 'D'].includes(f.status) ? 'code-one-gutter' : undefined}
                key={f.path}
                open={expanded ?? files.length <= 3}
              >
                <summary>
                  {f.previous && f.previous + ' → '}
                  {f.path} <small className="text-success">+{f.added}</small>{' '}
                  <small className="text-danger">−{f.removed}</small>
                </summary>
                {!f.lines.length && <p>Text preview unavailable.</p>}
                {f.lines.map((l) => (
                  <div key={lineKey([f.path, l.kind, l.old, l.next].join(':'))} className={'code-diff-line ' + l.kind}>
                    {f.status !== 'A' && <span>{l.old}</span>}
                    {f.status !== 'D' && <span>{l.next}</span>}
                    <span>{l.kind === 'add' && '+'}{l.kind === 'del' && '−'}</span>
                    <span>{l.text}</span>
                  </div>
                ))}
              </details>
            ))
          )}
        </>
      )}
    </div>
  );
}
