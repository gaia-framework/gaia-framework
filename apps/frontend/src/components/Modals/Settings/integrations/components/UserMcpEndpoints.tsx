import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Alert, Button, Form } from 'react-bootstrap';
import { useServices } from '../../../../../hooks/useServices';

type Endpoint = { id: string; label: string; url: string; tools: string[] };

export default function UserMcpEndpoints({ visible, onCatalog }: Readonly<{ visible: boolean; onCatalog: (entries: string[]) => void }>) {
  const { integrationsService } = useServices();
  const api = integrationsService.personalMcp;
  const [catalog, setCatalog] = useState<{ servers: Endpoint[]; origins: string[]; mode?: 'approved-origins' | 'any-public-https' }>({ servers: [], origins: [] });
  const anyPublic = catalog.mode === 'any-public-https';
  const canAdd = anyPublic || catalog.origins.length > 0;
  const [editing, setEditing] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!visible) { setEditing(false); restoreFocus.current = false; }
    else if (!editing && restoreFocus.current) { addButton.current?.focus(); restoreFocus.current = false; }
  }, [visible, editing]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    if (!api) { onCatalog([]); return; }
    void api.listMcpEndpoints().then(result => {
      if (!active) return;
      setCatalog(result);
      const entries = result.servers.map(server => server.label + ' ' + server.url);
      if (result.mode === 'any-public-https' || result.origins.length) entries.push('Add remote server');
      onCatalog(entries);
    }).catch(() => { if (active) { onCatalog(['Your remote servers']); setError('Could not load your remote MCP servers.'); } });
    return () => { active = false; };
  }, [api, revision, onCatalog]);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => {
      const field = fields.get(name);
      return typeof field === 'string' ? field.trim() : '';
    };
    setError('');
    const path = value('path');
    const origin = value('origin');
    if (!anyPublic && (!catalog.origins.includes(origin) || !/^\/(?!\/)/.test(path) || /[\\?#]/.test(path))) {
      setError('Choose an approved origin and enter a path beginning with a single slash, such as /api/mcp.');
      return;
    }
    const address = anyPublic ? value('url') : origin + path;
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (url?.protocol !== 'https:' || url.username || url.password || /[?#]/.test(address) ||
        url.href.length > 2048 || (!anyPublic && url.origin !== origin)) {
      setError('Enter an HTTPS endpoint of up to 2048 characters without credentials, a query, or a fragment.');
      return;
    }
    setBusy(true);
    try {
      await api.saveMcpEndpoint({ url: url.href, label: value('label'), tools: value('tools').split(',').map(s => s.trim()), token: value('token') || undefined });
      setEditing(false);
      setRevision(n => n + 1);
    } catch { setError('Could not save the endpoint. Check the address and tool names.'); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    setError(''); setBusy(true);
    try { await api.removeMcpEndpoint(id); setRevision(n => n + 1); }
    catch { setError('Could not remove this MCP connection.'); }
    finally { setBusy(false); }
  }

  if (!visible || (!canAdd && !catalog.servers.length && !error)) return null;
  return <section className="mcp-section gaia-themed-actions" aria-labelledby="mcp-remote-heading">
    <div className="mcp-section-heading"><h2 id="mcp-remote-heading">Your remote servers</h2>
      {canAdd && !editing && <Button ref={addButton} onClick={() => { restoreFocus.current = true; setEditing(true); }}>Add remote server</Button>}
    </div>
    {error && <Alert variant="warning" role="alert">{error}</Alert>}
    {canAdd && !editing && !catalog.servers.length && <p className="mcp-muted">Add a remote server to choose which tools you can use in GAIA.</p>}
    {catalog.servers.map(s => <div key={s.id} className="provider-card mcp-row">
      <div><h3>{s.label}</h3><div className="mcp-muted text-break">{s.url}</div>{anyPublic || catalog.origins.includes(new URL(s.url).origin)
        ? <small>Enabled tools: {s.tools.join(', ')}</small> : <small>Disabled by deployment settings</small>}</div>
      <Button size="sm" variant="outline-secondary" disabled={busy} aria-label={'Remove ' + s.label} onClick={() => void remove(s.id)}>Remove</Button>
    </div>)}
    {canAdd && editing && <Form className="provider-card mcp-form" onSubmit={save}>
      <Form.Group className="mb-2" controlId="mcp-label"><Form.Label>Connection name</Form.Label><Form.Control name="label" required maxLength={60} autoFocus /></Form.Group>
      {anyPublic ? <Form.Group className="mb-2" controlId="mcp-url">
        <Form.Label>HTTPS endpoint</Form.Label>
        <Form.Control name="url" type="url" required maxLength={2048} placeholder="https://example.com/mcp" aria-describedby="mcp-url-help" />
        <Form.Text id="mcp-url-help">This deployment accepts any public HTTPS server. Choose a service you trust with your token and tool arguments.</Form.Text>
      </Form.Group> : <>
        <Form.Group className="mb-2" controlId="mcp-origin">
          <Form.Label>Approved server origin</Form.Label>
          <Form.Select name="origin" required defaultValue={catalog.origins.length === 1 ? catalog.origins[0] : ''}>
            {catalog.origins.length > 1 && <option value="" disabled>Choose an origin</option>}
            {catalog.origins.map(origin => <option key={origin} value={origin}>{origin}</option>)}
          </Form.Select>
        </Form.Group>
        <Form.Group className="mb-2" controlId="mcp-path">
          <Form.Label>Endpoint path</Form.Label>
          <Form.Control name="path" required maxLength={2048} placeholder="/api/mcp" aria-describedby="mcp-path-help" />
          <Form.Text id="mcp-path-help">Enter the path from the service’s MCP URL. Use / for the root.</Form.Text>
        </Form.Group>
      </>}
      <Form.Group className="mb-2" controlId="mcp-tools"><Form.Label>Enabled tool names</Form.Label><Form.Control name="tools" required aria-describedby="mcp-tool-help" />
        <Form.Text id="mcp-tool-help">Copy the exact names from the service, separated by commas. GAIA asks before sending tool arguments.</Form.Text></Form.Group>
      <Form.Group className="mb-3" controlId="mcp-token"><Form.Label>Bearer token (optional)</Form.Label><Form.Control name="token" type="password" autoComplete="new-password" maxLength={8192} />
        <Form.Text>Use a token for your own account. Saving an existing endpoint replaces its credential and enabled tools.</Form.Text></Form.Group>
      <Button type="submit" disabled={busy}>Save connection</Button>{' '}<Button variant="outline-secondary" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>Cancel</Button>
    </Form>}
  </section>;
}
