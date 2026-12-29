import type { CodeClient } from '@gaia-framework/code-preview-client';
import { useEffect, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import { FiMonitor } from 'react-icons/fi';
import { PairingDialog } from './PairingDialog';
import { actionHint } from './codeAccessMessage';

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
    <Modal className="code-modal" show onHide={close} centered scrollable aria-labelledby="paired-title">
      <Modal.Header closeButton>
        <Modal.Title id="paired-title">Paired Code sessions</Modal.Title>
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

export function PairCode({
  api,
  computers = [],
}: Readonly<{
  api: CodeClient;
  computers?: string[];
}>) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const desktop = computers.includes(selected) ? selected : '';
  const [pair, setPair] = useState<Awaited<ReturnType<CodeClient['pair']>>>();
  const [creating, setCreating] = useState(false);
  const [manage, setManage] = useState(false);
  const [error, setError] = useState('');
  const controls = (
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
            {computers.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </Form.Select>
          {desktop && (
            <Form.Text id="code-desktop-notice">
              Only pair a device you trust. It can view and control this Computer’s running desktop until your
              current access expires. Coding agents can’t take over this desktop.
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
            if (!issued.code || !Number.isFinite(expires) || expires <= Date.now())
              throw new Error('Expired');
            setPair(issued);
            setSelected('');
          } catch (cause) {
            setError(
              actionHint(cause) ??
                'Could not create a pairing code. Sign in again and check your repository access.',
            );
          } finally {
            setCreating(false);
          }
        }}
      >
        {desktop ? 'Pair with desktop access' : 'Pair GAIA Code'}
      </Button>
      <Button
        variant="outline-secondary"
        disabled={creating}
        onClick={() => {
          setSelected('');
          setError('');
          setManage(true);
        }}
      >
        Paired sessions
      </Button>
      {error && <Alert variant="warning">{error}</Alert>}
    </>
  );

  function close() {
    if (creating) return;
    setOpen(false);
    setSelected('');
    setError('');
  }

  return (
    <>
      <Button variant="outline-secondary" onClick={() => setOpen(true)}>
        <FiMonitor aria-hidden="true" /> Devices
      </Button>
      <Modal
        className="code-modal"
        show={open && !manage && !pair}
        onHide={close}
        centered
        aria-labelledby="devices-title"
      >
        <Modal.Header closeButton={!creating}>
          <Modal.Title id="devices-title">Connect GAIA Code</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>Pair a Code client with this account or review and disconnect existing sessions.</p>
          <div className="d-flex align-items-center flex-wrap gap-2">{controls}</div>
        </Modal.Body>
      </Modal>
      {manage && <CodeSessions api={api} close={() => setManage(false)} />}
      {pair && <PairingDialog pair={pair} close={() => setPair(undefined)} />}
    </>
  );
}
