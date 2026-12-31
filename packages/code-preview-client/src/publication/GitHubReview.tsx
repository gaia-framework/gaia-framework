import { StartingBranch, useBranches } from './StartingBranch';
import { WorkspaceSettings, type Options, type Setup } from './WorkspaceSettings';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSession } from '../CodeClient';
import { labels, nextPublication, type PublicationAction } from './nextPublication';
import { Checks } from './GitHubChecks';
import './publication.css';

function branchError(name: string, base: string) {
  if (!name) return '';
  if (name.toLowerCase() === base.toLowerCase()) return 'Choose a new branch, different from the base.';
  if (/^(?:head$|refs\/|[a-f0-9]{40}$|[a-f0-9]{64}$)/i.test(name)) return 'Choose a short branch name.';
  const valid = name.split('/').every((part) =>
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) &&
    !part.includes('..') && !part.endsWith('.') && !/\.lock$/i.test(part) &&
    !/^(?:aux|prn|con|nul|lpt\d|com\d)(?:\.|$)/i.test(part)
  );
  return valid ? '' : 'Use a name like feature/calendar. Begin each part with a letter or number.';
}

export function TaskBranchField({ value, base, onChange, disabled, setup }: Readonly<{
  setup?: Setup;
  base: string;
  value: string;
  onChange: (name: string) => void;
  disabled: boolean;
}>) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const settingsLabel = setup ? 'Workspace settings' : 'Branch settings';
  const [draft, setDraft] = useState<string>();
  const [options, setOptions] = useState<Options>({});
  const [confirmation, setConfirmation] = useState('');
  const invalid = (options.accessMode === 'full' && confirmation !== 'FULL') || (options.additionalTargetIds?.length ?? 0) > 15;
  const error = branchError(draft?.trim() ?? '', options.baseBranch ?? base);
  const editing = draft !== undefined;
  const choices = useBranches(setup, editing);
  const unavailable = setup && !choices.pending && !choices.names.includes(options.baseBranch ?? base);
  const conflict = !!draft?.trim() && choices.names.some(name => name.toLowerCase() === draft.trim().toLowerCase());
  const blocked = invalid || unavailable || conflict || (choices.pending && !!options.baseBranch);
  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!editing || !dialog) return;
    dialog.setAttribute('closedby', 'any');
    dialog.showModal?.();
    function place() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect || !dialog) return;
      const { offsetWidth: width, offsetHeight: height } = dialog;
      const top = rect.bottom + 6 + height < window.innerHeight ? rect.bottom + 6 : rect.top - height - 6;
      dialog.style.left = Math.max(10, Math.min(rect.right - width, window.innerWidth - width - 10)) + 'px';
      dialog.style.top = Math.max(10, Math.min(top, window.innerHeight - height - 10)) + 'px';
    }
    place();
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place);
    observer?.observe(dialog);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      dialog.close?.();
    };
  }, [editing]);
  function close() {
    setDraft(undefined);
    trigger.current?.focus();
  }
  function save() {
    if (error || disabled || blocked) return;
    setup?.change(options);
    onChange(draft?.trim() ?? '');
    close();
  }
  return (
    <div className="gaia-branch-options">
      <button ref={trigger} type="button" disabled={disabled} aria-haspopup="dialog"
        title={value || settingsLabel} aria-label={value ? settingsLabel + ', ' + value : settingsLabel}
        onClick={() => { setConfirmation(''); setOptions(setup?.options ?? {}); setDraft(value); }}>
        {value && <span>{value}</span>}
        <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
          {[3, 9, 15].map(x => <circle key={x} cx={x} cy="9" r="1.4" />)}
        </svg>
      </button>
      {editing && (
        <dialog ref={panel} aria-label={settingsLabel} className="gaia-branch-panel"
          onCancel={close}>
          <div>
            <strong>{settingsLabel}</strong>
            {setup ? <StartingBranch choices={choices} current={options.baseBranch ?? base}
              select={name => setOptions({ ...options, baseBranch: name === base ? undefined : name })} /> :
              <small>Start from <b>{base}</b> in a separate checkout.</small>}
            {unavailable && <small role="alert">Choose an available starting branch.</small>}
            <label className="gaia-task-branch">
              <span>Task branch</span>
              <input type="text" aria-label="Task branch" aria-invalid={!!error || conflict}
                autoCapitalize="none" autoComplete="off" spellCheck={false}
                value={draft} maxLength={128} disabled={disabled} placeholder="Automatic · gaia/…"
                onChange={event => setDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    save();
                  }
                }}
              />
              {(error || conflict) && <small role="alert">{error || "That branch already exists. Choose a new name."}</small>}
            </label>
            <small>A new branch opens in a separate checkout. Leave blank to name it automatically or in chat.</small>
            {setup?.renderCheckout?.(options.baseBranch)}
            {setup && <WorkspaceSettings setup={setup} value={options} update={setOptions} confirm={setConfirmation} confirmation={confirmation} />}
            <footer>
              <button type="button" onClick={close}>Cancel</button>
              <button type="button" disabled={!!error || disabled || !!blocked} onClick={save}>Done</button>
            </footer>
          </div>
        </dialog>
      )}
    </div>
  );
}

const confirmations = {
  push: 'Push commit',
  draft: 'Create draft PR',
  ready: 'Mark ready',
  merge: 'Confirm merge',
};

const details = {
  push: 'Send this commit to the task branch on GitHub. This can start repository workflows.',
  draft: 'Publish the title and open a draft pull request on GitHub.',
  ready: 'Request review on GitHub. This can notify reviewers and start workflows.',
  merge: 'This updates the base branch on GitHub. GitHub must report passing checks and a mergeable pull request.',
};

type Props = Readonly<{
  session: CodeSession;
  api: CodeClient;
  disabled: boolean;
  canCheck?: boolean;
  inRepositoryList?: boolean;
  onUpdate: (value?: CodeSession) => void;
}>;

function pullNumber(url?: string) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/.exec(url ?? '')?.[1];
}

function Destination({ session }: Readonly<{ session: CodeSession }>) {
  const pr = pullNumber(session.pullRequest);
  const target = session.destination?.split(' / ');
  const split = target?.length === 2 && target[1].startsWith(session.branch + ' → ');
  return (
    <dl className="gaia-publish-target">
      <dt>Repository</dt>
      <dd>{split ? target[0] : session.destination}</dd>
      {split && <><dt>Branch</dt><dd>{target[1]}</dd></>}
      {pr && <><dt>Pull request</dt><dd>#{pr}</dd></>}
      <dt>Commit</dt>
      <dd><code>{session.commitSha}</code></dd>
    </dl>
  );
}

function Confirmation({ session, api, disabled, onUpdate, action, close }: Props & Readonly<{
  action: PublicationAction;
  close: () => void;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const allowed = (action !== 'draft' || !!body.trim()) && (action !== 'merge' || body === session.branch);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function publish() {
    if (!session.review || disabled || !allowed || sendingRef.current || error) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const updated = await api.action(session.id, {
        action,
        version: session.version,
        revision: session.review.revision,
        requestId: crypto.randomUUID(),
        body: body.trim(),
      });
      close();
      onUpdate(updated);
    } catch {
      setError('Could not confirm the result. Check the branch, approvals and latest GitHub status before retrying.');
      onUpdate();
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label={labels[action]}
      className="gaia-publish-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!sending) close();
      }}
    >
      <h3>{labels[action]}</h3>
      <p>{details[action]}</p>
      <Destination session={session} />
      {action === 'draft' && (
        <label><span>Pull request title</span>
          <input maxLength={200} value={body} disabled={sending} onChange={(e) => setBody(e.target.value)} />
        </label>
      )}
      {action === 'merge' && (
        <label><span>Type <strong>{session.branch}</strong> to confirm</span>
          <input autoComplete="off" spellCheck={false} value={body} disabled={sending} onChange={(e) => setBody(e.target.value)} />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="gaia-publish-buttons">
        <button type="button" disabled={sending} onClick={close}>Cancel</button>
        <button type="button" disabled={disabled || !allowed || sending || !!error} onClick={() => void publish()}>
          {sending ? 'Confirming…' : confirmations[action]}
        </button>
      </div>
    </dialog>
  );
}

type LinkedPull = Pick<CodeSession, 'mergedSha' | 'pullRequestReady' | 'pullRequest'>;

function pullLabel(session: LinkedPull, pr: string) {
  if (session.mergedSha) return 'Merged PR #' + pr;
  return (session.pullRequestReady ? 'Pull request #' : 'Draft PR #') + pr;
}

export function PullLink({ session, repository }: Readonly<{ session: LinkedPull; repository?: string }>) {
  const pr = pullNumber(session.pullRequest);
  if (!pr) return null;
  return (
    <a className="gaia-pull-link" href={session.pullRequest} target="_blank" rel="noreferrer"
      aria-label={repository ? pullLabel(session, pr) + ' · ' + repository : undefined}>
      {pullLabel(session, pr)}
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M4 12 12 4M4 4h8v8" />
      </svg>
    </a>
  );
}

function CommitState({ session }: Readonly<{ session: CodeSession }>) {
  if (session.mergedSha) return <>Merged · {session.mergedSha.slice(0, 8)}</>;
  const sha = session.commitSha ?? session.pushed;
  if (!sha) return null;
  return <>{session.pushed === sha ? 'Pushed' : 'Committed'} · <span title={sha}>{sha.slice(0, 8)}</span></>;
}

function GitBranchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
      <circle cx="6" cy="5" r="3" />
      <circle cx="6" cy="19" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M6 8v8M18 16V9q0-4-4-4h-2m3-3-3 3 3 3" />
    </svg>
  );
}

function PublicationState({ session }: Readonly<{ session: CodeSession }>) {
  const pr = pullNumber(session.pullRequest);
  return (
    <span className="gaia-publication-state">
      <GitBranchIcon />
      <span>
        {pr ? pullLabel(session, pr) : 'GitHub'}
        <span className="gaia-publication-meta"><CommitState session={session} /></span>
      </span>
    </span>
  );
}

export function GitHubReview(props: Props) {
  const { session, disabled } = props;
  const action = nextPublication(session);
  const [decision, setDecision] = useState<string>();
  const key = JSON.stringify([session.id, session.version, session.commitSha, session.destination, action]);
  if (!session.github || !(session.commitSha || session.pushed || session.pullRequest || session.mergedSha)) return null;
  const pr = pullNumber(session.pullRequest);
  if (props.inRepositoryList && pr && !session.mergedSha && !action &&
    !(props.canCheck && session.pushed) && !session.githubMonitor) return null;
  const approvalNeeded = !action && !session.githubActions?.length && !session.mergedSha && !session.pullRequest;
  const pull = pr && props.inRepositoryList ? <span>{pullLabel(session, pr)}</span> : <PullLink session={session} />;
  const controls = (
    <div className="gaia-publication-controls">
      <div className="gaia-publication-row">
        {pr ? pull : <PublicationState session={session} />}
        {action && (
          <button className="gaia-publish-next" type="button" disabled={disabled} onClick={() => setDecision(key)}>
            {labels[action]}
          </button>
        )}
      </div>
      {session.mergedSha && <div className="gaia-publication-meta">Start a new task to publish more changes.</div>}
      {approvalNeeded && <div className="gaia-publication-meta">Check publication access in GAIA Assistant.</div>}
      {session.githubMonitor?.sha === session.pushed && session.githubMonitor &&
        <small>Check monitor · {session.githubMonitor.status}</small>}
      {props.canCheck && session.pushed && (
        <Checks key={session.id + ':' + session.pushed} api={props.api} session={session} embedded />
      )}
    </div>
  );
  return (
    <section className="gaia-github-review" aria-label="GitHub publication">
      {pr && !props.inRepositoryList ? (
        <details
          key={session.id + ':' + session.pullRequest}
          className="gaia-pull-details"
          onToggle={(event) => {
            if (event.currentTarget.open) event.currentTarget.scrollIntoView?.({ block: 'nearest' });
          }}
        >
          <summary>
            <PublicationState session={session} />
            <span className="gaia-pull-toggle">
              Details
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M6 3l5 5-5 5" />
              </svg>
            </span>
          </summary>
          {controls}
        </details>
      ) : controls}
      {action && decision === key && (
        <Confirmation {...props} action={action} close={() => setDecision(undefined)} />
      )}
    </section>
  );
}
