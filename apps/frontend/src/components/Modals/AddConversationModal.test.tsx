import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AddConversationModal from './AddConversationModal';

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
    expect(instructions).toHaveValue('Keep answers concise.');
  });
  it.each([['fresh', true], ['regular', false]] as const)('sends the explicit %s override', async (mode, fresh) => {
    const add = vi.fn();
    render(<AddConversationModal show onHide={vi.fn()} addConversation={add} />);
    await userEvent.type(screen.getByLabelText('Title'), 'Research');
    await userEvent.selectOptions(screen.getByLabelText('Memory'), mode);
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(add).toHaveBeenCalledWith('Research', 'model-current', '', undefined, { delegation: { enabled: false }, fresh });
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
