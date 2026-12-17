import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AddConversationModal from './AddConversationModal';

const memoryService = { getChatDefault: vi.fn().mockResolvedValue({ fresh: false, workUpdatesSupported: true }) };
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ memoryService }) }));

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

vi.mock('../../hooks/useModels', () => ({
  default: () => ({ selectedModel: 'model-current' }),
}));

vi.mock('../../utils/logger', () => ({
  default: { log: vi.fn() },
}));

describe('AddConversationModal', () => {
  it('identifies a Fresh default and hides work updates until memory is enabled', async () => {
    memoryService.getChatDefault.mockResolvedValueOnce({ fresh: true, workUpdatesSupported: true });
    const user = userEvent.setup();
    render(<AddConversationModal show onHide={vi.fn()} addConversation={vi.fn()} />);
    expect(await screen.findByRole('option', { name: 'Use account default · Fresh chat' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Work updates')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Memory'), 'regular');
    expect(screen.getByLabelText('Work updates')).toHaveValue('inherit');
    await user.selectOptions(screen.getByLabelText('Memory'), 'default');
    expect(screen.queryByLabelText('Work updates')).toBeNull();
  });

  it('saves quiet work updates separately from memory', async () => {
    const user = userEvent.setup();
    const addConversation = vi.fn();
    render(<AddConversationModal show onHide={vi.fn()} addConversation={addConversation} />);
    await user.selectOptions(await screen.findByLabelText('Work updates'), 'on_request');
    await user.type(screen.getByLabelText('Title'), 'Travel{Enter}');
    expect(addConversation).toHaveBeenCalledWith('Travel', 'model-current', '', undefined, {
      delegation: { enabled: false }, workUpdates: 'on_request',
    });
  });

  it('submits every conversation value through the semantic form', async () => {
    const user = userEvent.setup();
    const addConversation = vi.fn();
    const onHide = vi.fn();

    render(
      <AddConversationModal
        show
        onHide={onHide}
        addConversation={addConversation}
      />,
    );

    const title = screen.getByLabelText('Title');
    const instructions = screen.getByLabelText(/Instructions/);
    expect(instructions).toHaveAccessibleDescription(/only to this chat/);
    expect(screen.getByLabelText('Memory')).toHaveAccessibleDescription(/Fresh chats/);
    expect(screen.getByLabelText('Allow subagents')).toHaveAccessibleDescription(/delegate tasks/);
    await user.type(title, 'Release planning');
    await user.type(instructions, 'Keep answers concise.');

    const create = screen.getByRole('button', { name: 'Create' });
    expect(create).toHaveAttribute('type', 'submit');
    expect(create).toHaveAttribute('form', 'new-conversation-form');
    await user.click(create);

    expect(addConversation).toHaveBeenCalledWith(
      'Release planning',
      'model-current',
      'Keep answers concise.',
      undefined,
      { delegation: { enabled: false } },
    );
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(title).toHaveValue('');
    expect(instructions).toHaveValue('');
  });
  it.each([['fresh', true], ['regular', false]] as const)('sends the explicit %s override', async (mode, fresh) => {
    const add = vi.fn();
    render(<AddConversationModal show onHide={vi.fn()} addConversation={add} />);
    await userEvent.type(screen.getByLabelText('Title'), 'Research');
    await userEvent.selectOptions(screen.getByLabelText('Memory'), mode);
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(add).toHaveBeenCalledWith('Research', 'model-current', '', undefined, { delegation: { enabled: false }, fresh });
  });
  it('does not prefill the next chat with the instructions from a submitted Fresh chat', async () => {
    const user = userEvent.setup();
    const add = vi.fn();
    render(<AddConversationModal show onHide={vi.fn()} addConversation={add} />);
    await user.type(screen.getByLabelText('Title'), 'One-off');
    await user.type(screen.getByLabelText(/Instructions/), 'Use private draft terms');
    await user.selectOptions(screen.getByLabelText('Memory'), 'fresh');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await user.type(screen.getByLabelText('Title'), 'Next chat');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(add.mock.calls.map((call) => call[2])).toEqual(['Use private draft terms', '']);
  });

  it('saves explicit delegation opt-in', async () => {
    const addConversation = vi.fn();
    render(<AddConversationModal show onHide={vi.fn()} addConversation={addConversation} />);
    expect(screen.getByRole('checkbox', { name: 'Allow subagents' })).not.toBeChecked();
    await userEvent.type(screen.getByLabelText('Title'), 'Research');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow subagents' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(addConversation).toHaveBeenCalledWith('Research', 'model-current', '', undefined, { delegation: { enabled: true } });
  });

});
