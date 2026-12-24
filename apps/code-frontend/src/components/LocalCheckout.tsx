import { useState, useEffect } from 'react';
import { watchLocalReview, type CodeClient } from '@gaia-framework/code-preview-client';
import { FiCopy, FiFolder, FiRefreshCw } from 'react-icons/fi';

export function useInspection(api: CodeClient, target?: string) {
  const [status, set] = useState<{
    target: string;
    data?: Awaited<ReturnType<CodeClient['inspectLocal']>>;
    failed?: boolean;
  }>();
  const [attempt, change] = useState(0);
  useEffect(() => {
    let active = true;
    if (target)
      api
        .inspectLocal(target)
        .then((data) => {
          if (active) set({ target, data });
        })
        .catch(() => {
          if (active) set({ target, failed: true });
        });
    return () => {
      active = false;
    };
  }, [target, attempt, api]);
  const result = target === status?.target ? status : undefined;
  return {
    ...result,
    refresh: () => {
      change((v) => v + 1);
    },
  };
}

export function LocalStatus({ status }: { status: ReturnType<typeof useInspection> }) {
  const { failed, data, refresh } = status;
  return (
    <section className="local-status" aria-live="polite">
      <button type="button" title="Refresh checkout status" onClick={refresh}>
        <FiRefreshCw />
      </button>
      {failed ? (
        'Reconnect the Local Agent and refresh to start.'
      ) : !data ? (
        'Checking local repository…'
      ) : (
        <>
          <strong>New worktree · {data.base.slice(0, 8)}</strong>
          {!data.check && <p>No automated checks are enabled on this PC.</p>}
          {data.changed > 0 ? (
            <details>
              <summary>
                {data.changed} local {data.changed === 1 ? 'change stays' : 'changes stay'} in the original
                folder
              </summary>
              {data.paths.map((p) => (
                <code key={p}>{p}</code>
              ))}
              {data.changed > data.paths.length && <small>Some paths omitted</small>}
            </details>
          ) : (
            <small>Working tree clean</small>
          )}
        </>
      )}
    </section>
  );
}

export function WorkingFolder({ id, api, host }: { id: string; api: CodeClient; host: string }) {
  const [path, set] = useState(''),
    [hint, show] = useState('');
  return (
    <details
      className="local-status"
      onToggle={(e) => {
        if (!e.currentTarget.open || path) return;
        show('Locating worktree…');
        api
          .location(id)
          .then((r) => {
            set(r.directory);
            show('');
          })
          .catch(() => show('Reconnect the Local Agent and try again.'));
      }}
    >
      <summary>
        <FiFolder /> Worktree on {host}
      </summary>
      <div className="folder-location">
        {path && (
          <>
            <button
              type="button"
              title="Copy worktree path"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(path);
                  show('Copied');
                } catch {
                  show('Select the path to copy it manually.');
                }
              }}
            >
              <FiCopy />
            </button>
            <code>{path}</code>
          </>
        )}
        <small role="status">{hint}</small>
      </div>
    </details>
  );
}

const issues = {
  offline: ['Agent offline', 'Reconnect the Local Agent. This review will be verified automatically.'],
  changed: [
    'Files changed',
    'The worktree differs from this saved review. Rerun checks to review the latest changes.',
  ],
  denied: ['Access unavailable', 'Check the repository grant on the Local Agent.'],
  retry: ['Waiting for agent', 'Showing the saved review while GAIA retries verification.'],
} as const;

export function worktreeIssue(state: ReturnType<typeof useWorktreeState>) {
  if (state !== 'current' && state !== 'checking') return issues[state];
}

export function useWorktreeState(
  api: CodeClient,
  id: string,
  revision: string | undefined,
  reload: number,
  version?: number,
  lightweight?: boolean,
) {
  const key = [id, revision].join(':');
  const [state, update] = useState<{ key: string; value: 'current' | keyof typeof issues }>();
  useEffect(() => {
    if (!revision) return;
    return watchLocalReview(api, id, revision, version, lightweight, (value) => update({ key, value }));
  }, [api, id, key, revision, reload, version, lightweight]);
  return !revision ? 'current' : state?.key === key ? state.value : 'checking';
}
