import { useEffect, useState } from 'react';
import { Alert, Button, Modal } from 'react-bootstrap';
import { accessMessage, trustedCodeOrigin, type CodeClient } from '@gaia-framework/code-preview-client';
import { env } from '../../../config/env';
import { actionHint } from './codeAccessMessage';

/** Approval is always explicit, even if the opener already knows the configured origin. */
export function AuthorizeCode({ api }: Readonly<{ api: CodeClient }>) {
  const origin = trustedCodeOrigin(env.CODE_ORIGIN);
  const [request, setRequest] = useState<{ state: string; source: Window }>();
  const [status, setStatus] = useState<'idle' | 'sending' | 'error' | 'done'>('idle');
  const [hint, setHint] = useState<string>();
  useEffect(() => {
    if (!origin || origin === location.origin || !window.opener || status === 'done' || request) return;
    const listen = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== window.opener) return;
      const state = accessMessage(event, window.opener, origin, 'gaia.code.request');
      if (state) setRequest({ state, source: window.opener });
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [origin, status, request]);
  if (!request || !origin || status === 'done') return null;
  const reply = (code?: string) => {
    if (window.opener !== request.source || request.source.closed) {
      setStatus('error');
      return;
    }
    request.source.postMessage({ type: 'gaia.code.response', state: request.state, code }, origin);
    setStatus('done');
    window.close();
  };
  const approve = async () => {
    setStatus('sending');
    try {
      reply((await api.pair()).code);
    } catch (cause) {
      setHint(actionHint(cause));
      setStatus('error');
    }
  };
  const cancel = () => {
    if (status !== 'sending') reply();
  };
  return (
    <Modal className="code-modal" show centered onHide={cancel}>
      <Modal.Header>
        <Modal.Title>Connect GAIA Code?</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>
          Continue only if you opened <strong className="text-break">{origin}</strong> yourself.
        </p>
        <p>
          This tab can access approved repositories, including edits and commands where enabled. Your server
          sets the time limit and may renew access while you work. Manage access under Devices → Paired devices.
        </p>
        {status === 'error' && (
          <Alert variant="warning">
            {hint ?? 'Couldn’t connect. Close this window and try again from GAIA Code.'}
          </Alert>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" disabled={status === 'sending'} onClick={cancel}>
          Cancel
        </Button>
        <Button disabled={status !== 'idle'} onClick={approve}>
          Allow access
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
