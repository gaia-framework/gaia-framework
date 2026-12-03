import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ItemList from './ItemList';

describe('ItemList', () => {
  it('renders an unread indicator for unread conversations', () => {
    render(
      <ItemList
        items={[{ id: 'conversation-1', title: 'Unread thread', hasUnread: true }]}
        activeItemId={null}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        generateClassNames={(baseClass) => baseClass}
      />,
    );

    expect(screen.getByLabelText('Unread conversation')).toBeInTheDocument();
  });

  it('invokes selection when a conversation row is clicked', () => {
    const onSelect = vi.fn();

    render(
      <ItemList
        items={[{ id: 'conversation-2', title: 'Read thread', hasUnread: false }]}
        activeItemId={null}
        onSelect={onSelect}
        onRemove={vi.fn()}
        generateClassNames={(baseClass) => baseClass}
      />,
    );

    fireEvent.click(screen.getByText('Read thread'));
    expect(onSelect).toHaveBeenCalledWith('conversation-2');
  });

  it('renders spaced rows instead of Bootstrap list-group items', () => {
    const { container, rerender } = render(
      <ItemList
        items={[
          { id: 'conversation-a', title: 'First thread', hasUnread: false },
          { id: 'conversation-b', title: 'Second thread', hasUnread: false },
        ]}
        activeItemId={null}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        generateClassNames={(baseClass, activeClass, condition) => (
          condition ? `${baseClass} ${activeClass}` : baseClass
        )}
      />,
    );

    expect(container.querySelector('.list-group')).toBeNull();
    expect(container.querySelector('.list-group-item')).toBeNull();
    expect(container.querySelectorAll('.list-item')).toHaveLength(2);

    rerender(
      <ItemList
        items={[
          { id: 'conversation-a', title: 'First thread', hasUnread: false },
          { id: 'conversation-b', title: 'Second thread', hasUnread: false },
        ]}
        activeItemId="conversation-b"
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        generateClassNames={(baseClass, activeClass, condition) => (
          condition ? `${baseClass} ${activeClass}` : baseClass
        )}
      />,
    );

    expect(container.querySelector('.list-group-item')).toBeNull();
    expect(container.querySelector('.list-item.active')).toHaveTextContent('Second thread');
  });

  it('supports keyboard selection without nesting the context menu inside the selection control', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <ItemList
        items={[{ id: 'conversation-3', title: 'Keyboard thread', hasUnread: false }]}
        activeItemId={null}
        onSelect={onSelect}
        onRemove={vi.fn()}
        generateClassNames={(baseClass) => baseClass}
      />,
    );

    const selectionButton = screen.getByRole('button', { name: 'Keyboard thread' });
    const menuButton = screen.getByRole('button', { name: 'More options for Keyboard thread' });
    expect(selectionButton).not.toContainElement(menuButton);
    selectionButton.focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('conversation-3');
  });

  it('exposes load more as a native button', () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      id: `conversation-${index}`,
      title: `Thread ${index}`,
      hasUnread: false,
    }));

    render(
      <ItemList
        items={items}
        activeItemId={null}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        generateClassNames={(baseClass) => baseClass}
        initialShowCount={5}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    expect(screen.getByText('Thread 5')).toBeVisible();
  });

  it('keeps only supported edit and delete actions in chat menus', () => {
    render(
      <ItemList
        items={[{ id: 'conversation-4', title: 'Action thread', hasUnread: false }]}
        activeItemId={null}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        onEdit={vi.fn()}
        generateClassNames={(baseClass) => baseClass}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More options for Action thread' }));

    expect(screen.getByText('Edit')).toBeVisible();
    expect(screen.getByText('Delete')).toBeVisible();
    expect(screen.queryByText('Voice Chat')).not.toBeInTheDocument();
  });
});