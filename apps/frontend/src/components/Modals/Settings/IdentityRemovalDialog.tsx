import { useEffect, useState } from 'react';
import { IdentityDialogHeader } from './IdentityDialogHeader';
import { Alert, Button, Modal } from 'react-bootstrap';
import type { IdentityJournalRecord, IdentityRemovalImpact } from '@gaia-framework/browser-sdk';

interface Props {
  target: 'all' | IdentityJournalRecord;
  name: string;
  destination: string;
  busy: boolean;
  load: (id?: string, options?: { signal?: AbortSignal }) => Promise<IdentityRemovalImpact>;
  cancel: () => void;
  confirm: () => void;
}

export function IdentityRemovalDialog({ target, name, destination, busy, load, cancel, confirm }: Readonly<Props>) {
  const id = target === 'all' ? undefined : target.id;
  const [impact, setImpact] = useState<IdentityRemovalImpact>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setImpact(undefined);
    setFailed(false);
    load(id, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setImpact(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [id, load, attempt]);
  return (
    <Modal className="identity-dialog" show onHide={cancel} centered>
      <IdentityDialogHeader
        title={id ? 'Forget this entry?' : 'Reset the entire identity journal?'}
        onClose={cancel}
      />
      <Modal.Body>
        <p>
          <strong>{name}</strong> · {id ? destination : 'All destinations'}
        </p>
        {target !== 'all' && <blockquote>{target.content}</blockquote>}
        <p>Removed entries and their revisions cannot be restored.</p>
        {impact ? (
          <dl>
            <dt>Journal entries to remove</dt>
            <dd>{impact.entries}</dd>
            <dt>Dependent entries affected</dt>
            <dd>{impact.derivedEntries}</dd>
            <dt>Shared lessons affected</dt>
            <dd>{impact.sharedLessons}</dd>
            {!!impact.affectedTendencies?.length && (
              <>
                <dt>Affected tendencies</dt>
                <dd>
                  <ul>
                    {impact.affectedTendencies.map((item) => (
                      <li key={item.id}>{item.content}</li>
                    ))}
                  </ul>
                  {impact.affectedTendenciesTruncated && <p>Additional tendencies are affected.</p>}
                </dd>
              </>
            )}
          </dl>
        ) : failed ? (
          <Alert variant="danger">
            Could not load the removal preview.{' '}
            <Button variant="link" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </Button>
          </Alert>
        ) : (
          <p role="status">Checking affected entries…</p>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={cancel}>
          Cancel
        </Button>
        <Button variant="danger" disabled={!impact || busy} onClick={confirm}>
          {id ? 'Forget entry' : 'Reset journal'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
