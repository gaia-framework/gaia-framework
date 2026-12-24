import { config } from '../../config/config';
import { useEffect, useState } from 'react';
import { Button, Alert, Form, Modal } from 'react-bootstrap';
import {
  watchLocalReview,
  type LocalReviewState,
  type CodeClient,
  type CodeCapabilities,
  type CodeSession,
} from '@gaia-framework/code-preview-client';

function CodeSessions({ api, close }: { api: CodeClient; close: () => void }) {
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
        {busy && <div role="status">Updating sessions…</div>}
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

export function PairCode({ api }: { api: CodeClient }) {
  const endpoint = new URL(config.apiBaseUrl + config.apiBasePath, window.location.origin).href;
  const [pair, setPair] = useState<Awaited<ReturnType<CodeClient['pair']>>>();
  const [creating, setCreating] = useState(false);
  const [manage, setManage] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!pair) return;
    const timer = setTimeout(() => setPair(undefined), Math.max(0, Date.parse(pair.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [pair]);
  return (
    <>
      <Button
        variant="outline-secondary"
        disabled={creating}
        onClick={async () => {
          setCreating(true);
          try {
            setError(false);
            const issued = await api.pair();
            if (!issued.code || !(Date.parse(issued.expiresAt) > Date.now())) throw new Error('Expired');
            setPair(issued);
          } catch {
            setError(true);
          } finally {
            setCreating(false);
          }
        }}
      >
        Pair GAIA Code
      </Button>
      <Button variant="outline-secondary" onClick={() => setManage(true)}>
        Paired sessions
      </Button>
      {manage && <CodeSessions api={api} close={() => setManage(false)} />}
      {error && (
        <Alert variant="warning">
          Could not create a pairing code. Sign in again and check your repository access.
        </Alert>
      )}
      <Modal className="code-modal" show={!!pair} onHide={() => setPair(undefined)} centered>
        <Modal.Header closeButton>
          <Modal.Title>Pair GAIA Code</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>
            In GAIA Code, choose <strong>Pair with GAIA</strong> and enter these details on your device.
          </p>
          <Form.Group controlId="code-pair-server" className="mb-3">
            <Form.Label>Server address</Form.Label>
            <Form.Control
              as="textarea"
              rows={2}
              readOnly
              value={endpoint}
              onFocus={(e) => e.target.select()}
            />
          </Form.Group>
          <Form.Group controlId="code-pair-secret" className="mb-2">
            <Form.Label>Pairing code</Form.Label>
            <Form.Control
              className="font-monospace"
              autoComplete="off"
              spellCheck={false}
              readOnly
              value={pair?.code ?? ''}
              onFocus={(e) => e.target.select()}
            />
          </Form.Group>
          <p className="small text-body-secondary">
            Use once before <strong>{pair && new Date(pair.expiresAt).toLocaleTimeString()}</strong>. Keep
            this code private. It grants access to approved repositories, including editing and command
            execution where enabled.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <Button onClick={() => setPair(undefined)}>Done</Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}

export function ReviewActions({
  session,
  api,
  caps,
  onUpdate,
}: {
  session: CodeSession;
  api: CodeClient;
  caps: CodeCapabilities;
  onUpdate: (value?: CodeSession) => void;
}) {
  const [action, setAction] = useState('');
  const [decision, bind] = useState<{ id: string; version: number }>();
  const stale = !!action && (decision?.id !== session.id || decision.version !== session.version);
  const hosted = action === 'push' || action === 'draft';
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const r = session.review;
  const revision =
    session.state === 'review' && caps.targets.find((t) => t.id === session.targetId)?.local
      ? r?.revision
      : undefined;
  const [validation, update] = useState<{ version: number; revision: string; state: LocalReviewState }>();
  const state =
    validation?.version === session.version && validation.revision === revision
      ? validation.state
      : undefined;
  useEffect(() => {
    if (!revision) return;
    const id = session.id;
    const version = session.version;
    return watchLocalReview(api, id, revision, version, caps.worktreeStatus, (state) =>
      update({ version, revision, state }),
    );
  }, [api, session.id, revision, session.version, caps.worktreeStatus]);
  const current = !revision || state === 'current';
  const notice =
    state === 'changed'
      ? 'Files changed. Rerun checks to update this review.'
      : state === 'offline'
        ? 'Local Agent offline. Reconnect it to verify this review.'
        : state === 'denied'
          ? 'Check the repository grant on the Local Agent.'
          : 'Verifying the saved worktree…';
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
    } catch {
      setError('Could not confirm the action. Review the latest status before trying again.');
      onUpdate();
    } finally {
      setSending(false);
    }
  }
  const button = (kind: string, label: string) =>
    caps.actions?.includes(kind) && (
      <Button
        disabled={sending}
        variant="outline-secondary"
        size="sm"
        onClick={() => {
          bind({ id: session.id, version: session.version });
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
      {session.comments?.map((comment, i) => (
        <blockquote className="border-start ps-3" key={i}>
          {comment.body}
          <small className="d-block text-body-secondary">
            {comment.path} · {comment.revision === r.revision ? 'Current revision' : 'Earlier revision'}
          </small>
        </blockquote>
      ))}
      {!current && (
        <p role="status" className="text-body-secondary">
          {notice}
        </p>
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
          <Modal.Title>
            {action === 'draft'
              ? 'Open a GitHub draft pull request'
              : action === 'push'
                ? 'Push commit'
                : action === 'commit'
                  ? 'Commit changes'
                  : 'Add comment'}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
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
          {action !== 'push' && (
            <Form.Control
              className="mt-3"
              as="textarea"
              rows={3}
              autoFocus
              value={body}
              maxLength={action === 'draft' ? 200 : action === 'commit' ? 500 : 4000}
              placeholder={action === 'draft' ? 'Pull request title' : undefined}
              aria-label={
                action === 'draft' ? 'Pull request title' : action === 'commit' ? 'Commit message' : 'Comment'
              }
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
            {action === 'draft'
              ? 'Create draft on GitHub'
              : action === 'push'
                ? 'Push this commit'
                : action === 'commit'
                  ? 'Commit this revision'
                  : 'Save comment'}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
