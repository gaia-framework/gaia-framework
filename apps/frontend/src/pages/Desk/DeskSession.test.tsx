import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config/config';
import { IntegrationsService } from '../../services/IntegrationsService';
import DeskPage from './DeskPage';

const services = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ currentUser: { id: 'first' } }));
vi.mock('../../hooks/useServices', () => ({ useServices: services }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

function client() {
  return new GaiaFrameworkClient({
    endpoint: config.apiBaseUrl + config.apiBasePath,
    auth: { session: { mode: 'cookies', clientId: 'gaia-web' } },
  });
}

describe('Personal desk browser session', () => {
  let desk: GaiaFrameworkClient;
  let otherTab: GaiaFrameworkClient;
  let owner: string;
  const writes = vi.fn();

  beforeEach(() => {
    owner = 'first';
    auth.currentUser = { id: owner };
    writes.mockClear();
    desk = client();
    otherTab = client();
    services.mockReturnValue({ userService: desk.users, integrationsService: new IntegrationsService(desk) });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/users/me')) return Response.json({ id: owner });
      if (path.endsWith('/accounts')) return Response.json({ accounts: [], defaults: {} });
      if (path.endsWith('/integrations/desk')) return Response.json({ items: [], contacts: [] });
      if (path.endsWith('/auth/session')) return Response.json({ csrfToken: owner });
      if (path.endsWith('/auth/logout')) return Response.json({ ok: true });
      writes(path, owner, init?.body);
      return Response.json({ error: 'Stop after observing the submission' }, { status: 400 });
    });
  });

  afterEach(() => {
    desk.clearAuth();
    otherTab.clearAuth();
    vi.restoreAllMocks();
  });

  const page = () => <MemoryRouter initialEntries={['/desk?view=files']}><DeskPage /></MemoryRouter>;

  async function edit() {
    const view = render(page());
    fireEvent.click(await screen.findByText('New document'));
    fireEvent.change(screen.getByLabelText('Name or title'), { target: { value: 'My report' } });
    fireEvent.change(screen.getByLabelText('Contents'), { target: { value: 'Private text' } });
    return view;
  }

  it('removes private fields on SDK logout in another tab even during a pending identity check', async () => {
    await edit();
    const pending = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockClear().mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByText('Review'));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/users\/me$/), expect.anything()));
    await otherTab.auth.logout();
    owner = 'second';
    expect(await screen.findByRole('alert')).toHaveTextContent('sign-in changed');
    await act(async () => pending.resolve(Response.json({ id: 'first' })));
    expect(screen.queryByDisplayValue('Private text')).toBeNull();
    expect(writes).not.toHaveBeenCalled();
  });

  it('blocks a new proposal after the cookie owner changes without a logout event', async () => {
    await edit();
    owner = 'second';
    fireEvent.click(screen.getByText('Review'));
    expect(await screen.findByRole('alert')).toHaveTextContent('sign-in changed');
    expect(screen.queryByDisplayValue('Private text')).toBeNull();
    expect(writes).not.toHaveBeenCalled();
  });

  it('unmounts the form when the React account changes on the same route', async () => {
    const view = await edit();
    owner = 'second';
    auth.currentUser = { id: owner };
    view.rerender(page());
    expect(screen.queryByDisplayValue('Private text')).toBeNull();
    fireEvent.click(await screen.findByText('New document'));
    expect(screen.getByLabelText('Contents')).toHaveValue('');
    expect(writes).not.toHaveBeenCalled();
  });

  it('ignores a delayed owner check from before the tab was hidden', async () => {
    await edit();
    const pending = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockClear().mockReturnValueOnce(pending.promise);
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    owner = 'second';
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByRole('alert')).toHaveTextContent('sign-in changed');
    await act(async () => pending.resolve(Response.json({ id: 'first' })));
    expect(screen.queryByDisplayValue('Private text')).toBeNull();
    expect(writes).not.toHaveBeenCalled();
  });

  it('hides a form on resume and preserves same-owner edits through a temporary outage', async () => {
    await edit();
    vi.mocked(fetch).mockClear().mockRejectedValueOnce(new Error('offline'));
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    expect(await screen.findByRole('alert')).toHaveTextContent('verify your sign-in');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue('Private text')).not.toBeVisible();
    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByRole('textbox', { name: 'Contents' })).toHaveValue('Private text');
    fireEvent.click(screen.getByText('Review'));
    await screen.findByRole('alert');
    expect(writes).toHaveBeenCalledWith(expect.stringMatching(/\/desk\/prepare$/), 'first', expect.stringContaining('Private text'));
    expect(JSON.parse(writes.mock.calls[0][2])).toMatchObject({ expectedOwnerId: 'first' });
  });
});
