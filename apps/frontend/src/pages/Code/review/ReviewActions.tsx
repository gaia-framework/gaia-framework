import { occurrenceKeys } from '@gaia-framework/code-preview-client/react';
import { PairingDialog } from '../access/PairingDialog';
import { actionHint } from '../access/codeAccessMessage';
import { useEffect, useState } from 'react';
import { Button, Alert, Form, Modal } from 'react-bootstrap';
import {
  watchLocalReview,
  type LocalReviewState,
  type CodeClient,
  type CodeCapabilities,
  type CodeSession,
} from '@gaia-framework/code-preview-client';

function CodeSessions({ api, close }: Readonly<{ api: CodeClient; close: () => void }>) {
  const [sessions, setSessions] = useState<{ id: string; expiresAt: string }[]>([]);
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    api
      .pairedSessions()
      .then((data) => {
        if (current) setSessions(data.devices);
      })
      .catch(() => {
        if (current) setError(true);
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [api]);
  async function disconnect() {
    if (!selected || busy) return;
    setBusy(true);
    setError(false);
    try {
      setSessions((await api.pairedSessions(selected)).devices);
      setSelected(undefined);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal className="code-modal" show onHide={close} centered scrollable>
      <Modal.Header closeButton>
        <Modal.Title>Paired Code sessions</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>Disconnect a session to block its next request. Work already running will continue.</p>
        {error && <Alert variant="warning">Couldn’t update sessions. Reopen this list to refresh it.</Alert>}
        {busy && <output className="d-block">Updating sessions…</output>}
        {!busy && !error && !sessions.length && <p>No active pairings.</p>}
        {sessions.map((item) => (
          <div
            className="d-flex flex-wrap align-items-center justify-content-between gap-2 py-2 border-top"
            key={item.id}
          >
            <div>
              <strong>Session {item.id.slice(0, 8)}</strong>
              <div className="small text-body-secondary">
                Expires {new Date(item.expiresAt).toLocaleString()}
              </div>
            </div>
            {selected === item.id ? (
              <div className="d-flex gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  variant="outline-secondary"
                  onClick={() => setSelected(undefined)}
                >
                  Cancel
                </Button>
                <Button size="sm" disabled={busy} variant="danger" onClick={disconnect}>
                  Confirm disconnect
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                disabled={busy}
                variant="outline-secondary"
                aria-label={'Disconnect session ' + item.id.slice(0, 8)}
                onClick={() => setSelected(item.id)}
              >
                Disconnect
              </Button>
            )}
          </div>
        ))}
      </Modal.Body>
      <Modal.Footer>
        <Button onClick={close}>Done</Button>
      </Modal.Footer>
    </Modal>
  );
}

export function PairCode({ api, computers = [] }: Readonly<{ api: CodeClient; computers?: string[] }>) {
  const [selected, setSelected] = useState('');
  const desktop = computers.includes(selected) ? selected : '';
  const [pair, setPair] = useState<Awaited<ReturnType<CodeClient['pair']>>>();
  const [creating, setCreating] = useState(false);
  const [manage, setManage] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      {computers.length > 0 && (
        <div className="w-100">
          <Form.Label htmlFor="code-pairing-computer">Desktop access for this pairing</Form.Label>
          <Form.Select
            id="code-pairing-computer"
            value={desktop}
            disabled={creating}
            onChange={(event) => setSelected(event.target.value)}
            aria-describedby={desktop ? 'code-desktop-notice' : undefined}
          >
            <option value="">No desktop access</option>
            {computers.map((id) => <option key={id} value={id}>{id}</option>)}
          </Form.Select>
          {desktop && (
            <Form.Text id="code-desktop-notice">
              Only pair a device you trust. It can view and control this Computer’s running desktop
              until your current access expires. Coding agents can’t take over this desktop.
            </Form.Text>
          )}
        </div>
      )}
      <Button
        variant="outline-secondary"
        disabled={creating}
        onClick={async () => {
          setCreating(true);
          try {
            setError('');
            const issued = await api.pair(desktop || undefined);
            const expires = Date.parse(issued.expiresAt);
            if (!issued.code || !Number.isFinite(expires) || expires <= Date.now()) throw new Error('Expired');
            setPair(issued);
            setSelected('');
          } catch (cause) {
            setError(actionHint(cause) ?? 'Could not create a pairing code. Sign in again and check your repository access.');
          } finally {
            setCreating(false);
          }
        }}
      >
        {desktop ? 'Pair with desktop access' : 'Pair GAIA Code'}
      </Button>
      <Button variant="outline-secondary" disabled={creating} onClick={() => setManage(true)}>
        Paired sessions
      </Button>
      {manage && <CodeSessions api={api} close={() => setManage(false)} />}
      {error && <Alert variant="warning">{error}</Alert>}
      {pair && <PairingDialog pair={pair} close={() => setPair(undefined)} />}
    </>
  );
}

const actionLabels = {
  draft: {
    title: 'Open a GitHub draft pull request',
    confirm: 'Create draft on GitHub',
    input: 'Pull request title',
    limit: 200,
  },
  push: { title: 'Push commit', confirm: 'Push this commit', input: undefined, limit: undefined },
  commit: { title: 'Commit changes', confirm: 'Commit this revision', input: 'Commit message', limit: 500 },
  comment: { title: 'Add comment', confirm: 'Save comment', input: 'Comment', limit: 4000 },
};
type ReviewAction = keyof typeof actionLabels;

function reviewNotice(state?: LocalReviewState) {
  if (state === 'changed') return 'Files changed. Rerun checks to update this review.';
  if (state === 'offline') return 'Local Agent offline. Reconnect it to verify this review.';
  if (state === 'denied') return 'Check the repository grant on the Local Agent.';
  return 'Verifying the saved worktree…';
}

function useLocalReview(api: CodeClient, session: CodeSession, caps: CodeCapabilities) {
  const r = session.review;
  const revision =
    session.state === 'review' && caps.targets.find((t) => t.id === session.targetId)?.local
      ? r?.revision
      : undefined;
  const [validation, setValidation] = useState<{ version: number; revision: string; state: LocalReviewState }>();
  const state =
    validation?.version === session.version && validation.revision === revision
      ? validation.state
      : undefined;
  useEffect(() => {
    if (!revision) return;
    const id = session.id;
    const version = session.version;
    return watchLocalReview(api, id, revision, version, caps.worktreeStatus, (state) =>
      setValidation({ version, revision, state }),
    );
  }, [api, session.id, revision, session.version, caps.worktreeStatus]);
  const current = !revision || state === 'current';
  return { current, notice: reviewNotice(state) };
}

function ReviewSummary({ session, action, stale }: Readonly<{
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
      {stale && (
        <Alert variant="warning">This review changed. Close and inspect the latest revision.</Alert>
      )}
      {hosted && session.github && (
        <Alert variant="warning">
          This sends information to GitHub. Check the repository visibility, branch and commit before
          confirming.
        </Alert>
      )}
      {action === 'commit' && (
        <small>
          The commit includes every reviewed file. Partial staging must be resolved in GAIA Code.
        </small>
      )}
      {r.files?.map((f) => (
        <div className="text-break" key={f.path}>
          {f.status} · {f.path}
        </div>
      ))}
    </>
  );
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
  const commentKey = occurrenceKeys();
  const [decision, setDecision] = useState<{ id: string; version: number }>();
  const stale = !!action && (decision?.id !== session.id || decision.version !== session.version);
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const r = session.review;
  const { current, notice } = useLocalReview(api, session, caps);
  const blocked = !current && ['commit', 'push', 'draft'].includes(action);
  if (!r || session.state !== 'review') return null;
  const publish =
    current &&
    !r.truncated &&
    r.files?.length &&
    r.checks.length &&
    r.checks.every((c) => c.status === 'passed');
  async function send(kind: string) {
    if (!r || sending || stale || blocked) return;
    setSending(true);
    setError('');
    try {
      const next = await api.action(session.id, {
        action: kind,
        requestId: crypto.randomUUID(),
        revision: r.revision,
        version: session.version,
        body: body.trim(),
      });
      setAction('');
      setBody('');
      onUpdate(next);
    } catch (cause) {
      setError(actionHint(cause) ?? 'Could not confirm the action. Review the latest status before trying again.');
      onUpdate();
    } finally {
      setSending(false);
    }
  }
  const button = (kind: ReviewAction | 'rerun', label: string) =>
    caps.actions?.includes(kind) && (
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
      {session.comments?.map((comment) => (
        <blockquote
          className="border-start ps-3"
          key={commentKey([comment.revision, comment.path, comment.line, comment.body].join(':'))}
        >
          {comment.body}
          <small className="d-block text-body-secondary">
            {comment.path} · {comment.revision === r.revision ? 'Current revision' : 'Earlier revision'}
          </small>
        </blockquote>
      ))}
      {!current && (
        <output className="text-body-secondary">
          {notice}
        </output>
      )}
      <div className="d-flex gap-2 flex-wrap">
        {button('rerun', 'Rerun checks')}
        {button('comment', 'Add comment')}
        {!!publish && session.commitRevision !== r.revision && button('commit', 'Commit')}
        {!!publish &&
          session.destination &&
          session.commitSha &&
          session.commitRevision === r.revision &&
          session.pushed !== session.commitSha &&
          button('push', 'Push')}
        {session.github &&
          !!publish &&
          session.pushed &&
          session.pushed === session.commitSha &&
          session.commitRevision === r.revision &&
          !session.pullRequest &&
          button('draft', 'Open draft PR')}
        {session.pullRequest && (
          <a href={session.pullRequest} target="_blank" rel="noreferrer">
            View draft PR
          </a>
        )}
      </div>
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
