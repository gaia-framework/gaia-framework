import type { CodeClient, CodeDevice } from '@gaia-framework/code-preview-client';
import { useEffect, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import { FiMonitor } from 'react-icons/fi';
import { PairingDialog } from './PairingDialog';
import { actionHint } from './codeAccessMessage';

function deviceName(item: CodeDevice) {
  const platform = new Map([
    ['web', 'Web browser'], ['windows', 'Windows'], ['ios', 'iPhone'],
    ['ipados', 'iPad'], ['macos', 'Mac'], ['android', 'Android'],
  ]).get(item.platform ?? '');
  const name = item.label || platform || 'Session ' + item.id.slice(0, 8);
  return platform && !name.toLowerCase().includes(platform.toLowerCase()) ? name + ' · ' + platform : name;
}

function CodeSessions({ api, close }: Readonly<{ api: CodeClient; close: () => void }>) {
  const [sessions, setSessions] = useState<CodeDevice[]>([]);
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [untilRemoved, setUntilRemoved] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState('');
  useEffect(() => {
    let current = true;
    api
      .pairedSessions()
      .then((data) => {
        if (current) setSessions(data.devices);
      })
      .catch(() => {
        if (current) setError('Couldn’t load devices. Check your connection and refresh.');
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [api]);
  async function update(action: () => ReturnType<CodeClient['pairedSessions']>, success: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setSessions((await action()).devices);
      setSelected(undefined);
      setMessage(success);
      setUntilRemoved(new Set());
    } catch (cause) {
      setError(actionHint(cause) ?? 'Couldn’t update devices. Refresh the list and check your connection.');
    } finally {
      setBusy(false);
    }
  }
  function approve(item: CodeDevice) {
    const pending = item.state === 'pending';
    return update(
      () => api.approveDevice(item.id, item.verificationCode, pending ? untilRemoved.has(item.id) : undefined),
      pending ? 'Device approved. Return to GAIA Code.' : 'Access verified. Return to GAIA Code and retry your action.',
    );
  }
  return (
    <Modal className="code-modal" show onHide={close} centered scrollable aria-labelledby="paired-title">
      <Modal.Header closeButton>
        <Modal.Title id="paired-title">Paired devices</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>Disconnecting blocks further access. To stop work in progress, open the task and choose Stop.</p>
        {error && <Alert variant="warning">{error}</Alert>}
        {message && <Alert role="status" variant="success">{message}</Alert>}
        {busy && <output className="d-block">Updating sessions…</output>}
        {!busy && !error && !sessions.length && <p>No active pairings.</p>}
        {sessions.map((item) => (
          <div
            className="d-flex flex-wrap align-items-center justify-content-between gap-2 py-2 border-top"
            key={item.id}
          >
            <div>
              <strong className="text-break">{deviceName(item)}</strong>
              {item.state === 'trusted' && item.lastUsedAt && (
                <div className="small text-body-secondary">Last used {new Date(item.lastUsedAt).toLocaleString()}</div>
              )}
              <div className="small text-body-secondary">
                {item.untilRemoved && 'Until removed'}
                {!item.untilRemoved && <>{item.state === 'pending' ? 'Approve by ' : 'Expires '}{new Date(item.expiresAt).toLocaleString()}</>}
              </div>
            </div>
            {item.state === 'pending' && (
              <div className="w-100 border rounded-3 p-3">
                <div>Only approve if your device shows this code.</div>
                <strong className="font-monospace fs-4">{item.verificationCode}</strong>
                {item.canStayUntilRemoved && (
                  <Form.Check className="mt-2" id={'until-' + item.id} disabled={busy}
                    label="Stay signed in until removed" checked={untilRemoved.has(item.id)}
                    onChange={event => {
                      const next = new Set(untilRemoved);
                      if (event.target.checked) next.add(item.id);
                      else next.delete(item.id);
                      setUntilRemoved(next);
                    }} />
                )}
                {untilRemoved.has(item.id) && (
                  <div className="small text-body-secondary">No inactivity timeout. Use only on a trusted device.</div>
                )}
              </div>
            )}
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
                <Button size="sm" disabled={busy} variant="danger" onClick={() => void update(() => api.pairedSessions(item.id), 'Device removed.')}>
                  {item.state === 'pending' ? 'Confirm decline' : 'Confirm disconnect'}
                </Button>
              </div>
            ) : (
              <div className="d-flex gap-2">
                {item.state && (
                  <Button size="sm" disabled={busy} onClick={() => void approve(item)}
                    variant={item.state === 'pending' ? 'primary' : 'outline-secondary'}>
                    {item.state === 'pending' ? 'Approve device' : 'Verify again'}
                  </Button>
                )}
              <Button
                size="sm"
                disabled={busy}
                variant="outline-secondary"
                aria-label={(item.state === 'pending' ? 'Decline ' : 'Disconnect ') + deviceName(item)}
                onClick={() => setSelected(item.id)}
              >
                {item.state === 'pending' ? 'Decline' : 'Disconnect'}
              </Button>
              </div>
            )}
          </div>
        ))}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" disabled={busy} onClick={() => void update(() => api.pairedSessions(), '')}>
          Refresh
        </Button>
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
        Paired devices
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
