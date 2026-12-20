import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { interactivePreferenceKey } from '../../../hooks/useInteractivePreference';
import { config } from '../../../config/config';
import ToolSettings from './ToolSettings';

const toolService = { listTools: vi.fn() };
const search = { id: 'search', description: 'Search', provider: 'gaia-framework', functions: [{ name: 'search_docs' }] };
const preview = { ...search, id: 'interactiveAnswers', functions: [{ name: 'present_ui' }] };
const auth = { currentUser: { id: 'alice' }, isLoggedIn: true, authResolved: true };

vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ toolService }) }));
vi.mock('../../../hooks/useSettings', () => ({
  useSettings() {
    const [settings, setSettings] = useState({ enabledTools: { present_ui: true } });
    return { settings, setSettings };
  },
}));

beforeEach(() => {
  localStorage.clear();
  auth.currentUser.id = 'alice';
  auth.authResolved = true;
  toolService.listTools.mockReset().mockResolvedValue([search, preview]);
});

it('keeps the three modes separate from legacy settings and enabling all regular tools', async () => {
  render(<ToolSettings />);
  const mode = await screen.findByRole('combobox', { name: 'Interactive answers' });
  const enableAll = screen.getByRole('button', { name: 'Enable All' });
  expect(mode).toHaveValue('off');
  expect(screen.queryByText('present_ui')).toBeNull();
  fireEvent.click(enableAll);
  expect(screen.getByLabelText('Toggle enabled for search_docs')).toBeChecked();
  expect(mode).toHaveValue('off');
  fireEvent.change(mode, { target: { value: 'on-request' } });
  expect(mode).toHaveValue('on-request');
  fireEvent.change(mode, { target: { value: 'automatic' } });
  fireEvent.click(enableAll);
  expect(mode).toHaveValue('automatic');
  fireEvent.click(screen.getByRole('button', { name: 'Disable All' }));
  expect(mode).toHaveValue('off');
});

it('scopes consent to the signed-in account and backend and handles other tabs clearing storage', async () => {
  const view = render(<ToolSettings />);
  const select = () => screen.findByRole('combobox', { name: 'Interactive answers' });
  fireEvent.change(await select(), { target: { value: 'automatic' } });
  const key = interactivePreferenceKey('alice')!;
  expect(localStorage.getItem(key)).toBe('automatic');
  const original = config.apiBaseUrl;
  try {
    config.apiBaseUrl = 'https://different.example.test';
    view.rerender(<ToolSettings />);
    expect(await select()).toHaveValue('off');
  } finally {
    config.apiBaseUrl = original;
  }
  auth.currentUser.id = 'bob';
  view.rerender(<ToolSettings />);
  expect(await select()).toHaveValue('off');
  auth.currentUser.id = 'alice';
  view.rerender(<ToolSettings />);
  expect(await select()).toHaveValue('automatic');
  localStorage.setItem(key, 'on-request');
  act(() => window.dispatchEvent(new StorageEvent('storage', { key })));
  expect(await select()).toHaveValue('on-request');
  localStorage.clear();
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(await select()).toHaveValue('off');
  auth.authResolved = false;
  view.rerender(<ToolSettings />);
  await waitFor(() => expect(screen.queryByLabelText('Interactive answers')).toBeNull());
});

it('reports blocked storage and never shows a failed opt-in as saved', async () => {
  render(<ToolSettings />);
  const mode = await screen.findByRole('combobox', { name: 'Interactive answers' });
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('blocked'); });
  fireEvent.change(mode, { target: { value: 'automatic' } });
  write.mockRestore();
  expect(mode).toHaveValue('off');
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save');
});

it('omits the preference when the backend does not offer it', async () => {
  toolService.listTools.mockResolvedValueOnce([search]);
  render(<ToolSettings />);
  expect(await screen.findByText('search_docs')).toBeVisible();
  expect(screen.queryByLabelText('Interactive answers')).toBeNull();
});
