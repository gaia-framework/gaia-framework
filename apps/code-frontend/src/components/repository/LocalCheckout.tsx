import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { watchLocalReview, type CodeClient } from '@gaia-framework/code-preview-client';
import { FiChevronRight, FiCopy, FiFolder, FiRefreshCw } from 'react-icons/fi';

export function useInspection(api: CodeClient, target?: string, baseBranch?: string) {
  const [status, setStatus] = useState<{
    target: string;
    baseBranch?: string;
    data?: Awaited<ReturnType<CodeClient['inspectLocal']>>;
    failed?: boolean;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    if (target)
      api
        .inspectLocal(target, baseBranch)
        .then((data) => {
          if (active) setStatus({ target, baseBranch, data });
        })
        .catch(() => {
          if (active) setStatus({ target, baseBranch, failed: true });
        });
    return () => {
      active = false;
    };
  }, [target, baseBranch, attempt, api]);
  const result = target === status?.target && baseBranch === status?.baseBranch ? status : undefined;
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

type FolderProps = Readonly<{ id: string; api: CodeClient; host: string }>;

export function WorkingFolder(props: FolderProps) {
  const [open, setOpen] = useState(false);
  const details = useId();
  return (
    <>
      <button className="working-folder" type="button" aria-expanded={open} aria-controls={open ? details : undefined}
        title={'Working folder · ' + props.host} onClick={() => setOpen(!open)}>
        <FiFolder aria-hidden />
        <span><span>Working </span>folder</span>
        <FiChevronRight aria-hidden />
      </button>
      {open && <FolderLocation {...props} details={details} />}
    </>
  );
}

// Request the path only while the user is viewing it. Drop it when the disclosure closes.
function FolderLocation({ id, api, host, details }: FolderProps & { details: string }) {
  const location = useRef<HTMLDivElement>(null);
  const computer = host.replace(/^Local Agent · /, '');
  const [path, setPath] = useState('');
  const [hint, setHint] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api.location(id)
      .then(({ directory }) => {
        if (active) setPath(directory);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => { active = false; };
  }, [id, api, attempt]);

  useLayoutEffect(() => {
    const panel = location.current;
    if (!panel) return;
    // A wrapped path can grow once the agent replies. Only follow it if
    // the user is still at the disclosure when the response arrives.
    const trigger = panel.previousElementSibling;
    const viewport = panel.closest('.scroll');
    if (viewport && trigger && trigger.getBoundingClientRect().top >= viewport.getBoundingClientRect().bottom) return;
    panel.scrollIntoView({ block: 'nearest' });
  }, [path, failed]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(path);
      setHint('Path copied.');
    } catch {
      setHint('Select the path to copy it manually.');
    }
  }

  return (
    <div ref={location} id={details} className="folder-location">
      {path && (
        <>
          <code>{path}</code>
          <button type="button" title="Copy worktree path" aria-label="Copy worktree path" onClick={() => void copy()}>
            <FiCopy aria-hidden />
          </button>
        </>
      )}
      {failed && (
        <>
          <span>Reconnect the Local Agent to find this folder.</span>
          <button type="button" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>Retry</button>
        </>
      )}
      <output>{path ? hint || 'Task checkout on ' + computer + '.' : !failed && 'Locating worktree…'}</output>
    </div>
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
  const key = JSON.stringify([id, revision, version]);
  const [state, setState] = useState<{ key: string; value: 'current' | keyof typeof issues }>();
  useEffect(() => {
    if (!revision) return;
    return watchLocalReview(api, id, revision, version, lightweight, (value) => setState({ key, value }));
  }, [api, id, key, revision, reload, version, lightweight]);
  if (!revision) return 'current';
  if (state?.key === key) return state.value;
  return 'checking';
}
