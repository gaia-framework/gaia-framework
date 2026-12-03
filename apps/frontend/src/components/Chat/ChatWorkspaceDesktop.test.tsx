import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import type { RunDto } from '@gaia-framework/browser-sdk';
import type { WorkspaceDesktopClient } from '../../hooks/computers/useWorkspaceDesktop';
import { ChatWorkspaceDesktop } from './ChatWorkspaceDesktop';
import ToolInvocationContent from './Tools/ToolInvocationContent';
import type { ChatMessage, ToolInvocationContentItem } from '../../types';

const session = vi.hoisted(() => ({ userId: 'owner', loggedIn: true, theme: 'dark' }));
const client = vi.hoisted(() => ({
  workspace: vi.fn<WorkspaceDesktopClient['workspace']>(), inspect: vi.fn<WorkspaceDesktopClient['inspect']>(),
  control: vi.fn<WorkspaceDesktopClient['control']>(), input: vi.fn<WorkspaceDesktopClient['input']>(),
  result: vi.fn<WorkspaceDesktopClient['result']>(), screenshot: vi.fn<WorkspaceDesktopClient['screenshot']>(),
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ computersService: { gui: client } }) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: session.userId }, isLoggedIn: session.loggedIn }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: session.theme }) }));

const conversationId = 'conversation-1';
const workspaceId = '11111111-1111-4111-8111-111111111111';
const parentRunId = '22222222-2222-4222-8222-222222222222';
const workspace = { id: workspaceId, parentRunId, status: 'running', gui: true, durable: true, generation: 3 };
const authority = { workspaceId, parentRunId, generation: 3, control: null };
const item = {
  type: 'tool_invocation' as const, toolInvocationId: 'saved-gui-start', toolId: 'workspace_gui',
  functionName: 'workspace_gui_run_start', status: 'completed' as const,
  displayResult: { value: { version: 1, runId: workspaceId, status: 'running' }, redactions: [], collapsed: [] }
} satisfies ToolInvocationContentItem;
const message: ChatMessage = { role: 'assistant', runId: parentRunId, content: [item] };
const run: RunDto = { id: parentRunId, conversationId, status: 'running' };
const chat = (messages = [message], runs = [run], id = conversationId) => (
  <ChatWorkspaceDesktop conversationId={id} messages={messages} runs={runs} />
);

describe('chat Computer desktop', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    session.userId = 'owner';
    session.loggedIn = true;
    session.theme = 'dark';
    client.workspace.mockResolvedValue(workspace);
    client.inspect.mockResolvedValue(authority);
  });

  it('opens a resizable chat pane, revalidates the original Run and never takes control', async () => {
    render(chat());
    const open = await screen.findByRole('button', { name: 'Open Computer desktop' });
    expect(within(screen.getByRole('group', { name: 'Live Computer workspaces' })).getByRole('button')).toBe(open);
    expect(screen.queryByText('workspace_gui_run_start')).not.toBeInTheDocument();
    expect(client.control).not.toHaveBeenCalled();
    expect(client.screenshot).not.toHaveBeenCalled();
    fireEvent.click(open);
    const dialog = await screen.findByRole('complementary', { name: 'Computer desktop' });
    const header = within(dialog).getByRole('heading', { name: 'Computer desktop' }).closest('header')!;
    expect(within(header).getByRole('button', { name: 'Expand desktop' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Close Computer desktop' })).toBeInTheDocument();
    const divider = within(dialog).getByRole('separator', { name: 'Resize Computer desktop' });
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(divider).toHaveAttribute('aria-valuenow', '57');
    fireEvent.keyDown(divider, { key: 'End' });
    expect(divider).toHaveAttribute('aria-valuenow', '70');
    expect(dialog).not.toHaveAttribute('aria-modal');
    expect(dialog.closest('.chat-desktop-pane')).toHaveClass('dark');
    await screen.findByRole('region', { name: `Desktop for workspace ${workspaceId}` });
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(3));
    for (const [id, view] of client.inspect.mock.calls) {
      expect(id).toBe(workspaceId);
      expect(view).toMatchObject({ parentRunId, generation: 3 });
    }
    expect(client.control).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close Computer desktop' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
    expect(client.control).not.toHaveBeenCalled();
  });

  it('keeps start outputs out of historical tool cards even when details are hidden', () => {
    render(<ToolInvocationContent item={item} parentRunId={parentRunId} fallbackId="saved" showDetails={false} />);
    expect(screen.queryByRole('button', { name: /Computer desktop/ })).not.toBeInTheDocument();
    expect(client.workspace).not.toHaveBeenCalled();
  });

  it.each([
    { gui: false }, { durable: false }, { status: 'retained' }, { parentRunId: 'another-run' }, { id: 'another-workspace' },
    { generation: 0 }, { generation: 1.5 },
  ])('does not offer a desktop for incompatible or foreign workspace metadata: %j', async change => {
    client.workspace.mockResolvedValue({ ...workspace, ...change });
    render(chat());
    await act(async () => { });
    expect(screen.queryByRole('button', { name: 'Open Computer desktop' })).not.toBeInTheDocument();
    expect(client.inspect).not.toHaveBeenCalled();
    expect(client.input).not.toHaveBeenCalled();
  });

  it('refuses a foreign control binding and authenticated ownership denial', async () => {
    client.inspect.mockResolvedValue({ ...authority, parentRunId: 'another-run' });
    const rendered = render(chat());
    await act(async () => { });
    expect(screen.queryByRole('button', { name: 'Open Computer desktop' })).not.toBeInTheDocument();
    rendered.unmount();
    client.workspace.mockRejectedValue(new Error('owner-scoped endpoint refused'));
    render(chat());
    await act(async () => { });
    expect(screen.queryByRole('button', { name: 'Open Computer desktop' })).not.toBeInTheDocument();
  });

  it('refuses a workspace that changes Run between presentation and the explicit open', async () => {
    render(chat());
    const open = await screen.findByRole('button', { name: 'Open Computer desktop' });
    client.workspace.mockResolvedValue({ ...workspace, parentRunId: 'another-run' });
    fireEvent.click(open);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open Computer desktop' })).not.toBeInTheDocument());
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(client.control).not.toHaveBeenCalled();
  });

  it('does not capture a new workspace generation between clicking the launcher and mounting the panel', async () => {
    client.workspace.mockResolvedValueOnce(workspace).mockResolvedValueOnce(workspace)
      .mockResolvedValue({ ...workspace, generation: 4 });
    render(chat());
    fireEvent.click(await screen.findByRole('button', { name: 'Open Computer desktop' }));
    await screen.findByText(/does not currently provide an active desktop/);
    expect(client.screenshot).not.toHaveBeenCalled();
    expect(client.control).not.toHaveBeenCalled();
  });

  it('never adopts a late response from a previous signed-in owner', async () => {
    let finish!: (value: typeof workspace) => void;
    client.workspace.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const rendered = render(chat());
    await waitFor(() => expect(client.workspace).toHaveBeenCalledTimes(1));
    const originalSignal = client.workspace.mock.calls[0][1]!.signal!;
    session.userId = 'another-owner';
    client.workspace.mockRejectedValue(new Error('not owned'));
    rendered.rerender(chat());
    await act(async () => { });
    expect(originalSignal.aborted).toBe(true);
    await act(async () => { finish(workspace); });
    expect(screen.queryByRole('button', { name: 'Open Computer desktop' })).not.toBeInTheDocument();
    expect(client.inspect).not.toHaveBeenCalled();
  });

  it('requires an original assistant Run currently running in this conversation and a signed-in owner', async () => {
    const rendered = render(chat([{ ...message, runId: undefined }]));
    rendered.rerender(chat([{ ...message, role: 'user' }]));
    rendered.rerender(chat([message], [{ ...run, conversationId: 'foreign' }]));
    rendered.rerender(chat([message], []));
    await act(async () => { });
    expect(client.workspace).not.toHaveBeenCalled();
    session.loggedIn = false;
    rendered.rerender(chat());
    await act(async () => { });
    expect(client.workspace).not.toHaveBeenCalled();
  });

  it.each(['completed', 'failed', 'cancelled'] as const)('immediately closes and hides the action when the original parent is %s', async status => {
    const rendered = render(chat());
    fireEvent.click(await screen.findByRole('button', { name: 'Open Computer desktop' }));
    await screen.findByRole('complementary');
    rendered.rerender(chat([message], [{ ...run, status }]));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open Computer desktop/ })).not.toBeInTheDocument();
    expect(client.control).not.toHaveBeenCalled();
  });

  it('hides input during a network interruption and restores the same view after current authority is checked', async () => {
    render(<><textarea aria-label="Chat message" />{chat()}</>);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Computer desktop' }));
    const region = await screen.findByRole('region', { name: `Desktop for workspace ${workspaceId}` });
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(3));
    const chatInput = screen.getByRole('textbox', { name: 'Chat message' });
    chatInput.focus();
    client.workspace.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent(window, new Event('online'));
    await screen.findByText('Reconnecting to your Computer…');
    expect(region).not.toBeVisible();
    expect(chatInput).toHaveFocus();
    // A brief route rotation recovers without a second online event or the discovery poll.
    await waitFor(() => expect(region).toBeVisible(), { timeout: 1200 });
    expect(chatInput).toHaveFocus();
    expect(client.inspect).toHaveBeenCalledTimes(4);
    expect(client.input).not.toHaveBeenCalled();
  });

  it('closes and hides a terminal workspace on current-state refresh', async () => {
    render(chat());
    fireEvent.click(await screen.findByRole('button', { name: 'Open Computer desktop' }));
    await screen.findByRole('region', { name: `Desktop for workspace ${workspaceId}` });
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(3));
    client.workspace.mockResolvedValue({ ...workspace, status: 'retained' });
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Open Computer desktop/ })).not.toBeInTheDocument();
  });

  it('closes an open view when its workspace generation changes', async () => {
    render(chat());
    fireEvent.click(await screen.findByRole('button', { name: 'Open Computer desktop' }));
    await screen.findByRole('region', { name: `Desktop for workspace ${workspaceId}` });
    await waitFor(() => expect(client.inspect).toHaveBeenCalledTimes(3));
    client.workspace.mockResolvedValue({ ...workspace, generation: 4 });
    client.inspect.mockResolvedValue({ ...authority, generation: 4 });
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Open Computer desktop' })).toBeInTheDocument();
  });

  it('discovers streaming start output and rehydrates the same live action after reload', async () => {
    const rendered = render(chat([{ ...message, isStreaming: true, content: [{ ...item, status: 'executing', displayResult: undefined }] }]));
    expect(client.workspace).not.toHaveBeenCalled();
    rendered.rerender(chat([{ ...message, isStreaming: true }]));
    await screen.findByRole('button', { name: 'Open Computer desktop' });
    rendered.unmount();
    render(chat());
    await screen.findByRole('button', { name: 'Open Computer desktop' });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(client.control).not.toHaveBeenCalled();
  });

  it('deduplicates repeated start outputs and supports every matching workspace', async () => {
    const secondId = '33333333-3333-4333-8333-333333333333';
    const second = {
      ...item, toolInvocationId: 'second', displayResult: {
        ...item.displayResult,
        value: { version: 1, runId: secondId, status: 'running' }
      }
    };
    client.workspace.mockImplementation(async id => ({ ...workspace, id }));
    client.inspect.mockImplementation(async id => ({ ...authority, workspaceId: id }));
    render(chat([{ ...message, content: [item, item, second] }]));
    await screen.findByRole('button', { name: 'Open Computer desktop 1' });
    fireEvent.click(await screen.findByRole('button', { name: 'Open Computer desktop 2' }));
    await screen.findByRole('region', { name: `Desktop for workspace ${secondId}` });
    expect(client.workspace.mock.calls.map(([id]) => id)).toContain(secondId);
    expect(screen.getAllByRole('complementary')).toHaveLength(1);
  });

  it('aborts old route reads and does not reopen the desktop in a new conversation', async () => {
    let finish!: (value: typeof workspace) => void;
    client.workspace.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const rendered = render(chat());
    await waitFor(() => expect(client.workspace).toHaveBeenCalledTimes(1));
    const originalSignal = client.workspace.mock.calls[0][1]!.signal!;
    rendered.rerender(chat([message], [run], 'other-conversation'));
    expect(originalSignal.aborted).toBe(true);
    await act(async () => finish(workspace));
    expect(screen.queryByRole('button', { name: /Computer desktop/ })).not.toBeInTheDocument();
    expect(client.inspect).not.toHaveBeenCalled();
  });

  it.each(['dark', 'light'])('supports Escape, focus restoration and the %s theme', async theme => {
    session.theme = theme;
    const user = userEvent.setup();
    render(chat());
    const open = await screen.findByRole('button', { name: 'Open Computer desktop' });
    open.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('complementary');
    expect(dialog.closest('.chat-desktop-pane')).toHaveClass(theme);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Computer desktop' })).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
    expect(open).toHaveFocus();
    expect(client.control).not.toHaveBeenCalled();
  });
});
