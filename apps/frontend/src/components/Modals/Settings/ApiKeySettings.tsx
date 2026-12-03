import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Spinner, Table } from 'react-bootstrap';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import { toast } from 'react-toastify';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import './ApiKeySettings.css';

interface ApiKey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

const ApiKeySettings: React.FC = () => {
  const { userService } = useServices();
  const { theme } = useTheme();
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [createdKeyCopied, setCreatedKeyCopied] = useState(false);

  const fetchKeys = useCallback(async () => {
    setLoading(true);
    try {
      const keys = await userService.getApiKeys();
      setApiKeys(keys);
    } catch {
      toast.error('Failed to fetch API keys.');
    } finally {
      setLoading(false);
    }
  }, [userService]);

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return;
    setCreating(true);
    try {
      const response = await userService.createApiKey(newKeyName.trim());
      setCreatedKey(response.apiKey);
      setCreatedKeyCopied(false);
      toast.success('API key created!');
      setNewKeyName('');
      void fetchKeys();
    } catch {
      toast.error('Failed to create API key.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await userService.revokeApiKey(id);
      toast.success('API key revoked.');
      void fetchKeys();
    } catch {
      toast.error('Failed to revoke API key.');
    }
  };

  useEffect(() => {
    void fetchKeys();
  }, [fetchKeys]);

  const handleCopyCreatedKey = async () => {
    if (!createdKey) return;

    try {
      await navigator.clipboard.writeText(createdKey);
      setCreatedKeyCopied(true);
      toast.success('API key copied to clipboard.');
    } catch {
      toast.error('Could not copy the API key. Select it and copy it manually.');
    }
  };

  return (
    <div className={`api-key-settings ${theme}`}>
      <div className="api-key-settings__header">
        <h2 className="settings-panel-title">API Keys</h2>
        <p>Create keys for the CLI, SDKs, and trusted external clients.</p>
      </div>

      <div className="api-key-settings__create">
        <Form.Group controlId="newApiKeyName">
          <Form.Label>New API key name</Form.Label>
          <Form.Control
            type="text"
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="e.g. CLI key"
          />
        </Form.Group>
        <Button
          variant="primary"
          disabled={creating || !newKeyName.trim()}
          onClick={handleCreateKey}
        >
          {creating ? 'Creating...' : 'Create API Key'}
        </Button>
      </div>

      {createdKey && (
        <div className="api-key-reveal" role="status" aria-live="polite">
          <div className="api-key-reveal__heading">
            <div>
              <strong>Copy your new API key now</strong>
              <p>It will not be shown again after you leave this view.</p>
            </div>
            <Button variant="outline-primary" size="sm" onClick={() => void handleCopyCreatedKey()}>
              <ContentCopyOutlinedIcon aria-hidden="true" />
              {createdKeyCopied ? 'Copied' : 'Copy key'}
            </Button>
          </div>
          <code>{createdKey}</code>
        </div>
      )}

      <hr />

      {loading ? (
        <div className="api-key-settings__loading">
          <Spinner animation="border" size="sm" />
          <span>Loading API keys...</span>
        </div>
      ) : (
        <div className="settings-card api-key-table-wrapper">
          <Table responsive className="api-key-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Created</th>
                <th>Last used</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {apiKeys.map((key) => (
                <tr key={key.id}>
                  <td data-label="Name">{key.name}</td>
                  <td data-label="Created">{new Date(key.createdAt).toLocaleString()}</td>
                  <td data-label="Last used">{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : 'No recorded use'}</td>
                  <td data-label="Actions">
                    <Button variant="outline-danger" size="sm" aria-label={`Revoke ${key.name}`} onClick={() => handleRevoke(key.id)}>
                      Revoke
                    </Button>
                  </td>
                </tr>
              ))}
              {apiKeys.length === 0 && (
                <tr>
                  <td colSpan={4} className="api-key-table__empty">No API keys yet.</td>
                </tr>
              )}
            </tbody>
          </Table>
        </div>
      )}
    </div>
  );
};

export default ApiKeySettings;
