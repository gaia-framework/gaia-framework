import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ApiKeySettings from './ApiKeySettings';

const userService = vi.hoisted(() => ({
  getApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
}));

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({ userService }),
}));

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

vi.mock('react-toastify', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

describe('ApiKeySettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userService.getApiKeys.mockResolvedValue([]);
    userService.createApiKey.mockResolvedValue({ apiKey: 'sk-test-new-key' });
  });

  it('shows the recorded time for a used key and a readable fallback for an unused key', async () => {
    const createdAt = '2026-01-01T00:00:00Z';
    const lastUsedAt = '2026-02-15T13:00:00Z';
    userService.getApiKeys.mockResolvedValue([
      { id: '1', name: 'Unused key', createdAt, lastUsedAt: null },
      { id: '2', name: 'Used key', createdAt, lastUsedAt },
    ]);
    render(<ApiKeySettings />);

    const unused = await screen.findByRole('row', { name: /Unused key/ });
    expect(within(unused).getByRole('cell', { name: 'No recorded use' })).toBeVisible();
    const used = screen.getByRole('row', { name: /^Used key/ });
    expect(within(used).getByRole('cell', { name: new Date(lastUsedAt).toLocaleString() })).toBeVisible();
  });

  it('creates a named key and copies the one-time value', async () => {
    const user = userEvent.setup();
    render(<ApiKeySettings />);

    await waitFor(() => expect(userService.getApiKeys).toHaveBeenCalledOnce());
    await user.type(screen.getByLabelText('New API key name'), 'CLI key');
    await user.click(screen.getByRole('button', { name: 'Create API Key' }));

    expect(userService.createApiKey).toHaveBeenCalledWith('CLI key');
    expect(await screen.findByText('sk-test-new-key')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy key' }));
    expect(await navigator.clipboard.readText()).toBe('sk-test-new-key');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });
});
