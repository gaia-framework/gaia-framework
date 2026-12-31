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

test('keeps the task mounted while changing preferences and separates the two permissions', async () => {
  fixture.service.list.mockResolvedValue([]);
  render(<ChatCode origin="here" messages={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: 'New coding task' }));
  const task = await screen.findByText('Manual task');
  expect(task).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Code settings' }));
  expect(task).not.toBeVisible();
  const manage = screen.getByLabelText('Manage coding tasks from chat');
  expect(manage).toHaveAccessibleDescription(/You confirm before work/);
  fireEvent.click(screen.getByLabelText('Suggest coding tasks'));
  const codeChat = { scope: 'another scope', policy: 'confirm' };
  expect(fixture.setSettings.mock.calls[0][0]({ ...fixture.settings, codeChat })).toEqual({
    enabledTools: { search: true },
    codeSuggestionsFor: expect.stringContaining('owner'),
    codeChat,
  });
  expect(manage).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
  expect(task).toBeVisible();
  expect(manage).not.toBeVisible();
});

test('returns to the task if settings become unavailable during a refresh', async () => {
  fixture.service.list.mockResolvedValue([]);
  const chat = <ChatCode origin="here" messages={[]} />;
  const { rerender } = render(chat);
  fireEvent.click(await screen.findByRole('button', { name: 'New coding task' }));
  const task = await screen.findByText('Manual task');
  fireEvent.click(screen.getByRole('button', { name: 'Code settings' }));
  expect(task).not.toBeVisible();
  try {
    fixture.caps.chatDelegation = false;
    rerender(<ChatCode origin="here" messages={[]} />);
    expect(task).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Back to tasks' })).toBeNull();
  } finally {
    fixture.caps.chatDelegation = true;
  }
});

test('leaves the drawer open when Escape dismisses a nested picker', async () => {
  fixture.service.list.mockResolvedValue([]);
  render(<ChatCode origin="here" messages={[]} />);
  const launcher = await screen.findByRole('button', { name: 'New coding task' });
  fireEvent.click(launcher);
  const task = await screen.findByText('Manual task');
  const picker = document.createElement('dialog');
  picker.open = true;
  task.append(picker);
  fireEvent.keyDown(picker, { key: 'Escape', keyCode: 27 });
  expect(launcher).toHaveAttribute('aria-expanded', 'true');
  picker.remove();
  fireEvent.keyDown(task, { key: 'Escape', keyCode: 27 });
  expect(launcher).toHaveAttribute('aria-expanded', 'false');
});

test('makes automatic dispatch explicit before enabling it', async () => {
  const original = fixture.caps.chatTaskPolicy;
  fixture.caps.chatTaskPolicy = 'automatic';
  try {
    render(<ChatCode origin="" messages={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Coding tasks' }));
    const control = await screen.findByLabelText('Manage coding tasks from chat');
    expect(control).not.toBeChecked();
    expect(control).toHaveAccessibleDescription(/without another confirmation/);
    expect(screen.getByText('Publishing requires separate permission.')).toBeVisible();
  } finally {
    fixture.caps.chatTaskPolicy = original;
  }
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
