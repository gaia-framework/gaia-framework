import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PersonalMcpAccounts from './PersonalMcpAccounts';

const api = {
  listPersonalMcpServers: vi.fn(), completePersonalMcpConnection: vi.fn(), disconnectPersonalMcpServer: vi.fn(),
};
vi.mock('../../../../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: { personalMcp: api } }) }));
const state = 'mcp-11111111-1111-4111-8111-111111111111';
const callback = '/integrations?state=' + state + '&code=one-time&iss=https%3A%2F%2Fissuer.example';
const show = () => render(<StrictMode><PersonalMcpAccounts visible onCatalog={vi.fn()} /></StrictMode>);

describe('personal MCP account management', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/integrations');
    api.listPersonalMcpServers.mockResolvedValue({ servers: [{ id: 'profiles', connected: false }] });
  });

  it('completes the initiating tab’s callback once and removes the code from the URL', async () => {
    window.history.replaceState({}, '', callback);
    sessionStorage.setItem(state, 'profiles');
    show();
    await screen.findByRole('button', { name: 'Connect account' });
    expect(api.completePersonalMcpConnection).toHaveBeenCalledExactlyOnceWith('profiles', { code: 'one-time', state, issuer: 'https://issuer.example' });
    expect(window.location.pathname).toBe('/integrations/mcp');
    expect(window.location.search).toBe('');
    expect(sessionStorage.getItem(state)).toBeNull();
  });

  it('does not submit a callback from a different tab', async () => {
    window.history.replaceState({}, '', callback);
    show();
    await screen.findByText(/Authorization did not complete/);
    expect(api.completePersonalMcpConnection).not.toHaveBeenCalled();
  });

  it('updates the connection status after disconnect', async () => {
    api.listPersonalMcpServers.mockResolvedValue({ servers: [{ id: 'profiles', connected: true }] });
    show();
    const button = await screen.findByRole('button', { name: 'Disconnect' });
    api.listPersonalMcpServers.mockResolvedValue({ servers: [{ id: 'profiles', connected: false }] });
    fireEvent.click(button);
    await waitFor(() => expect(api.disconnectPersonalMcpServer).toHaveBeenCalledWith('profiles'));
    await screen.findByRole('button', { name: 'Connect account' });
  });
});
