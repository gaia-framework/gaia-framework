import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatHistory } from './ChatHistory';
import { conversationTitleNumbers } from '../../utils/conversationTitleNumbers';

const chat = (id: string, pinned = false) => ({
  id, title: 'Release', model: 'model', fresh: false, pinRevision: 0,
  pinnedAt: pinned ? '2026-12-22T14:59:00Z' : null,
  createdAt: new Date('2026-12-08T15:00:00Z'),
});
const state = { conversations: [chat('first')], setConversationPin: vi.fn() };
const actions = {
  onSelect: vi.fn(), onNewChat: vi.fn(), onRemove: vi.fn(), activeItemId: null,
  generateClassNames: (name: string) => name,
};
vi.mock('../../hooks/useConversation', () => ({ useConversation: () => ({
  ...state, titleNumbers: conversationTitleNumbers(state.conversations)
}) }));
vi.mock('../../hooks/useAssistant', () => ({ useAssistant: () => ({ assistants: [] }) }));
vi.mock('../../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [] }) }));

describe('ChatHistory', () => {
  beforeEach(() => {
    state.conversations = [chat('first')];
    state.setConversationPin.mockReset();
  });

  it('shows duplicate titles once per ID and searches beyond the first five in both lists', () => {
    state.conversations = [...Array.from({ length: 11 }, (_, n) => chat(String(n))),
      { ...chat('old', true), title: 'Milestone' }, { ...chat('last'), title: 'Milestone', fresh: true }];
    render(<ChatHistory {...actions} />);
    const group = (name: string) => within(screen.getByRole('list', { name }));
    expect(group('Pinned chats').getAllByText('Milestone')).toHaveLength(1);
    expect(group('Recent chats').getAllByText('Release')).toHaveLength(5);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'mile' } });
    expect(screen.getAllByText('Milestone')).toHaveLength(2);
    expect(group('Recent chats').getByText('Fresh')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'absent' } });
    expect(screen.getByText('No chats match your search.')).toBeInTheDocument();
  });

  it('reveals search matches inside collapsed groups and restores the collapsed state on clear', () => {
    state.conversations = [chat('a', true), chat('b')];
    render(<ChatHistory {...actions} />);
    const headers = ['Pinned', 'Recent chats'].map(name => screen.getByRole('button', { name }));
    for (const header of headers) fireEvent.click(header);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'release' } });
    for (const header of headers) expect(header).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(search, { target: { value: '' } });
    for (const header of headers) expect(header).toHaveAttribute('aria-expanded', 'false');
  });

  it('distinguishes same-time chats across pinning, sorting and search without renaming them', () => {
    state.conversations = [chat('b', true), chat('a')];
    const { rerender } = render(<ChatHistory {...actions} />);
    expect(screen.getByRole('button', { name: 'More options for Release (2)' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Release (2)' } });
    expect(screen.getByText('Release').closest('button')).toHaveAttribute('data-chat-id', 'b');
    state.conversations = [chat('a', true), chat('b')];
    rerender(<ChatHistory {...actions} />);
    expect(screen.getByText('Release').closest('button')).toHaveAttribute('data-chat-id', 'b');
    expect(screen.queryByRole('list', { name: 'Pinned chats' })).toBeNull();
  });

  it('restores focus to a moved row and never opens it', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    state.setConversationPin.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const { rerender } = render(<ChatHistory {...actions} />);
    await user.click(screen.getByRole('button', { name: 'More options for Release' }));
    await user.click(screen.getByText('Pin chat'));
    expect(state.setConversationPin).toHaveBeenCalledWith(state.conversations[0]);
    state.conversations = [chat('first', true)];
    rerender(<ChatHistory {...actions} />);
    finish();
    await waitFor(() => expect(screen.getByText('Release').closest('button')).toHaveFocus());
    expect(actions.onSelect).not.toHaveBeenCalled();
  });

  it('leaves a failed pin in Recent and lets the user retry', async () => {
    const user = userEvent.setup();
    state.setConversationPin.mockRejectedValue(new Error('Offline'));
    render(<ChatHistory {...actions} />);
    await user.click(screen.getByRole('button', { name: 'More options for Release' }));
    await user.click(screen.getByText('Pin chat'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t update');
    expect(screen.queryByText('Pinned')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More options for Release' }));
    expect(screen.getByText('Pin chat')).not.toHaveAttribute('aria-disabled', 'true');
  });
});
