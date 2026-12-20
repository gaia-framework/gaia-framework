import React from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import type { DisconnectModalState } from '../types';
import { useTheme } from '../../../../../hooks/useTheme';
import { connectionLabel } from '../utils';

type Props = {
  state: DisconnectModalState | null;
  providerLabel: string;
  disconnecting: boolean;

  onClose: () => void;
  onConfirm: (provider: string, providerAccountId: string, providerAccountUsername: string, authType?: string) => void;
};

const DisconnectModal: React.FC<Props> = ({ state, providerLabel, disconnecting, onClose, onConfirm }) => {
  const { theme } = useTheme();
  const github = state?.provider === 'github';
  const authorization = github && state.authType === 'app_oauth';
  const installation = github && state.authType === 'app_installation';
  const confirmLabel = authorization ? 'Remove authorization' : 'Disconnect';

  return (
    <Modal
      show={!!state}
      onHide={disconnecting ? undefined : onClose}
      centered
      data-bs-theme={theme}
      className={`settings-nested-modal integration-disconnect-modal ${theme}`}
      aria-labelledby="disconnectmodal-disconnect-account"
      aria-describedby="disconnectmodal-description"
    >
      <Modal.Header closeButton={!disconnecting}>
        <Modal.Title id="disconnectmodal-disconnect-account">
          {authorization ? 'Remove GitHub authorization?' : 'Disconnect account?'}
        </Modal.Title>
      </Modal.Header>

      <Modal.Body id="disconnectmodal-description">
        <div className="disconnect-modal-body text-break">
          <p className="mb-2">
            <strong>{state?.providerAccountUsername}</strong> · {providerLabel}
            {github && <> · {connectionLabel(state.authType)}</>}
          </p>
          <p className="mb-0 text-muted">
            {authorization && 'Installations stay linked, but GAIA may lose access to repositories that use this authorization. To restore access, you may need to authorize GitHub again, then disconnect and relink affected installations.'}
            {installation && 'GAIA will disconnect this installation. The app will stay installed on GitHub.'}
            {!authorization && !installation && 'GAIA will lose access through this connection until you reconnect it.'}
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
              {authorization ? 'Removing…' : 'Disconnecting…'}
            </>
          ) : (
            confirmLabel
          )}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default DisconnectModal;
