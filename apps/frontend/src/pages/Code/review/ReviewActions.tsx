import { FailureRecovery, GitHubReview } from '@gaia-framework/code-preview-client/react';
import { actionHint } from '../access/codeAccessMessage';
import { useEffect, useState } from 'react';
import { Button, Alert, Form, Modal } from 'react-bootstrap';
import {
  watchLocalReview,
  type LocalReviewState,
  type CodeClient,
  type CodeCapabilities,
  type CodeSession,
  type Organization,
} from '@gaia-framework/code-preview-client';

const actionLabels = {
  draft: {
    title: 'Open a GitHub draft pull request',
    confirm: 'Create draft on GitHub',
    input: 'Pull request title',
    limit: 200,
  },
  push: { title: 'Push commit', confirm: 'Push this commit', input: undefined, limit: undefined },
  commit: { title: 'Commit changes', confirm: 'Commit this revision', input: 'Commit message', limit: 500 },
  comment: { title: 'Add note', confirm: 'Save note', input: 'Review note (GAIA only)', limit: 4000 },
};
type ReviewAction = keyof typeof actionLabels;

function reviewNotice(state?: LocalReviewState) {
  if (state === 'changed') return 'Files changed. Inspect the current checkout before continuing.';
  if (state === 'offline') return 'Local Agent offline. Reconnect it to verify this review.';
  if (state === 'denied') return 'Check the repository grant on the Local Agent.';
  if (state === 'retry') return 'Waiting for the Local Agent. GAIA will retry automatically.';
  return 'Checking for local changes…';
}

function useLocalReview(api: CodeClient, session: CodeSession, caps: CodeCapabilities) {
  const r = session.review;
  const revision =
    (session.state === 'review' || session.failure?.retryCheck) && caps.targets.find((t) => t.id === session.targetId)?.local
      ? r?.revision
      : undefined;
  const [validation, setValidation] = useState<{
    id: string;
    version: number;
    revision: string;
    state: LocalReviewState;
  }>();
  const state =
    validation?.id === session.id && validation.version === session.version && validation.revision === revision
      ? validation.state
      : undefined;
  useEffect(() => {
    if (!revision) return;
    const id = session.id;
    const version = session.version;
    return watchLocalReview(api, id, revision, version, caps.worktreeStatus, (state) =>
      setValidation({ id, version, revision, state }),
    );
  }, [api, session.id, revision, session.version, caps.worktreeStatus]);
  const current = !revision || state === 'current';
  return { current, notice: reviewNotice(state) };
}

function ReviewSummary({
  session,
  action,
  stale,
}: Readonly<{
  session: CodeSession;
  action: ReviewAction | '';
  stale: boolean;
}>) {
  const r = session.review;
  if (!r) return null;
  const hosted = action === 'push' || action === 'draft';
  return (
    <>
      <strong className="text-break">{hosted ? session.destination : session.repository}</strong>
      <p className="text-break mb-1">
        Branch <code>{session.branch}</code>
      </p>
      <p className="text-break font-monospace small">{hosted ? session.commitSha : r.revision}</p>
      {stale && <Alert variant="warning">This review changed. Close and inspect the latest revision.</Alert>}
      {hosted && session.github && (
        <Alert variant="warning">
          This sends information to GitHub. Check the repository visibility, branch and commit before
          confirming.
        </Alert>
      )}
      {action === 'commit' && (
        <small>The commit includes every reviewed file. Partial staging must be resolved in GAIA Code.</small>
      )}
      {r.files?.map((f) => (
        <div className="text-break" key={f.path}>
          {f.status} · {f.path}
        </div>
      ))}
    </>
  );
}

export function SessionRecovery({ session, org, disabled, api, caps, change, onUpdate }: Readonly<{
  session: CodeSession;
  org?: Organization;
  disabled: boolean;
  api: CodeClient;
  caps: CodeCapabilities;
  change: (input: Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>) => Promise<void>;
  onUpdate: (value?: CodeSession) => void;
}>) {
  const { current, notice } = useLocalReview(api, session, caps);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const canRetry = caps.canReview && session.accessMode !== 'read' && caps.actions?.includes('rerun');
  async function retry() {
    if (!current || sending || !session.review || !session.failure?.retryCheck) return;
    setSending(true);
    try {
      onUpdate(await api.action(session.id, {
        action: 'rerun', requestId: crypto.randomUUID(), version: session.version,
        revision: session.review.revision, failureId: session.failure.id,
      }));
    } catch (cause) {
      setError(actionHint(cause) ?? 'Could not confirm the check. Refresh the task to see its status.');
      onUpdate();
    } finally { setSending(false); }
  }
  return <>
    {error && <p role="alert">{error}</p>}
    <FailureRecovery session={session} org={org} disabled={disabled || sending} archive={caps.archive}
      change={change} resume={() => document.getElementById('code-request')?.focus()}
      notice={current ? undefined : notice} retry={canRetry ? retry : undefined} />
  </>;
}

export function ReviewActions({
  session,
  api,
  caps,
  onUpdate,
}: Readonly<{
  session: CodeSession;
  api: CodeClient;
  caps: CodeCapabilities;
  onUpdate: (value?: CodeSession) => void;
}>) {
  const [action, setAction] = useState<ReviewAction | ''>('');
  const labels = actionLabels[action || 'comment'];
  const [decision, setDecision] = useState<{ id: string; version: number }>();
  const stale = !!action && (decision?.id !== session.id || decision.version !== session.version);
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const r = session.review;
  const { current, notice } = useLocalReview(api, session, caps);
  const blocked = !current && ['commit', 'push', 'draft'].includes(action);
  if (!r || session.state !== 'review') return null;
  const readOnly = session.accessMode === 'read';
  const hostedControls = !readOnly && !!session.github && !!session.githubActions;
  const publish =
    current &&
    !session.mergedSha &&
    !r.truncated &&
    r.files?.length &&
    r.checks.length &&
    r.checks.every((c) => c.status === 'passed');
  async function send(kind: string) {
    if (!r || sending || stale || blocked || (readOnly && kind !== 'comment')) return;
    setSending(true);
    setError('');
    try {
      const next = await api.action(session.id, {
        action: kind,
        requestId: crypto.randomUUID(),
        revision: r.revision,
        failureId: kind === 'rerun' ? session.failure?.id : undefined,
        version: session.version,
        body: body.trim(),
      });
      setAction('');
      setBody('');
      onUpdate(next);
    } catch (cause) {
      setError(
        actionHint(cause) ?? 'Could not confirm the action. Review the latest status before trying again.',
      );
      onUpdate();
    } finally {
      setSending(false);
    }
  }
  const button = (kind: ReviewAction | 'rerun', label: string) =>
    (!readOnly || kind === 'comment') && caps.actions?.includes(kind) && (
      <Button
        disabled={sending}
        variant="outline-secondary"
        size="sm"
        onClick={() => {
          setDecision({ id: session.id, version: session.version });
          setBody('');
          setError('');
          if (kind === 'rerun') void send(kind);
          else setAction(kind);
        }}
      >
        {label}
      </Button>
    );
  return (
    <div className="my-3">
      {!current && <output className="text-body-secondary">{notice}</output>}
      <div className="d-flex gap-2 flex-wrap">
        {session.checkConfigured !== false && button('rerun', 'Rerun checks')}
        {button('comment', 'Add note')}
        {!!publish && session.commitRevision !== r.revision && button('commit', 'Commit')}
        {!hostedControls && !!publish &&
          session.destination &&
          session.commitSha &&
          session.commitRevision === r.revision &&
          session.pushed !== session.commitSha &&
          button('push', 'Push')}
        {!hostedControls && session.github &&
          !!publish &&
          session.pushed &&
          session.pushed === session.commitSha &&
          session.commitRevision === r.revision &&
          !session.pullRequest &&
          button('draft', 'Open draft PR')}
        {!hostedControls && session.pullRequest && (
          <a href={session.pullRequest} target="_blank" rel="noreferrer">
            View draft PR
          </a>
        )}
      </div>
      {hostedControls && (
        <GitHubReview session={session} api={api} canCheck={caps.ci} disabled={!current || sending} onUpdate={onUpdate} />
      )}
      {error && !action && <Alert variant="warning">{error}</Alert>}
      <Modal
        className="code-modal"
        show={!!action}
        onHide={() => !sending && setAction('')}
        centered
        scrollable
      >
        <Modal.Header closeButton>
          <Modal.Title>{labels.title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <ReviewSummary session={session} action={action} stale={stale} />
          {action !== 'push' && (
            <Form.Control
              className="mt-3"
              as="textarea"
              rows={3}
              autoFocus
              value={body}
              maxLength={labels.limit}
              placeholder={action === 'draft' ? labels.input : undefined}
              aria-label={labels.input}
              onChange={(e) => setBody(e.target.value)}
            />
          )}
          {blocked && <Alert variant="warning">{notice}</Alert>}
          {error && <Alert variant="warning">{error}</Alert>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={sending} onClick={() => setAction('')}>
            Cancel
          </Button>
          <Button
            disabled={sending || stale || blocked || (!body.trim() && action !== 'push')}
            onClick={() => void send(action)}
          >
            {labels.confirm}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
