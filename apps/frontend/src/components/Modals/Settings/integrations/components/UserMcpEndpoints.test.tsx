import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UserMcpEndpoints from './UserMcpEndpoints';

const api = { listMcpEndpoints: vi.fn(), saveMcpEndpoint: vi.fn(), removeMcpEndpoint: vi.fn() };
vi.mock('../../../../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: { personalMcp: api } }) }));
const show = () => render(<UserMcpEndpoints visible onCatalog={vi.fn()} />);
describe('user-added MCP endpoints', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it('hides the form when the deployment has no approved origins', async () => {
    api.listMcpEndpoints.mockResolvedValue({ origins: [], servers: [] });
    show();
    await waitFor(() => expect(api.listMcpEndpoints).toHaveBeenCalled());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('accepts a public HTTPS endpoint with an empty list in any-public mode', async () => {
    api.listMcpEndpoints.mockResolvedValue({ mode: 'any-public-https', origins: [], servers: [] });
    api.saveMcpEndpoint.mockResolvedValue({ id: 'docs' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add remote server' }));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText(/accepts any public HTTPS server/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Connection name'), { target: { value: 'Docs' } });
    fireEvent.change(screen.getByLabelText('HTTPS endpoint'), { target: { value: 'https://docs.example/mcp' } });
    fireEvent.change(screen.getByLabelText('Enabled tool names'), { target: { value: 'search' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
    await waitFor(() => expect(api.saveMcpEndpoint).toHaveBeenCalledWith({
      label: 'Docs', url: 'https://docs.example/mcp', tools: ['search'], token: undefined,
    }));
  });

  it('saves only an approved URL and clears the credential form after success', async () => {
    api.listMcpEndpoints.mockResolvedValue({ origins: ['https://docs.example', 'https://other.example:8443'], servers: [] });
    api.saveMcpEndpoint.mockResolvedValue({ id: 'docs' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add remote server' }));
    fireEvent.change(screen.getByLabelText('Connection name'), { target: { value: 'Docs' } });
    const picker = screen.getByRole('combobox', { name: 'Approved server origin' });
    expect(picker).toHaveValue('');
    expect(screen.queryByLabelText('HTTPS endpoint')).toBeNull();
    fireEvent.change(picker, { target: { value: 'https://other.example:8443' } });
    fireEvent.change(screen.getByLabelText('Endpoint path'), { target: { value: '//docs.example/mcp' } });
    fireEvent.change(screen.getByLabelText('Enabled tool names'), { target: { value: 'search, read' } });
    fireEvent.change(screen.getByLabelText('Bearer token (optional)'), { target: { value: 'test-only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('single slash');
    expect(api.saveMcpEndpoint).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Endpoint path'), { target: { value: '/team/mcp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
    await screen.findByRole('button', { name: 'Add remote server' });
    expect(api.saveMcpEndpoint).toHaveBeenCalledWith({ label: 'Docs', url: 'https://other.example:8443/team/mcp', tools: ['search', 'read'], token: 'test-only' });
    expect(screen.queryByLabelText('Bearer token (optional)')).toBeNull();
  });
  it('preselects the only approved origin and supports a root endpoint', async () => {
    api.listMcpEndpoints.mockResolvedValue({ origins: ['https://docs.example'], servers: [] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add remote server' }));
    expect(screen.getByRole('combobox')).toHaveValue('https://docs.example');
    fireEvent.change(screen.getByLabelText('Connection name'), { target: { value: 'Docs' } });
    fireEvent.change(screen.getByLabelText('Endpoint path'), { target: { value: '/' } });
    fireEvent.change(screen.getByLabelText('Enabled tool names'), { target: { value: 'search' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
    await waitFor(() => expect(api.saveMcpEndpoint).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://docs.example/' })));
  });

});
