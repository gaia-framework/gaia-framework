import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ChatCode from './ChatCode';
import { codeToolLabel, isCodeChatTool, taskToolsForPolicy } from '../../../utils/codeChatTools';

test('automatic access requires its own selection for every mutation', () => {
  for (const action of ['start', 'continue', 'stop']) {
    const name = action + '_code_task';
    const automatic = name + '_automatic';
    expect(taskToolsForPolicy('automatic')).toContain(automatic);
    expect(taskToolsForPolicy('confirm')).not.toContain(automatic);
    expect(taskToolsForPolicy('automatic')).not.toContain(name);
    expect(isCodeChatTool(automatic)).toBe(true);
    expect(codeToolLabel(automatic)).toBe(codeToolLabel(name));
  }
});

const fixture = vi.hoisted(() => ({
  user: { id: 'owner' },
  settings: { enabledTools: { search: true } },
  caps: { chatDelegation: true, chatTasks: true, chatTaskPolicy: 'confirm', canCreate: true, webOrigin: 'https://code.example' },
  service: { list: vi.fn() },
  setSettings: vi.fn(),
}));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: fixture.user }) }));
vi.mock('../../../hooks/useAssistant', () => ({ useAssistant: () => ({}) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ codeService: fixture.service }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useSettings', () => ({ useSettings: () => fixture }));
vi.mock('../access/useCodeCapabilities', () => ({ useCodeCapabilities: () => fixture.caps }));
vi.mock('../CodePage', () => ({ SessionManager: () => <div>Manual task</div> }));

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  fixture.service.list.mockReset();
  fixture.setSettings.mockReset();
});

test('first-message settings opt in without listing unrelated tasks or starting a session', async () => {
  render(<ChatCode origin="" messages={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Coding tasks' }));
  fireEvent.click(await screen.findByLabelText('Manage coding tasks from chat'));
  expect(screen.getByText(/You confirm before work/)).toBeVisible();
  const update = fixture.setSettings.mock.calls[0][0];
  expect(update(fixture.settings)).toMatchObject({
    codeChat: { scope: expect.stringContaining('owner'), policy: 'confirm' },
    enabledTools: { search: true },
  });
  expect(screen.queryByText('Manual task')).toBeNull();
  expect(fixture.service.list).not.toHaveBeenCalled();
});

test('keeps the manual launcher out of the way while a chat request is in progress', async () => {
  fixture.service.list.mockResolvedValue([]);
  const { rerender } = render(<ChatCode origin="here" activeRunId="pending" messages={[]} />);
  await waitFor(() => expect(fixture.service.list).toHaveBeenCalled());
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<ChatCode origin="here" messages={[]} />);
  expect(await screen.findByRole('button', { name: 'New coding task' })).toBeVisible();
});

test('restores only this chat’s work and updates the handoff when the tab regains focus', async () => {
  const job = { id: 'job-5', origin: 'here', title: 'Test change', repository: 'Calendar', host: 'Managed Docker', state: 'running' };
  fixture.service.list.mockResolvedValueOnce([{ ...job, origin: 'elsewhere', repository: 'Hidden' }, job])
    .mockResolvedValue([{ ...job, state: 'review' }]);
  render(<ChatCode origin="here" activeRunId="pending" messages={[]} />);
  expect(await screen.findByText('Running')).toBeVisible();
  expect(screen.queryByText('Hidden')).toBeNull();
  expect(screen.getByRole('link', { name: /Open in GAIA Code/ })).toHaveAttribute('href', 'https://code.example/?session=job-5');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(screen.getByText('Completed')).toBeVisible());
  expect(fixture.service.list).toHaveBeenCalledWith(expect.anything(), 'here');
});
