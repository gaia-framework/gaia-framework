import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import { useServices } from '../../../../../hooks/useServices';
import { integrationPath } from '../navigation';

export default function PersonalMcpAccounts({ visible, onCatalog, onCallback }: Readonly<{
  visible: boolean;
  onCatalog: (entries: string[]) => void;
  onCallback?: (url: URL) => void;
}>) {
  const { integrationsService } = useServices();
  const api = integrationsService.personalMcp;
  const [servers, setServers] = useState<{ id: string; connected: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const completion = useRef<Promise<unknown> | undefined>(undefined);

  useEffect(() => {
    if (!api) { onCatalog([]); return; }
    let active = true;
    const url = new URL(window.location.href);
    const state = url.searchParams.get('state');
    if (state?.startsWith('mcp-')) {
      const id = sessionStorage.getItem(state);
      const code = url.searchParams.get('code');
      const issuer = url.searchParams.get('iss');
      sessionStorage.removeItem(state);
      for (const key of ['code', 'state', 'iss', 'error', 'error_description']) url.searchParams.delete(key);
      url.pathname = integrationPath('mcp');
      window.history.replaceState(window.history.state, '', url);
      completion.current = id && code && issuer
        ? api.completePersonalMcpConnection(id, { state, code, issuer })
        : Promise.reject(new Error('Authorization was cancelled or expired.'));
      onCallback?.(url);
    }
    void (async () => {
      try {
        await completion.current;
        if (active) completion.current = undefined;
      } catch {
        if (active) {
          completion.current = undefined;
          setError('Authorization did not complete. Connect the account again.');
        }
      }
      try {
        const { servers } = await api.listPersonalMcpServers();
        if (active) { setServers(servers); onCatalog(servers.map(server => server.id)); }
      } catch {
        if (active) { onCatalog(['Supported servers']); setError('Could not load personal MCP connections.'); }
      }
    })();
    return () => { active = false; };
  }, [api, revision, onCatalog, onCallback]);

  async function update(id: string, connected: boolean) {
    setBusy(true);
    setError('');
    try {
      if (connected) {
        await api.disconnectPersonalMcpServer(id);
        setRevision(value => value + 1);
      } else {
        const { authorizationUrl, state } = await api.startPersonalMcpConnection(id);
        sessionStorage.setItem(state, id);
        window.location.assign(authorizationUrl);
      }
    } catch {
      setError('Could not update the MCP connection. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!visible || (!servers.length && !error)) return null;
  return <section className="mcp-section gaia-themed-actions" aria-labelledby="mcp-supported-heading">
    <h2 id="mcp-supported-heading">Supported servers</h2>
    {error && <Alert variant="warning" role="alert">{error}</Alert>}
    {servers.map(server => <div className="provider-card mcp-row" key={server.id}>
      <div><h3>{server.id}</h3><span className="provider-chip">{server.connected ? 'Connected to your account' : 'Not connected'}</span></div>
      <Button disabled={busy} variant={server.connected ? 'outline-secondary' : 'primary'} onClick={() => void update(server.id, server.connected)}>
        {server.connected ? 'Disconnect' : 'Connect account'}
      </Button>
    </div>)}
  </section>;
}
