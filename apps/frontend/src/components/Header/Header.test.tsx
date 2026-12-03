import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Header from './Header';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  isSidebarOpen: false,
  conversations: [
    { id: 'chat', projectId: 'project' },
    { id: 'ordinary', projectId: null },
  ],
  projects: [{ id: 'project', name: 'Aurora research' }],
  navigationToggleRef: { current: null as HTMLButtonElement | null },
  resetActiveAssistant: vi.fn(),
  startNewChat: vi.fn(),
  toggleSidebar: vi.fn(),
}));

vi.mock('../../hooks/useConversation', () => ({
  useConversation: () => ({
    startNewChat: mocks.startNewChat,
    conversations: mocks.conversations,
  }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: mocks.projects }),
}));
vi.mock('../../hooks/useSidebar', () => ({
  useSidebar: () => ({
    isSidebarOpen: mocks.isSidebarOpen,
    navigationToggleRef: mocks.navigationToggleRef,
    toggleSidebar: mocks.toggleSidebar,
  }),
}));
vi.mock('../../hooks/useAssistant', () => ({
  useAssistant: () => ({ resetActiveAssistant: mocks.resetActiveAssistant }),
}));
vi.mock('./NotificationMenu', () => ({
  default: () => <button aria-label="Notifications">Notifications</button>,
}));

function view(path = '/') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Header />
    </MemoryRouter>
  );
}

describe('Header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSidebarOpen = false;
    mocks.navigationToggleRef.current = null;
  });

  it('preserves the sidebar and new-chat quick actions', () => {
    render(view());

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));

    expect(mocks.toggleSidebar).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'New Chat' }));

    expect(mocks.startNewChat).toHaveBeenCalledOnce();
    expect(mocks.resetActiveAssistant).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeVisible();
  });

  it('hides the duplicate hamburger while navigation is open and restores it when closed', () => {
    const rendered = render(view());

    expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveAttribute('aria-expanded', 'false');
    mocks.isSidebarOpen = true;
    rendered.rerender(view());

    expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Chat' })).toBeVisible();
    mocks.isSidebarOpen = false;
    rendered.rerender(view());

    expect(mocks.navigationToggleRef.current).toBe(screen.getByRole('button', { name: 'Open navigation' }));
  });

  it('does not expose the removed settings gear', () => {
    render(view());

    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('links the current chat project from the top bar without an instructions banner', () => {
    render(view('/conversations/chat'));

    expect(
      screen.getByRole('link', { name: 'Open project: Aurora research' }),
    ).toHaveAttribute('href', '/projects/project');
    expect(screen.queryByText('Project instructions apply')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Chat' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeVisible();
  });

  it.each([
    '/conversations/ordinary',
    '/projects/project',
    '/conversations/missing',
  ])('omits project context on %s', (path) => {
    render(view(path));

    expect(
      screen.queryByRole('link', { name: /Open project:/ }),
    ).not.toBeInTheDocument();
  });
});
