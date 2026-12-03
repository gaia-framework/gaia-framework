import React from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import type { DisconnectModalState } from '../types';

type Props = {
  state: DisconnectModalState | null;
  providerLabel: string;
  disconnecting: boolean;

  onClose: () => void;
  onConfirm: (provider: string, providerAccountId: string, providerAccountUsername: string, authType?: string) => void;
};

const DisconnectModal: React.FC<Props> = ({ state, providerLabel, disconnecting, onClose, onConfirm }) => {
  return (
    <Modal aria-labelledby="disconnectmodal-disconnect-account" show={!!state} onHide={onClose} centered>
      <Modal.Header closeButton>
        <Modal.Title id="disconnectmodal-disconnect-account">Disconnect account</Modal.Title>
      </Modal.Header>

      <Modal.Body>
        <div className="disconnect-modal-body">
          <p className="mb-2">
            Disconnect <b>{state?.providerAccountUsername}</b> from <b>{providerLabel}</b>?
          </p>
          <p className="mb-0 text-muted">
            This account will no longer be available for connected features until you reconnect it.
          </p>
        </div>
      </Modal.Body>

      <Modal.Footer>
        <Button variant="secondary" onClick={onClose} disabled={disconnecting}>
          Cancel
        </Button>

        <Button
          variant="danger"
          onClick={() => state && onConfirm(state.provider, state.providerAccountId, state.providerAccountUsername, state.authType)}
          disabled={disconnecting}
        >
          {disconnecting ? (
            <>
              <Spinner size="sm" animation="border" className="me-2" />
              Disconnecting…
            </>
          ) : (
            'Disconnect'
          )}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default DisconnectModal;
