import React from 'react';
import { Alert, Button, Modal, Spinner } from 'react-bootstrap';
import { useTheme } from '../../../../../hooks/useTheme';
import type { ConnectedAccount } from '../types';

type Props = {
  show: boolean;
  installations: any[];
  error?: string;
  connected: ConnectedAccount[];
  linkingInstallationId: string | null;
  canLink?: boolean;

  onClose: () => void;
  onLink: (installationId: string, accountLogin: string, accountType?: string) => void;
};

const GithubInstallationsModal: React.FC<Props> = ({
  show,
  installations,
  error,
  connected,
  linkingInstallationId,
  canLink = true,
  onClose,
  onLink,
}) => {
  const { theme } = useTheme();
  const titleId = React.useId();

  return (
    <Modal
      show={show}
      onHide={() => { if (!linkingInstallationId) onClose(); }}
      centered
      scrollable
      className={`settings-nested-modal github-installations-modal ${theme}`}
      aria-labelledby={titleId}
    >
      <Modal.Header closeButton={!linkingInstallationId}>
        <Modal.Title id={titleId}>Available GitHub App Installations</Modal.Title>
      </Modal.Header>

      <Modal.Body>
        {!canLink && <p>GitHub App installation linking is unavailable on this server.</p>}

        {error && <Alert variant="danger">{error}</Alert>}
        {installations.length === 0 ? (
          <div>No installations found.</div>
        ) : (
          <ul className="discovery-installations-list">
            {installations.map((inst) => {
              const installationId = String(inst.id ?? inst.installationId);

              const isLinked = connected.some(
                (acc) =>
                  acc.provider === 'github' &&
                  acc.authType === 'app_installation' &&
                  acc.providerAccountId === installationId
              );

              return (
                <li key={installationId} className="discovery-installation-item">
                  <div className="discovery-installation-left">
                    <div className="discovery-installation-title">
                      <b>{inst.accountLogin}</b>{' '}
                      <span className="text-muted">({inst.accountType})</span>
                    </div>
                  </div>

                  <div className="discovery-installation-right">
                    {isLinked ? (
                      <span className="linked-pill">Linked</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        aria-label={`${linkingInstallationId === installationId ? 'Linking' : 'Link'} ${inst.accountLogin}`}
                        aria-busy={linkingInstallationId === installationId}
                        disabled={!canLink || linkingInstallationId !== null}
                        onClick={() => onLink(installationId, inst.accountLogin, inst.accountType)}
                      >
                        {linkingInstallationId === installationId ? (
                          <Spinner size="sm" animation="border" />
                        ) : (
                          'Link'
                        )}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Modal.Body>

      <Modal.Footer>
        <Button variant="secondary" disabled={linkingInstallationId !== null} onClick={onClose}>
          Close
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default GithubInstallationsModal;
