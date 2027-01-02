import { useEffect, useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { FiCheck, FiClock, FiCopy, FiEye, FiEyeOff } from 'react-icons/fi';
import { config } from '../../../config/config';

type Pairing = { code: string; expiresAt: string };

function CopyButton({ label, value }: Readonly<{ label: string; value: string }>) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  useEffect(() => {
    if (status === 'idle') return;
    const timer = window.setTimeout(() => setStatus('idle'), 3500);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch {
      setStatus('manual');
    }
  }

  return (
    <>
      <Button variant="outline-secondary" size="sm" aria-label={`Copy ${label}`} onClick={copy}>
        {status === 'copied' ? <FiCheck /> : <FiCopy />}
        {status === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <output className={status === 'manual' ? 'small w-100' : 'visually-hidden'}>
        {status === 'copied' && `Copied ${label}.`}
        {status === 'manual' && 'Select the field and copy manually.'}
      </output>
    </>
  );
}

export function PairingDialog({ pair, close }: Readonly<{ pair: Pairing; close: () => void }>) {
  const endpoint = new URL(config.apiBaseUrl + config.apiBasePath, window.location.origin).href;
  const [visible, setVisible] = useState(false);
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil((Date.parse(pair.expiresAt) - now) / 1000));
  const expired = !remaining;
  useEffect(() => {
    if (expired) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 1000);
    const deadline = window.setTimeout(update, Math.max(0, Date.parse(pair.expiresAt) - Date.now()));
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(deadline);
      document.removeEventListener('visibilitychange', update);
    };
  }, [expired, pair.expiresAt]);

  return (
    <Modal
      className="code-modal code-pairing"
      show
      onHide={close}
      centered
      scrollable
      aria-labelledby="pair-title"
    >
      <Modal.Header closeButton>
        <Modal.Title id="pair-title">Pair GAIA Code</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {expired ? (
          <output className="d-block mb-3">
            This code has expired. Close this window and select Pair GAIA Code to get a new one.
          </output>
        ) : (
          <>
            <p>Open GAIA Code on your device and enter the server address and pairing code.</p>
            <Form.Group controlId="code-pair-server" className="mb-3">
              <div className="code-pair-label">
                <Form.Label>Server address</Form.Label>
                <CopyButton value={endpoint} label="server address" />
              </div>
              <Form.Control
                as="textarea"
                rows={2}
                readOnly
                value={endpoint}
                onFocus={(e) => e.target.select()}
              />
            </Form.Group>
            <Form.Group controlId="code-pair-secret">
              <div className="code-pair-label">
                <Form.Label>Pairing code</Form.Label>
                <Button
                  variant="outline-secondary"
                  size="sm"
                  onClick={() => setVisible((current) => !current)}
                  aria-label={visible ? 'Hide pairing code' : 'Show pairing code'}
                >
                  {visible ? <FiEyeOff /> : <FiEye />}
                  {visible ? 'Hide' : 'Show'}
                </Button>
                <CopyButton value={pair.code} label="pairing code" />
              </div>
              <Form.Control
                as={visible ? 'textarea' : 'input'}
                type={visible ? undefined : 'password'}
                className="font-monospace"
                autoComplete="off"
                spellCheck={false}
                readOnly
                value={pair.code}
                onFocus={(e) => e.target.select()}
              />
            </Form.Group>
            <div role="timer" className="code-pair-time">
              <FiClock /> Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
            </div>
            <p className="small text-body-secondary mb-0">
              Keep this one-time code private. It grants access to approved repositories, including edits and
              commands where enabled. If you chose to stay signed in, open Paired devices next and match the code.
            </p>
          </>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button onClick={close}>Done</Button>
      </Modal.Footer>
    </Modal>
  );
}
