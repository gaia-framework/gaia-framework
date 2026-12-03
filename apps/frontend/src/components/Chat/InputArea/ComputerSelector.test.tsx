import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerSelector } from './ComputerSelector';

const { list, create } = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
const service = { list, create, setPreference: vi.fn() };
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ computersService: service }) }));
const ownerId = 'owner-a';

describe('execution Computer selection', () => {
  beforeEach(() => {
    list.mockReset();
    create.mockReset();
  });
  it('offers My Computer to an owner with no existing Computers and resolves it only on selection', async () => {
    list.mockResolvedValue({ computers: [], personalProfile: { id: 'hosted', location: 'eastus2' } });
    create.mockResolvedValue({
      id: 'my-pc', userId: ownerId, hosted: { provider: 'azure-vm', location: 'eastus2' },
      name: 'My Computer', defaultProfileId: 'hosted', status: 'stopped'
    });
    const change = vi.fn();
    render(<ComputerSelector value="" ownerId={ownerId} onChange={change} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a Computer' }));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'My Computer' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith('my-pc'));
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: 'My Computer', profileId: 'hosted' });
  });
  it('loads later pages and offers only ready Computers without changing the selection automatically', async () => {
    list.mockResolvedValueOnce({ computers: [{ id: 'stopped', userId: ownerId, name: 'Stopped', status: 'stopped' }], nextCursor: 'next' })
      .mockResolvedValueOnce({
        computers: [
          { id: 'ready', userId: ownerId, name: 'Development', status: 'ready' },
          { id: 'fenced', userId: ownerId, name: 'Fenced', status: 'ready', executionAvailability: 'recovery_required' },
        ]
      });
    const change = vi.fn();
    render(<ComputerSelector value="" ownerId={ownerId} onChange={change} />);
    const picker = await screen.findByRole('button', { name: 'Choose a Computer' });
    expect(list).toHaveBeenLastCalledWith({ cursor: 'next', limit: 100 });
    fireEvent.click(picker);
    expect(await screen.findByRole('menuitemradio', { name: 'Development' })).toBeEnabled();
    expect(screen.queryByRole('menuitemradio', { name: 'Stopped' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: 'Fenced' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Development' }));
    expect(change).toHaveBeenCalledExactlyOnceWith('ready');
  });

  it('keeps an unavailable selected Computer explicit instead of silently returning to Docker', async () => {
    list.mockRejectedValue(new Error('offline'));
    const change = vi.fn();
    render(<ComputerSelector value="saved-computer" ownerId={ownerId} onChange={change} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Change Computer/ })).toHaveTextContent('Unavailable'));
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Change Computer/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Installation default' }));
    expect(change).toHaveBeenCalledExactlyOnceWith('');
  });
  it.each(['defaultComputerId', 'conversationComputerId'])('shows recovery for an inherited %s after reload', async field => {
    list.mockResolvedValue({
      computers: [{ id: 'fenced', userId: ownerId, name: 'Development', status: 'ready', executionAvailability: 'recovery_required' }],
      [field]: 'fenced',
    });

    render(<ComputerSelector value="" conversationId="chat" ownerId={ownerId} onChange={vi.fn()} />);
    const picker = await screen.findByRole('button', { name: /Development \(Recovery required\)/ });
    if (field === 'conversationComputerId') {
      fireEvent.click(picker);
      expect(await screen.findByRole('menuitemradio', { name: /Development Recovery required/ }))
        .toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('keeps a recovering selection visible and disabled during an owner-scoped refresh', async () => {
    list.mockResolvedValue({ computers: [{ id: 'fenced', userId: ownerId, name: 'Development', status: 'ready' }] });
    const change = vi.fn();
    const view = render(<ComputerSelector value="fenced" ownerId={ownerId}
      observation={{ status: 'recovering', name: 'Development' }} onChange={change} />);
    fireEvent.click(await screen.findByRole('button', { name: /Development \(Recovery required\)/ }));
    const original = await screen.findByRole('menuitemradio', { name: /Development Recovery required/ });
    expect(original).toHaveAttribute('aria-checked', 'true');
    expect(original).toHaveAttribute('aria-disabled', 'true');

    list.mockResolvedValue({ computers: [{ id: 'research', userId: 'owner-b', name: 'Research', status: 'ready' }] });
    view.rerender(<ComputerSelector value="" ownerId="owner-b" onChange={change} />);
    expect(screen.queryByText(/Development/)).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Choose a Computer' }));
    expect(await screen.findByRole('menuitemradio', { name: 'Research' })).toBeEnabled();
    expect(screen.queryByRole('menuitemradio', { name: /Development/ })).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });
  it('shows priced offers and persists an owned choice for this conversation', async () => {
    list.mockResolvedValue({
      computers: [], personalProfiles: [{
        id: 'build', name: 'Build', primary: false, location: 'eastus2', costEstimate: '$0.20/hour',
        resources: { workspaceCpuMillis: 2000, workspaceMemoryBytes: 2 ** 31, dataDisk: { sizeGiB: 128, sku: 'Premium_LRS' } }
      }]
    });
    create.mockResolvedValue({ id: 'owned', userId: ownerId, defaultProfileId: 'build', hosted: { provider: 'azure-vm' } });
    const change = vi.fn();
    render(<ComputerSelector value="" ownerId={ownerId} conversationId="chat-a" onChange={change} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a Computer' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Build .*128 GiB Premium SSD storage.*\$0\.20\/hour/ }));
    await waitFor(() => expect(change).toHaveBeenCalledWith('owned'));
    expect(service.setPreference).toHaveBeenCalledWith('owned', 'chat-a');
  });
  it.each(['dark', 'light'])('keeps the %s menu inside the composer theme and supports keyboard dismissal', async theme => {
    list.mockResolvedValue({ computers: [{ id: 'ready', userId: ownerId, name: 'Development', status: 'ready' }] });
    const user = userEvent.setup(), change = vi.fn();
    const view = render(<div className={`App ${theme}`}><ComputerSelector value="" ownerId={ownerId} onChange={change} /></div>);
    const picker = await screen.findByRole('button', { name: 'Choose a Computer' });
    picker.focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu', { name: 'Execution Computer' });
    expect(menu.closest('.App')).toBe(view.container.firstElementChild);
    expect(menu.closest('.App')).toHaveClass(theme);
    expect(screen.getByRole('menuitemradio', { name: 'Development' })).toBeEnabled();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(picker).toHaveFocus();
    expect(change).not.toHaveBeenCalled();
  });

});
