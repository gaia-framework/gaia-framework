import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputersClient, WorkspaceGuiClient, type Computer } from '@gaia-framework/browser-sdk';
import { ComputersService } from '../../services/ComputersService';
import { beginComputerLifecycleRequest, readComputerLifecycleRequests } from '../../hooks/computers/ComputerLifecycleRequests';
import ComputersPage from './ComputersPage';

// Controlled authenticated context; these component tests do not qualify login or tokens.
const context = vi.hoisted(() => ({ ownerId: 'owner-a', backend: 'https://backend.example', loggedIn: true, authResolved: true, services: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: context.loggedIn ? { id: context.ownerId } : null, authResolved: context.authResolved, isLoggedIn: context.loggedIn }) }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => context.services() }));
vi.mock('../../config/config', () => ({ config: { get apiBaseUrl() { return context.backend; }, apiBasePath: '/api/v1' } }));

const ID = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const OP = '44444444-4444-4444-8444-444444444444';
const BACKEND = 'https://backend.example/api/v1';
function computer(id = ID, ownerId = 'owner-a'): Computer {
  return {
    id, userId: ownerId, name: id === ID ? 'Main Computer' : 'Second Computer', status: 'stopped', revision: 7,
    assignmentGeneration: 4, placement: { profileId: 'local', profileRevision: 'profile-revision', provider: 'docker' },
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z'
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function wire(handler: (path: string, init?: RequestInit) => Promise<Response>) {
  const request = vi.fn(handler), transport = { request };
  const service = new ComputersService({ computers: new ComputersClient(transport), workspaceGui: new WorkspaceGuiClient(transport) });
  context.services.mockReturnValue({ computersService: service });
  return { request, service };
}

function mount() { return render(<MemoryRouter><ComputersPage /></MemoryRouter>); }

function postCalls(request: ReturnType<typeof wire>['request']) {
  return request.mock.calls.filter(([, init]) => init?.method === 'POST');
}

describe('Computer observations and original lifecycle requests', () => {
  beforeEach(() => {
    context.ownerId = 'owner-a';
    window.localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('offers ready chat entry and owner-bound details using only existing Computer endpoints', async () => {
    const { request } = wire(async path => {
      if (path.startsWith('/computers?')) return Response.json({ computers: [{ ...computer(), status: 'ready' }] });
      if (path === `/computers/${ID}`) return Response.json(computer());
      if (path.endsWith('/workspaces')) return Response.json({ workspaces: [] });
      throw new Error(`Unexpected request ${path}`);
    });
    mount();
    expect(await screen.findByRole('link', { name: 'Use in chat' })).toHaveAttribute('href', `/?computerId=${ID}`);
    expect(screen.queryByRole('textbox', { name: 'Computer name' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Computer' }));
    expect(screen.getByRole('textbox', { name: 'Computer name' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Details and workspaces' }));
    const details = await screen.findByRole('region', { name: 'Computer details' });
    expect(await within(details).findByText('profile-revision')).toBeInTheDocument();
    expect(await screen.findByText('No workspaces on this Computer.')).toBeInTheDocument();
    expect(request.mock.calls.some(([path]) => path.includes('/capacity') || path.includes('/operations/'))).toBe(false);
    expect(postCalls(request)).toHaveLength(0);
  });

  it('shows recovery instead of ready without per-Computer reads or hiding retained workspaces', async () => {
    const fenced = { ...computer(), status: 'ready', executionAvailability: 'recovery_required' };
    const { request } = wire(async path => {
      if (path.startsWith('/computers?')) return Response.json({ computers: [fenced, { ...computer(OTHER), status: 'ready' }] });
      if (path === `/computers/${ID}`) return Response.json(fenced);
      if (path.endsWith('/workspaces')) return Response.json({ workspaces: [] });
      throw new Error(`Unexpected request ${path}`);
    });
    mount();
    const main = await screen.findByRole('article', { name: 'Main Computer' });
    expect(within(main).getByText('Recovery required')).toBeInTheDocument();
    expect(within(main).queryByRole('link', { name: 'Use in chat' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Second Computer' })).getByRole('link', { name: 'Use in chat' })).toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(within(main).getByRole('button', { name: 'Details and workspaces' }));
    expect(await within(screen.getByRole('region', { name: 'Computer details' })).findByText('Recovery required')).toBeInTheDocument();
    expect(await screen.findByText('No workspaces on this Computer.')).toBeInTheDocument();
    expect(request.mock.calls.some(([path]) => path.includes('/capacity'))).toBe(false);
    expect(postCalls(request)).toHaveLength(0);
  });

  it('shows distinct offline and revoked guidance and clears the offline badge on refresh', async () => {
    let connected = false;
    wire(async () => Response.json({ computers: [
      { ...computer(), status: 'ready', ...(connected ? {} : { executionAvailability: 'recovery_required', executionUnavailableReason: 'offline' }) },
      { ...computer(OTHER), status: 'recovery_required', executionAvailability: 'recovery_required', executionUnavailableReason: 'revoked' },
    ] }));
    mount();

    const main = within(await screen.findByRole('article', { name: 'Main Computer' }));
    expect(main.getByText('Computer offline')).toBeInTheDocument();
    expect(main.getByText(/agent are running/)).toBeInTheDocument();
    const revoked = within(screen.getByRole('article', { name: 'Second Computer' }));
    expect(revoked.getByText('Machine access revoked')).toBeInTheDocument();
    expect(revoked.getByText(/retained files/)).toBeInTheDocument();

    connected = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await main.findByRole('link', { name: 'Use in chat' })).toBeInTheDocument();
    expect(main.queryByText('Computer offline')).not.toBeInTheDocument();
    expect(revoked.queryByRole('link', { name: 'Use in chat' })).not.toBeInTheDocument();
  });

  it('submits a profile selected from the advertised execution profiles', async () => {
    const { request } = wire(async (path, init) => {
      if (path === '/computers' && init?.method === 'POST') return Response.json(computer(), { status: 201 });
      if (path.startsWith('/computers?')) return Response.json({ computers: [], executionProfiles: ['local-desktop', 'a-pool'] });
      throw new Error(`Unexpected request ${path}`);
    });

    mount();
    await screen.findByText(/No Computers yet/);
    fireEvent.click(screen.getByRole('button', { name: 'Add Computer' }));
    const profiles = screen.getByRole('combobox', { name: 'Execution profile' });
    expect(profiles).toHaveValue('');
    expect(within(profiles).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Installation default', 'local-desktop', 'a-pool']);

    fireEvent.change(screen.getByRole('textbox', { name: 'Computer name' }), { target: { value: 'QA Computer' } });
    fireEvent.change(profiles, { target: { value: 'local-desktop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Computer' }));

    await waitFor(() => expect(postCalls(request)).toHaveLength(1));
    expect(JSON.parse(String(postCalls(request)[0][1]?.body))).toEqual({ name: 'QA Computer', profileId: 'local-desktop' });
  });

  it.each(['local-docker', 'legacy-docker'])('displays Local Docker while submitting the advertised %s identity', async profileId => {
    const local = { ...computer(), placement: { ...computer().placement, profileId } };
    const { request } = wire(async (path, init) => {
      if (path === '/computers' && init?.method === 'POST') return Response.json(local, { status: 201 });
      if (path.startsWith('/computers?')) return Response.json({ computers: [local], executionProfiles: [profileId] });
      if (path === `/computers/${ID}`) return Response.json(local);
      if (path.endsWith('/workspaces')) return Response.json({ workspaces: [] });
      throw new Error(`Unexpected request ${path}`);
    });
    mount();
    const card = await screen.findByRole('article', { name: local.name });
    expect(within(card).getByText('Local Docker')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Details and workspaces' }));
    const details = await screen.findByRole('region', { name: 'Computer details' });
    expect(await within(details).findByText('Local Docker')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Computer' }));
    expect(screen.getByRole('option', { name: 'Local Docker' })).toHaveValue(profileId);
    fireEvent.change(screen.getByRole('textbox', { name: 'Computer name' }), { target: { value: 'New Computer' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Execution profile' }), { target: { value: profileId } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Computer' }));
    await waitFor(() => expect(postCalls(request)).toHaveLength(1));
    expect(JSON.parse(String(postCalls(request)[0][1]?.body))).toEqual({ name: 'New Computer', profileId });
  });

  it.each(['unknown', 'pool', 'machine'])('keeps an %s local-docker option distinct from the standalone label', async kind => {
    const id = 'local-docker';
    const resources = { workspaceCpuMillis: 1000, workspaceMemoryBytes: 536870912 };
    const saved = { ...computer(), placement: { ...computer().placement, profileId: id } };
    const computers = kind === 'unknown' ? [] : [kind === 'machine' ? { ...saved, resources } : saved];
    wire(async () => Response.json({ computers, executionProfiles: [id],
      ...(kind === 'pool' && { workspacePools: [{ id, resources: { ...resources, workspaceStorageGiB: 20 } }] }) }));
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Add Computer' }));
    expect(await screen.findByRole('option', { name: id })).toHaveValue(id);
    expect(screen.queryByRole('option', { name: 'Local Docker' })).not.toBeInTheDocument();
  });

  it('refreshes a second hosted Computer while the first waits for capacity', async () => {
    const hosted = { provider: 'azure-vm', location: 'eastus2' };
    const waiting = { ...computer(), hosted, status: 'starting', hostedCapacityLimit: 'active_vms' };
    const second = { ...computer(OTHER), hosted, status: 'starting' };
    const { request } = wire(async path => {
      if (path.startsWith('/computers?')) return Response.json({ computers: [waiting, second] });
      if (path === `/computers/${ID}`) return Response.json(waiting);
      if (path === `/computers/${OTHER}`) return Response.json({ ...second, status: 'ready' });
      throw new Error('Unexpected request');
    });
    vi.useFakeTimers();
    try {
      await act(async () => { mount(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(within(screen.getByRole('article', { name: 'Second Computer' })).getByText('ready')).toBeInTheDocument();
      expect(request.mock.calls.map(([path]) => path).slice(1)).toEqual([`/computers/${ID}`, `/computers/${OTHER}`]);
    } finally { vi.useRealTimers(); }
  });

  it('retains before POST, preserves a lost response across remount, and reconciles only the explicit original ID', async () => {
    const first = deferred<Response>();
    let attempts = 0;
    const { request } = wire(async (path, init) => {
      if (path.startsWith('/computers?')) return Response.json({ computers: [computer()] });
      if (path.endsWith('/operations')) {
        const originals = readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND);
        expect(originals).toHaveLength(1);
        expect(init?.body).toBe(JSON.stringify({ action: 'start', operationId: originals[0].operationId }));
        attempts++;
        return attempts === 1 ? first.promise : Response.json(computer());
      }
      throw new Error(`Unexpected request ${path}`);
    });
    const firstMount = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    await waitFor(() => expect(postCalls(request)).toHaveLength(1));
    const original = readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)[0];
    await act(async () => { first.reject(new Error('response lost')); });
    expect(await screen.findByText(original.operationId)).toBeInTheDocument();
    firstMount.unmount();
    mount();
    expect(await screen.findByText(original.operationId)).toBeInTheDocument();
    expect(postCalls(request)).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    expect(postCalls(request)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reconcile original request' }));
    await waitFor(() => expect(postCalls(request)).toHaveLength(2));
    expect(postCalls(request)[0][1]?.body).toBe(postCalls(request)[1][1]?.body);
    await waitFor(() => expect(readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)).toHaveLength(0));
  });

  it('shows a structured refusal without clearing the original request or inventing a new ID', async () => {
    const { request } = wire(async path => path.startsWith('/computers?')
      ? Response.json({ computers: [computer()] })
      : Response.json({ code: 'computer_conflict', error: 'private provider detail must not appear' }, { status: 409 }));
    mount();
    fireEvent.click(await screen.findByText('Manage'));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Code: computer_conflict');
    expect(screen.queryByText(/private provider detail/)).not.toBeInTheDocument();
    const original = readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)[0];
    expect(screen.getByText(original.operationId)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(postCalls(request)).toHaveLength(1);
  });

  it('preserves the same original ID through 503, remount, 401 and 409 without automatic dispatch', async () => {
    let attempts = 0;
    const statuses = [503, 401, 409];
    const { request } = wire(async path => {
      if (path.startsWith('/computers?')) return Response.json({ computers: [computer()] });
      if (path.endsWith('/operations')) {
        const status = statuses[attempts++];
        if (!status) throw new Error('Unexpected retry');
        return Response.json({ code: status === 409 ? 'computer_conflict' : status === 401 ? 'unauthorized' : 'computer_unavailable' }, { status });
      }
      throw new Error(`Unexpected request ${path}`);
    });
    const first = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    await screen.findByRole('alert');
    const original = readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)[0];
    first.unmount();
    mount();
    await screen.findByText(original.operationId);
    expect(postCalls(request)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reconcile original request' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Code: unauthorized'));
    expect(readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)).toEqual([original]);
    fireEvent.click(screen.getByRole('button', { name: 'Reconcile original request' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Code: computer_conflict'));
    expect(postCalls(request)).toHaveLength(3);
    for (const [, init] of postCalls(request)) expect(init?.body).toBe(JSON.stringify({ action: 'start', operationId: original.operationId }));
    expect(readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)).toEqual([original]);
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });

  it('refuses dispatch when original-ID persistence fails and preserves records from independent tabs', async () => {
    const { request } = wire(async () => Response.json({ computers: [computer()] }));
    mount();
    await screen.findByRole('button', { name: 'Start' });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await screen.findByRole('alert');
    expect(postCalls(request)).toHaveLength(0);
    set.mockRestore();
    const original = { version: 1 as const, ownerId: 'owner-a', backend: BACKEND, computerId: ID, action: 'stop' as const, operationId: OP };
    beginComputerLifecycleRequest(localStorage, original);
    await act(async () => { window.dispatchEvent(new Event('storage')); });
    expect(screen.getByText(OP)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(postCalls(request)).toHaveLength(0);
  });

  it('isolates owner changes and ignores stale list and detail replies without exposing the previous owner request', async () => {
    const oldDetails = deferred<Response>(), oldList = deferred<Response>();
    let listCalls = 0;
    const { request } = wire(async path => {
      if (path.startsWith('/computers?')) {
        listCalls++;
        return listCalls === 2 ? oldList.promise : Response.json({ computers: [computer(context.ownerId === 'owner-a' ? ID : OTHER, context.ownerId)] });
      }
      if (path === `/computers/${ID}`) return oldDetails.promise;
      if (path.endsWith('/workspaces')) return Response.json({ workspaces: [] });
      throw new Error(`Unexpected request ${path}`);
    });
    beginComputerLifecycleRequest(localStorage, { version: 1, ownerId: 'owner-a', backend: BACKEND, computerId: ID, action: 'stop', operationId: OP });
    const view = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Details and workspaces' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    context.ownerId = 'owner-b';
    view.rerender(<MemoryRouter><ComputersPage /></MemoryRouter>);
    expect(await screen.findByRole('article', { name: 'Second Computer' })).toBeInTheDocument();
    await act(async () => {
      oldDetails.resolve(Response.json(computer()));
      oldList.resolve(Response.json({ computers: [computer()] }));
    });
    expect(screen.queryByRole('article', { name: 'Main Computer' })).not.toBeInTheDocument();
    expect(screen.queryByText(OP)).not.toBeInTheDocument();
    expect(readComputerLifecycleRequests(localStorage, 'owner-a', BACKEND)).toHaveLength(1);
    expect(postCalls(request)).toHaveLength(0);
  });
});
