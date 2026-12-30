import { type ReactNode, useState, useEffect } from 'react';
import { watchLocalReview, type CodeClient } from '@gaia-framework/code-preview-client';
import { FiCopy, FiFolder, FiRefreshCw } from 'react-icons/fi';

export function useInspection(api: CodeClient, target?: string) {
  const [status, setStatus] = useState<{
    target: string;
    data?: Awaited<ReturnType<CodeClient['inspectLocal']>>;
    failed?: boolean;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    if (target)
      api
        .inspectLocal(target)
        .then((data) => {
          if (active) setStatus({ target, data });
        })
        .catch(() => {
          if (active) setStatus({ target, failed: true });
        });
    return () => {
      active = false;
    };
  }, [target, attempt, api]);
  const result = target === status?.target ? status : undefined;
  return {
    ...result,
    refresh: () => {
      setAttempt((v) => v + 1);
    },
  };
}

export function LocalStatus({ status }: Readonly<{ status: ReturnType<typeof useInspection> }>) {
  const { failed, data, refresh } = status;
  const checkoutHint = (): ReactNode => {
    if (failed) {
      return (
        'Reconnect the Local Agent and refresh to start.'
      );
    }
    if (!data) {
      return (
        'Checking local repository…'
      );
    }
    return (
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
    );
  };

  return (
    <section className="local-status" aria-live="polite">
      <button type="button" title="Refresh checkout status" onClick={refresh}>
        <FiRefreshCw />
      </button>
      {checkoutHint()}
    </section>
  );
}

export function WorkingFolder({ id, api, host }: Readonly<{ id: string; api: CodeClient; host: string }>) {
  const [path, setPath] = useState(''),
    [hint, setHint] = useState('');
  return (
    <details
      className="local-status"
      onToggle={(e) => {
        if (!e.currentTarget.open || path) return;
        setHint('Locating worktree…');
        api
          .location(id)
          .then((r) => {
            setPath(r.directory);
            setHint('');
          })
          .catch(() => setHint('Reconnect the Local Agent and try again.'));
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
                  setHint('Copied');
                } catch {
                  setHint('Select the path to copy it manually.');
                }
              }}
            >
              <FiCopy />
            </button>
            <code>{path}</code>
          </>
        )}
        <small><output>{hint}</output></small>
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
  const [state, setState] = useState<{ key: string; value: 'current' | keyof typeof issues }>();
  useEffect(() => {
    if (!revision) return;
    return watchLocalReview(api, id, revision, version, lightweight, (value) => setState({ key, value }));
  }, [api, id, key, revision, reload, version, lightweight]);
  if (!revision) return 'current';
  if (state?.key === key) return state.value;
  return 'checking';
}
