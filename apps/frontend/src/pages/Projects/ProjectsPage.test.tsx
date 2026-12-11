import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@gaia-framework/browser-sdk';
import {
  ProjectsContext,
  type ProjectsState,
} from '../../contexts/ProjectsContext';
import ProjectsPage from './ProjectsPage';
import ProjectEditor from './ProjectEditor';
import MoveConversationDialog from './MoveConversationDialog';
import ProjectsSection from '../../components/Sidebar/ProjectsSection';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  addConversation: vi.fn(),
  move: vi.fn(),
  remove: vi.fn(),
  refresh: vi.fn(),
  extraChats: [] as Array<{
    id: string;
    title: string;
    model: string;
    projectId: string;
  }>,
}));
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ currentUser: { id: 'owner' } }),
}));
vi.mock('../../hooks/useAssistant', () => ({
  useAssistant: () => ({ assistants: [{ id: 'reviewer', name: 'Reviewer', model: 'fixture/reviewer' }] }),
}));
vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({ projectsService: mocks }),
}));
vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));
vi.mock('../../hooks/useModels', () => ({
  default: () => ({ selectedModel: 'fixture/model' }),
}));
vi.mock('../../hooks/useConversation', () => ({
  useConversation: () => ({
    addConversation: mocks.addConversation,
    activeConversationId: 'chat',
    conversations: [
      ...mocks.extraChats,
      {
        id: 'chat',
        title: 'Aurora notes',
        model: 'fixture/model',
        projectId: 'project',
        hasUnread: true,
      },
      { id: 'elsewhere', title: 'Other chat', model: 'fixture/model' },
    ],
  }),
}));
const project: Project = {
  id: 'project',
  userId: 'owner',
  name: 'Aurora',
  instructions: 'Use metric units.',
  pinned: false,
  revision: 3,
  createdAt: '',
  updatedAt: '',
};
const state = (): ProjectsState => ({
  projects: [project],
  loading: false,
  error: '',
  refresh: mocks.refresh,
  move: mocks.move,
  remove: mocks.remove,
});
function view(children: React.ReactNode) {
  return (
    <ProjectsContext.Provider value={state()}>
      <MemoryRouter>{children}</MemoryRouter>
    </ProjectsContext.Provider>
  );
}

describe('Projects UI', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.extraChats = [];
    mocks.refresh.mockResolvedValue(undefined);
  });

  it('reserves the previous sidebar height on reload until the server supplies the projects', () => {
    const renderSidebar = (projects: Project[], loading: boolean) => (
      <ProjectsContext.Provider value={{ ...state(), projects, loading }}>
        <MemoryRouter><ProjectsSection onNavigate={vi.fn()} /></MemoryRouter>
      </ProjectsContext.Provider>
    );
    const storageKey = 'gaia:sidebar-project-height:owner';
    try {
      const previous = render(renderSidebar([project], false));
      const list = previous.container.querySelector('.sidebar-project-list')!;
      vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 220, 176));
      fireEvent(window, new Event('pagehide'));
      previous.unmount();

      const current = render(renderSidebar([], true));
      const loadingList = current.container.querySelector('.sidebar-project-list');
      expect(loadingList).toHaveStyle({ minHeight: '176px' });
      expect(screen.queryByRole('button', { name: 'New chat in Aurora' })).toBeNull();

      current.rerender(renderSidebar([{ ...project, pinned: true }], false));
      expect(screen.getByRole('button', { name: 'New chat in Aurora' })).toBeVisible();
      expect(loadingList).not.toHaveStyle({ minHeight: '176px' });
    } finally {
      sessionStorage.removeItem(storageKey);
    }
  });

  it('starts a chat in the sidebar project and navigates only on success', async () => {
    mocks.addConversation.mockRejectedValueOnce(new Error('Try again'));
    const onNavigate = vi.fn();
    render(view(<ProjectsSection onNavigate={onNavigate} />));
    const create = screen.getByRole('button', { name: 'New chat in Aurora' });
    fireEvent.click(create);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t create a chat');
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(create);
    await waitFor(() => expect(onNavigate).toHaveBeenCalledOnce());
    expect(mocks.addConversation).toHaveBeenLastCalledWith(
      'New chat', 'fixture/model', undefined, undefined, { projectId: 'project' },
    );
  });

  it('keeps the loaded overview and search results visible during a project refresh', () => {
    const renderOverview = (projects: Project[], loading: boolean) => (
      <ProjectsContext.Provider value={{ ...state(), projects, loading }}>
        <MemoryRouter><ProjectsPage /></MemoryRouter>
      </ProjectsContext.Provider>
    );
    const { rerender } = render(renderOverview([], true));
    expect(screen.getByRole('status')).toHaveTextContent('Loading projects');

    rerender(renderOverview([project], false));
    const card = screen.getByRole('link', { name: /Aurora/ });
    rerender(renderOverview([project], true));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Aurora/ })).toBe(card);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
    expect(screen.getByText('No matching projects')).toBeVisible();
  });

  it('pins from the project page with the current revision', async () => {
    render(<ProjectsContext.Provider value={state()}>
      <MemoryRouter initialEntries={['/projects/project']}>
        <Routes><Route path="/projects/:projectId" element={<ProjectsPage />} /></Routes>
      </MemoryRouter>
    </ProjectsContext.Provider>);
    const pin = screen.getByRole('button', { name: 'Pin Aurora', pressed: false });
    fireEvent.click(pin);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    expect(mocks.update).toHaveBeenCalledWith('project', { pinned: true, expectedRevision: 3 });
  });

  it('shows the failure and reloads a stale pin without overwriting the project', async () => {
    mocks.update.mockRejectedValue(new Error('Project changed elsewhere.'));
    render(<ProjectsContext.Provider value={state()}>
      <MemoryRouter initialEntries={['/projects/project']}>
        <Routes><Route path="/projects/:projectId" element={<ProjectsPage />} /></Routes>
      </MemoryRouter>
    </ProjectsContext.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Pin Aurora' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Project changed elsewhere.');
    expect(mocks.update).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('filters project chats, explains memory scope and creates a correctly assigned chat', async () => {
    render(
      <ProjectsContext.Provider value={state()}>
        <MemoryRouter initialEntries={['/projects/project']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectsPage />} />
          </Routes>
        </MemoryRouter>
      </ProjectsContext.Provider>,
    );

    expect(screen.getByText('Aurora notes')).toBeInTheDocument();
    expect(screen.queryByText('Other chat')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Default context: personal and Default-project/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Unread conversation')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));

    await waitFor(() =>
      expect(mocks.addConversation).toHaveBeenCalledWith(
        'New chat',
        'fixture/model',
        undefined,
        undefined,
        { projectId: 'project' },
      ),
    );
    fireEvent.change(screen.getByLabelText('Search project chats'), {
      target: { value: 'absent' },
    });
    expect(screen.getByText('No matching chats')).toBeInTheDocument();
  });

  it('allows a one-chat Assistant override or no Assistant without editing the project', async () => {
    render(
      <ProjectsContext.Provider value={{ ...state(), projects: [{ ...project, defaultAssistantId: 'saved' }] }}>
        <MemoryRouter initialEntries={['/projects/project']}>
          <Routes><Route path="/projects/:projectId" element={<ProjectsPage />} /></Routes>
        </MemoryRouter>
      </ProjectsContext.Provider>,
    );

    const choose = screen.getByRole('button', { name: 'Choose Assistant for new chat' });
    fireEvent.click(choose);
    fireEvent.click(screen.getByText('Reviewer'));
    await waitFor(() => expect(mocks.addConversation).toHaveBeenCalledWith(
      'New chat', 'fixture/reviewer', undefined, 'reviewer', { projectId: 'project' },
    ));

    fireEvent.click(choose);
    fireEvent.click(screen.getByText('No Assistant'));
    await waitFor(() => expect(mocks.addConversation).toHaveBeenCalledWith(
      'New chat', 'fixture/model', undefined, null, { projectId: 'project' },
    ));
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('preserves the settings draft on conflicts and sends the original revision', async () => {
    mocks.update.mockRejectedValue(
      new Error('Project changed elsewhere. Reload before saving.'),
    );
    const saved = vi.fn();
    render(
      view(
        <ProjectEditor project={project} onClose={vi.fn()} onSaved={saved} />,
      ),
    );
    expect(screen.getByRole('dialog', { name: 'Project settings' })).toBeVisible();
    // A Default project may still become Project-only; that boundary cannot be relaxed afterwards.
    expect(screen.getByLabelText('Memory and knowledge')).toBeEnabled();

    fireEvent.change(screen.getByLabelText('Project name'), {
      target: { value: 'New name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Project changed elsewhere',
      ),
    );
    expect(screen.getByLabelText('Project name')).toHaveValue('New name');
    expect(mocks.update).toHaveBeenCalledWith('project', {
      name: 'New name',
      instructions: 'Use metric units.',
      expectedRevision: 3,
    });
    expect(saved).not.toHaveBeenCalled();
  });

  it('keeps a Project-only project from returning to Default', () => {
    render(view(<ProjectEditor project={{ ...project, memoryMode: 'project-only' }} onClose={vi.fn()} onSaved={vi.fn()} />));
    expect(screen.getByLabelText('Memory and knowledge')).toHaveValue('project-only');
    expect(screen.getByLabelText('Memory and knowledge')).toBeDisabled();
  });

  it('creates a Project-only project only after an explicit creation-time choice', async () => {
    mocks.create.mockResolvedValue({ ...project, memoryMode: 'project-only' });
    const saved = vi.fn();
    render(view(<ProjectEditor onClose={vi.fn()} onSaved={saved} />));
    expect(screen.getByLabelText('Memory and knowledge')).toHaveValue('default');

    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Private research' } });
    fireEvent.change(screen.getByLabelText('Memory and knowledge'), { target: { value: 'project-only' } });
    expect(screen.getByText(/does not restrict connected services/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(mocks.create).toHaveBeenCalledWith({ name: 'Private research', instructions: '', memoryMode: 'project-only' });
  });

  it('submits no-project as null and keeps an active-Run rejection visible', async () => {
    mocks.move.mockRejectedValue(new Error('Finish the active Run first'));
    const close = vi.fn();
    render(
      view(
        <MoveConversationDialog
          conversation={{
            id: 'chat',
            userId: 'owner',
            title: 'Aurora notes',
            model: 'fixture',
            projectId: 'project',
          }}
          onClose={close}
        />,
      ),
    );
    expect(screen.getByRole('dialog', { name: 'Move chat' })).toBeVisible();

    fireEvent.change(screen.getByLabelText('Project'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move chat' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Finish the active Run',
      ),
    );
    expect(mocks.move).toHaveBeenCalledWith('chat', null);
    expect(close).not.toHaveBeenCalled();
  });

  it('separates sidebar navigation, project creation and keyboard-accessible disclosure', () => {
    render(view(<ProjectsSection onNavigate={vi.fn()} />));

    expect(screen.getByRole('link', { name: 'Projects' })).toHaveAttribute(
      'href',
      '/projects',
    );
    expect(screen.getByRole('link', { name: 'Aurora' })).toHaveAttribute(
      'href',
      '/projects/project',
    );
    expect(screen.queryByText('View all projects')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Aurora notes/ }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Expand Aurora chats' }),
    );
    expect(screen.getByRole('link', { name: /Aurora notes/ })).toHaveAttribute(
      'href',
      '/conversations/chat',
    );
    expect(
      screen.getByRole('button', { name: 'Collapse Aurora chats' }),
    ).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(screen.getByRole('dialog', { name: 'New project' })).toBeVisible();
  });

  it('keeps deletion in settings and requires a separate confirmation', async () => {
    render(
      <ProjectsContext.Provider value={state()}>
        <MemoryRouter initialEntries={['/projects/project']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectsPage />} />
          </Routes>
        </MemoryRouter>
      </ProjectsContext.Provider>,
    );

    expect(
      screen.queryByRole('button', { name: 'Delete project' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));

    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Delete Aurora?' })).toBeVisible(),
    );
    expect(
      screen.getByText(/Remaining chats and their history will be kept/),
    ).toBeInTheDocument();
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('reveals project chats five at a time without highlighting an inactive chat', () => {
    mocks.extraChats = Array.from({ length: 19 }, (_, index) => ({
      id: `extra-${index}`,
      title: `Preview chat ${index + 1}`,
      model: 'fixture/model',
      projectId: 'project',
    }));
    const { container } = render(
      <ProjectsContext.Provider value={state()}>
        <MemoryRouter initialEntries={['/projects/project']}>
          <ProjectsSection onNavigate={vi.fn()} />
        </MemoryRouter>
      </ProjectsContext.Provider>,
    );

    expect(container.querySelectorAll('a.project-chat-link')).toHaveLength(5);
    expect(
      container.querySelector('.project-chat-link[aria-current="page"]'),
    ).toBeNull();
    expect(screen.getByRole('link', { name: 'Aurora' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    for (const count of [10, 15, 20]) {
      fireEvent.click(
        screen.getByRole('button', { name: 'Load more chats in Aurora' }),
      );
      expect(container.querySelectorAll('a.project-chat-link')).toHaveLength(
        count,
      );
    }

    expect(
      screen.queryByRole('button', { name: 'Load more chats in Aurora' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Aurora notes/ })).toHaveAttribute(
      'href',
      '/conversations/chat',
    );
  });
});
