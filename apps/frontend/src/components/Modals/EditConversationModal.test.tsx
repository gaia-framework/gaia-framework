import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import EditConversationModal from './EditConversationModal';

const mocks = vi.hoisted(() => ({
  service: { getConversationById: vi.fn(), updateConversation: vi.fn() },
  assistant: { getAssistant: vi.fn() },
  logger: { log: vi.fn(), error: vi.fn() },
  updateContext: vi.fn(),
}));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../../hooks/useModels', () => ({ default: () => ({ models: [] }) }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ conversationService: mocks.service, assistantService: mocks.assistant }) }));
vi.mock('../../hooks/useConversation', () => ({ useConversation: () => ({ updateConversation: mocks.updateContext }) }));
vi.mock('../../utils/logger', () => ({ default: mocks.logger }));

beforeEach(() => vi.resetAllMocks());

describe('EditConversationModal', () => {
  it('labels the chat fields and preserves a saved model absent from the current catalog', async () => {
    const onHide = vi.fn();
    mocks.service.getConversationById.mockResolvedValue({ title: 'Archived chat', model: 'private/legacy' });
    render(<EditConversationModal show conversationId="conversation" onHide={onHide} />);

    const model = screen.getByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(model).toHaveValue('private/legacy'));
    expect(screen.getByRole('option', { name: 'private/legacy' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Archived chat');
    expect(screen.getByRole('textbox', { name: /Instructions/ })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Fresh chat' })).toHaveAccessibleDescription(/cross-chat recall/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.service.updateConversation).not.toHaveBeenCalled();
    expect(onHide).toHaveBeenCalledOnce();
  });

  it('prevents duplicate saves and retains the draft after an uncertain update', async () => {
    const onHide = vi.fn();
    let rejectSave: (error: Error) => void = () => {};
    mocks.service.getConversationById.mockResolvedValue({ title: 'Chat', model: 'test/model', delegation: { enabled: false } });
    mocks.service.updateConversation.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    render(<EditConversationModal show conversationId="conversation" onHide={onHide} />);
    const save = screen.getByRole('button', { name: 'Update Conversation' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow subagents' }));
    fireEvent.click(save);
    fireEvent.click(save);
    expect(mocks.service.updateConversation).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();

    rejectSave(new Error('Response lost'));
    expect(await screen.findByText(/The update could not be confirmed/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).toBeChecked();
    expect(mocks.updateContext).toHaveBeenCalledWith('conversation', 'Chat', 'test/model', undefined, { enabled: false });
    expect(onHide).not.toHaveBeenCalled();

    mocks.service.updateConversation.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Update Conversation' }));
    await waitFor(() => expect(onHide).toHaveBeenCalledTimes(1));
    expect(mocks.service.updateConversation).toHaveBeenLastCalledWith('conversation', 'Chat', '', 'test/model', { enabled: true });
  });

  it('does not claim an update failed when both its response and reconciliation are unavailable', async () => {
    mocks.service.getConversationById.mockResolvedValueOnce({ title: 'Chat' }).mockRejectedValue(new Error('Offline'));
    mocks.service.updateConversation.mockRejectedValue(new Error('Response lost'));
    const onHide = vi.fn();
    render(<EditConversationModal show conversationId="conversation" onHide={onHide} />);
    const save = screen.getByRole('button', { name: 'Update Conversation' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(await screen.findByText(/The update could not be confirmed/)).toBeInTheDocument();
    expect(mocks.updateContext).not.toHaveBeenCalled();
    expect(onHide).not.toHaveBeenCalled();
    expect(save).toBeEnabled();
  });

  it('handles a settings load rejection without submitting an update', async () => {
    const failure = new Error('Settings unavailable');
    mocks.service.getConversationById.mockRejectedValueOnce(failure);
    render(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
    await waitFor(() => expect(mocks.logger.error).toHaveBeenCalledWith('Failed to load conversation settings:', failure));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mocks.service.updateConversation).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Update Conversation' })).toBeDisabled();
  });
});

for (const explicit of [undefined, false]) {
  it(`shows effective Assistant delegation and permits an explicit opt-out (${explicit})`, async () => {
    mocks.service.getConversationById.mockResolvedValue({
      id: 'conversation', title: 'Chat', assistantId: 'specialist',
      ...(explicit === undefined ? {} : { delegation: { enabled: explicit } }),
    });
    mocks.assistant.getAssistant.mockResolvedValue({ delegation: { enabled: true } });
    render(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Update Conversation' });
    await waitFor(() => expect(save).toBeEnabled());
    const toggle = screen.getByRole('checkbox', { name: 'Allow subagents' });

    if (explicit === undefined) {
      expect(toggle).toBeChecked();
      expect(screen.getByText(/Uses the Assistant setting/)).toBeInTheDocument();
      fireEvent.click(toggle);
      fireEvent.click(save);
      await waitFor(() => expect(mocks.service.updateConversation).toHaveBeenCalledWith('conversation', 'Chat', '', '', { enabled: false }));
    } else {
      expect(toggle).not.toBeChecked();
      expect(mocks.assistant.getAssistant).not.toHaveBeenCalled();
    }
  });
}

it('ignores late settings from the previously selected conversation', async () => {
  let resolveOld: (value: unknown) => void = () => {};
  mocks.service.getConversationById.mockImplementation((id: string) => id === 'old'
    ? new Promise(resolve => { resolveOld = resolve; })
    : Promise.resolve({ title: 'New chat', delegation: { enabled: false } }));
  const view = render(<EditConversationModal show conversationId="old" onHide={vi.fn()} />);
  view.rerender(<EditConversationModal show conversationId="new" onHide={vi.fn()} />);
  expect(await screen.findByDisplayValue('New chat')).toBeInTheDocument();
  resolveOld({ title: 'Old chat', delegation: { enabled: true } });
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).not.toBeChecked());
  expect(screen.queryByDisplayValue('Old chat')).not.toBeInTheDocument();
});

it.each([true, false])('resets an override to the Assistant setting (%s) and saves null', async enabled => {
  mocks.service.getConversationById.mockResolvedValue({ id: 'conversation', title: 'Chat', model: 'test/model',
    assistantId: 'specialist', delegation: { enabled: !enabled } });
  mocks.assistant.getAssistant.mockResolvedValue({ id: 'specialist', delegation: { enabled } });
  const onHide = vi.fn();
  render(<EditConversationModal show conversationId="conversation" onHide={onHide} />);
  const save = screen.getByRole('button', { name: 'Update Conversation' });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Use Assistant setting' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).toHaveProperty('checked', enabled));
  expect(screen.getByText(/Uses the Assistant setting/)).toBeInTheDocument();
  fireEvent.click(save);
  await waitFor(() => expect(onHide).toHaveBeenCalledOnce());
  expect(mocks.service.updateConversation).toHaveBeenCalledWith('conversation', 'Chat', '', 'test/model', null);
  expect(mocks.updateContext).toHaveBeenCalledWith('conversation', 'Chat', 'test/model', '', null);
});

it('disables saving while loading a reset and preserves the draft when the Assistant cannot be read', async () => {
  mocks.service.getConversationById.mockResolvedValue({ title: 'Chat', assistantId: 'specialist', delegation: { enabled: true } });
  let rejectReset!: (error: Error) => void;
  mocks.assistant.getAssistant.mockImplementation(() => new Promise((_, reject) => { rejectReset = reject; }));
  render(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
  const save = screen.getByRole('button', { name: 'Update Conversation' });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.change(screen.getByPlaceholderText('Enter conversation title'), { target: { value: 'Draft title' } });
  fireEvent.click(screen.getByRole('button', { name: 'Use Assistant setting' }));
  expect(save).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).toBeDisabled();
  rejectReset(new Error('Assistant unavailable'));
  expect(await screen.findByText(/Unable to load the Assistant setting/)).toBeInTheDocument();
  expect(screen.getByDisplayValue('Draft title')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).toBeChecked();
  expect(save).toBeEnabled();
  expect(mocks.service.updateConversation).not.toHaveBeenCalled();
});

it('ignores a late Assistant reset after selecting another conversation', async () => {
  mocks.service.getConversationById.mockImplementation(async (id: string) => ({ title: id, assistantId: 'specialist', delegation: { enabled: false } }));
  let resolveReset!: (value: unknown) => void;
  mocks.assistant.getAssistant.mockImplementation(() => new Promise(resolve => { resolveReset = resolve; }));
  const view = render(<EditConversationModal show conversationId="old" onHide={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Update Conversation' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Use Assistant setting' }));
  view.rerender(<EditConversationModal show conversationId="new" onHide={vi.fn()} />);
  await screen.findByDisplayValue('new');
  resolveReset({ id: 'specialist', delegation: { enabled: true } });
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).not.toBeChecked());
  expect(screen.queryByText(/Uses the Assistant setting/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Update Conversation' }));
  await waitFor(() => expect(mocks.service.updateConversation).toHaveBeenCalledWith('new', 'new', '', '', undefined));
});

it('reopens a saved reset using the latest Assistant default and permits another override', async () => {
  mocks.service.getConversationById.mockResolvedValueOnce({ title: 'Chat', assistantId: 'specialist', delegation: { enabled: false } })
    .mockResolvedValue({ title: 'Chat', assistantId: 'specialist' });
  mocks.assistant.getAssistant.mockResolvedValueOnce({ delegation: { enabled: true } }).mockResolvedValue({ delegation: { enabled: false } });
  const view = render(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Update Conversation' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Use Assistant setting' }));
  await screen.findByText(/Uses the Assistant setting/);
  fireEvent.click(screen.getByRole('button', { name: 'Update Conversation' }));
  await waitFor(() => expect(mocks.service.updateConversation).toHaveBeenCalledWith('conversation', 'Chat', '', '', null));
  view.rerender(<EditConversationModal show={false} conversationId="conversation" onHide={vi.fn()} />);
  view.rerender(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Update Conversation' })).toBeEnabled());
  expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).not.toBeChecked();
  expect(screen.getByText(/Uses the Assistant setting/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Allow subagents' }));
  fireEvent.click(screen.getByRole('button', { name: 'Update Conversation' }));
  await waitFor(() => expect(mocks.service.updateConversation).toHaveBeenLastCalledWith('conversation', 'Chat', '', '', { enabled: true }));
});

it('reconciles an accepted reset after a lost save response without replacing the editable draft', async () => {
  mocks.service.getConversationById.mockResolvedValueOnce({ title: 'Chat', assistantId: 'specialist', delegation: { enabled: false } })
    .mockResolvedValue({ title: 'Saved title', model: 'test/model', assistantId: 'specialist' });
  mocks.assistant.getAssistant.mockResolvedValue({ delegation: { enabled: true } });
  mocks.service.updateConversation.mockRejectedValueOnce(new Error('Response lost'));
  render(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
  const save = screen.getByRole('button', { name: 'Update Conversation' });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.change(screen.getByPlaceholderText('Enter conversation title'), { target: { value: 'Draft title' } });
  fireEvent.click(screen.getByRole('button', { name: 'Use Assistant setting' }));
  await screen.findByText(/Uses the Assistant setting/);
  fireEvent.click(save);
  await screen.findByText(/The update could not be confirmed/);
  expect(mocks.updateContext).toHaveBeenCalledWith('conversation', 'Saved title', 'test/model', undefined, null);
  expect(screen.getByDisplayValue('Draft title')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).toBeChecked();
  expect(screen.getByText(/Uses the Assistant setting/)).toBeInTheDocument();
});

it('keeps a quiet setting when toggling Fresh and saves only the explicit policy change', async () => {
  mocks.service.getConversationById.mockResolvedValue({
    title: 'Chat', model: 'test/model', fresh: false, workUpdates: 'on_request',
  });
  render(<EditConversationModal show conversationId="conversation" onHide={vi.fn()} />);
  expect(await screen.findByLabelText('Work updates')).toHaveValue('on_request');
  const fresh = screen.getByRole('checkbox', { name: 'Fresh chat' });
  fireEvent.click(fresh);
  expect(screen.queryByLabelText('Work updates')).toBeNull();
  fireEvent.click(fresh);
  expect(screen.getByLabelText('Work updates')).toHaveValue('on_request');
  fireEvent.change(screen.getByLabelText('Work updates'), { target: { value: 'inherit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update Conversation' }));
  await waitFor(() => expect(mocks.service.updateConversation).toHaveBeenCalledWith(
    'conversation', 'Chat', '', 'test/model', undefined, false, 'inherit',
  ));
  expect(mocks.updateContext).toHaveBeenCalledWith(
    'conversation', 'Chat', 'test/model', '', undefined, false, 'inherit',
  );
});
