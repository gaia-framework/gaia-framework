import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { watchLocalReview, type CodeClient } from '@gaia-framework/code-preview-client';
import { FiChevronRight, FiCopy, FiFolder, FiRefreshCw } from 'react-icons/fi';

type Inspection = Awaited<ReturnType<CodeClient['inspectLocal']>>;

export function useInspection(api: CodeClient, target?: string, baseBranch?: string) {
  const [attempt, setAttempt] = useState(0);
  const recheck = useRef<() => void>(undefined);
  // A new request identity prevents an old inspection from enabling Send after switching back.
  const request = useMemo(() => ({ api, target, baseBranch, attempt }), [api, target, baseBranch, attempt]);
  const [status, setStatus] = useState<{
    request: typeof request;
    data?: Inspection;
    failed?: boolean;
    moved?: boolean;
    slow?: boolean;
  }>();

  useEffect(() => {
    if (!request.target) return;
    const id = request.target;
    let active = true;
    let pending = false;
    let originalBase: string | undefined;
    let timer: number | undefined;
    async function inspect() {
      if (pending) return;
      pending = true;
      timer = window.setTimeout(() => {
        if (active) setStatus({ request, slow: true });
      }, 700);
      try {
        const data = await request.api.inspectLocal(id, request.baseBranch);
        originalBase ??= data.base;
        if (active) setStatus({ request, data, moved: originalBase !== data.base });
      } catch {
        if (active) setStatus({ request, failed: true });
      } finally {
        window.clearTimeout(timer);
        pending = false;
      }
    }
    function resume() {
      if (!document.hidden && !pending) {
        setStatus(undefined);
        void inspect();
      }
    }
    void inspect();
    recheck.current = resume;
    document.addEventListener('visibilitychange', resume);
    return () => {
      active = false;
      recheck.current = undefined;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [request]);
  const result = status?.request === request ? status : undefined;
  return {
    slow: result?.slow,
    failed: result?.failed,
    moved: result?.moved,
    data: result?.moved ? undefined : result?.data,
    // A server conflict should compare against the original commit, not accept a new one.
    recheck: () => recheck.current?.(),
    refresh: () => setAttempt(v => v + 1),
  };
}

type Status = ReturnType<typeof useInspection>;

export function CheckoutPreview({ api, target, baseBranch, saved }: Readonly<{
  api: CodeClient; target: string; baseBranch?: string; saved?: Status;
}>) {
  // Inspect an unsaved branch independently so Cancel cannot change the task's expected base.
  const preview = useInspection(api, saved ? undefined : target, baseBranch);
  return <LocalStatus status={saved ?? preview} showDetails />;
}

function LocalChanges({ data }: Readonly<{ data: Inspection }>) {
  return (
    <details>
      <summary>
        {data.changed} local {data.changed === 1 ? 'change stays' : 'changes stay'} in the original folder
      </summary>
      {data.paths.map(path => <code key={path}>{path}</code>)}
      {data.changed > data.paths.length && <small>Some paths omitted</small>}
    </details>
  );
}

export function LocalStatus({ status, showDetails }: Readonly<{ status: Status; showDetails: boolean }>) {
  const { failed, moved, data, refresh } = status;
  const pending = !data && !failed && !moved;
  if (!showDetails && ((pending && !status.slow) || (data?.check && !data.changed))) return null;
  return (
    <section className="local-status" aria-live="polite" aria-label="Local checkout">
      <div>
        {pending && <span>Checking local repository…</span>}
        {failed && <span>Couldn’t check the repository. Reconnect the Local Agent and retry.</span>}
        {moved && <span>Starting branch changed. Refresh before starting.</span>}
        {showDetails && data && (
          <div className="checkout-base">
            New worktree <code title={data.base}>{data.base.slice(0, 8)}</code>
          </div>
        )}
        {showDetails && data?.changed === 0 && <div>Working tree clean</div>}
        {data && data.changed > 0 && <LocalChanges data={data} />}
        {data && !data.check && <div>No automated checks are configured on this computer.</div>}
      </div>
      {(showDetails || failed || moved) && <button type="button" title="Refresh checkout status" aria-label="Refresh checkout status"
        disabled={pending} onClick={refresh}>
        <FiRefreshCw aria-hidden="true" />
      </button>}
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
