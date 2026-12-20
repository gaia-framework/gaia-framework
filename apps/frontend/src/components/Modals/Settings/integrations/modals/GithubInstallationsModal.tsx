import React from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { FiCheck } from 'react-icons/fi';
import { useTheme } from '../../../../../hooks/useTheme';
import type { ConnectedAccount } from '../types';
import InstallationIcon from '../components/InstallationIcon';

type Props = {
  show: boolean;
  installations: Installation[];
  error?: string;
  connected: ConnectedAccount[];
  linkingInstallationId: string | null;
  canLink: boolean;
  onClose: () => void;
  onExited?: () => void;
  onInstall?: () => void;
  onLink: (installationId: string, accountLogin: string, accountType?: string) => void;
};

type Installation = {
  id?: number | string;
  installationId?: number | string;
  accountLogin: string;
  accountType?: string;
};

function installationKey(installation: Installation) {
  return String(installation.id ?? installation.installationId ?? '');
}

type InstallationListProps = Pick<Props, 'installations' | 'canLink' | 'linkingInstallationId' | 'onLink'> & {
  linked: ReadonlySet<string>;
};

function pickerDescription(installations: Installation[], linked: ReadonlySet<string>, canLink: boolean) {
  if (!canLink) return 'GitHub App installation linking is unavailable on this server.';
  if (!installations.length) {
    return 'No installations available. Check that the GitHub App is installed on the account you want to use.';
  }

  if (installations.every(item => linked.has(installationKey(item)))) {
    return 'All available installations are linked to GAIA.';
  }

  return 'Link an installation to add it to your connected accounts.';
}

function InstallationList({ installations, linked, canLink, linkingInstallationId, onLink }: InstallationListProps) {
  const [query, setQuery] = React.useState('');
  const filter = query.trim().toLowerCase();
  const visible = installations.filter(item => item.accountLogin.toLowerCase().includes(filter));

  if (!installations.length) return null;

  return (
    <>
      {installations.length > 6 && (
        <Form.Control
          type="search"
          aria-label="Search installations"
          placeholder="Search by account name"
          value={query}
          disabled={!!linkingInstallationId}
          onChange={event => setQuery(event.target.value)}
        />
      )}
      {!visible.length && <output className="mt-3">No accounts match your search.</output>}
      <ul className="discovery-installations-list" aria-label="GitHub installations">
        {visible.map(installation => {
          const id = installationKey(installation);
          const { accountLogin, accountType } = installation;
          const linking = linkingInstallationId === id;

          return (
            <li key={id || accountLogin} className="discovery-installation-item">
              <InstallationIcon accountType={accountType} />
              <div className="discovery-installation-title">
                <strong>{accountLogin}</strong>
                {accountType && <span className="installation-type">{accountType === 'User' ? 'Personal' : accountType}</span>}
              </div>
              {id && linked.has(id) ? (
                <span className="linked-pill"><FiCheck aria-hidden="true" />Linked</span>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  aria-label={`${linking ? 'Linking' : 'Link'} ${accountLogin}`}
                  aria-busy={linking}
                  disabled={!canLink || !!linkingInstallationId || !id}
                  onClick={() => onLink(id, accountLogin, accountType)}
                >
                  {linking ? <Spinner size="sm" animation="border" /> : 'Link'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

const GithubInstallationsModal: React.FC<Props> = ({
  show,
  installations,
  error,
  connected,
  linkingInstallationId,
  canLink,
  onClose,
  onExited,
  onInstall,
  onLink,
}) => {
  const { theme } = useTheme();
  const titleId = React.useId();
  const descriptionId = React.useId();
  const linking = installations.find(item => installationKey(item) === linkingInstallationId);
  const linked = new Set(connected
    .filter(account => account.provider === 'github' && account.authType === 'app_installation')
    .map(account => account.providerAccountId)
    .filter((id): id is string => !!id));

  return (
    <Modal
      show={show}
      onHide={() => { if (!linkingInstallationId) onClose(); }}
      onExited={onExited}
      restoreFocus={!onExited}
      centered
      data-bs-theme={theme}
      scrollable
      className={`settings-nested-modal github-installations-modal ${theme}`}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <Modal.Header closeButton={!linkingInstallationId}>
        <Modal.Title id={titleId}>GitHub App installations</Modal.Title>
      </Modal.Header>

      <Modal.Body>
        <p id={descriptionId} className="discovery-description">
          {pickerDescription(installations, linked, canLink)}
        </p>
        {error && <Alert variant="danger">{error}</Alert>}
        <output className="visually-hidden">{linking && `Linking ${linking.accountLogin}…`}</output>
        <InstallationList
          installations={installations}
          linked={linked}
          linkingInstallationId={linkingInstallationId}
          canLink={canLink}
          onLink={onLink}
        />
      </Modal.Body>

      <Modal.Footer>
        <Button variant="secondary" disabled={linkingInstallationId !== null} onClick={onClose}>
          Close
        </Button>
        {canLink && !installations.length && onInstall && (
          <Button variant="primary" onClick={onInstall}>Install App</Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

export default GithubInstallationsModal;
