import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduledTask } from '@gaia-framework/browser-sdk';
import TasksPage from './TasksPage';

const mocks = vi.hoisted(() => ({
  service: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    delete: vi.fn(),
    listExecutions: vi.fn(),
  },
  auth: { currentUser: { id: 'owner' } },
}));

vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({ tasksService: mocks.service }),
}));
vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => mocks.auth }));
vi.mock('../../hooks/useConversation', () => ({
  useConversation: () => ({ conversations: [{ id: 'owned-chat', title: 'Project notes' }] }),
}));
vi.mock('../../hooks/useModels', () => ({
  default: () => ({ models: ['openai/test'], modelCatalog: [] }),
}));

const task: ScheduledTask = {
  id: 'one',
  userId: 'owner',
  triggerType: 'schedule',
  executionMode: 'message',
  status: 'active',
  conversationRoutingPolicy: 'dedicated_conversation',
  deliveryChannels: ['conversation'],
  schedule: { dueAt: '2030-01-01T12:00:00Z', timezone: 'UTC' },
  nextTriggerAt: '2030-01-01T12:00:00Z',
  createdAt: '2029-12-31T12:00:00Z',
  updatedAt: '2029-12-31T12:00:00Z',
  payload: {
    kind: 'message',
    content: [{ type: 'text', text: 'Review synthetic notes' }],
  },
};

const view = () => (
  <MemoryRouter>
    <TasksPage />
  </MemoryRouter>
);

describe('Tasks page', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.currentUser = { id: 'owner' };
    mocks.service.list.mockResolvedValue([task]);
    mocks.service.get.mockResolvedValue(task);
    mocks.service.listExecutions.mockResolvedValue([]);
  });

  it('shows AI-tool-created tasks, filters history and links result conversations', async () => {
    mocks.service.list.mockResolvedValue([
      task,
      {
        ...task,
        id: 'two',
        status: 'completed',
        targetConversationId: 'result-conversation',
      },
    ]);
    render(view());

    expect(await screen.findByText('Review synthetic notes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /History/ }));

    expect(screen.getByRole('link', { name: 'Open conversation' })).toHaveAttribute(
      'href',
      '/conversations/result-conversation',
    );
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
  });

  it('restores the history filter from the URL after navigation or reload', async () => {
    mocks.service.list.mockResolvedValue([
      task,
      {
        ...task,
        id: 'finished',
        status: 'completed',
        payload: {
          kind: 'message',
          content: [{ type: 'text', text: 'Finished reminder' }],
        },
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/tasks?view=history']}>
        <TasksPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Finished reminder')).toBeInTheDocument();
    expect(screen.queryByText('Review synthetic notes')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /History/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('creates a reminder through the shared service and prevents double submissions', async () => {
    let finish!: (value: ScheduledTask) => void;
    mocks.service.create.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(view());
    await screen.findByText('Review synthetic notes');

    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    fireEvent.change(screen.getByLabelText('Reminder message'), {
      target: { value: 'Check the tea' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }));

    expect(mocks.service.create).toHaveBeenCalledTimes(1);
    expect(mocks.service.create.mock.calls[0][0].payload.content[0].text).toBe('Check the tea');

    await act(async () => {
      finish(task);
    });
    expect(await screen.findByText('Task scheduled.')).toBeInTheDocument();
  });

  it('can restore the server default without submitting a model override', async () => {
    mocks.service.create.mockResolvedValue(task);
    render(view());
    await screen.findByText('Review synthetic notes');
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    fireEvent.change(screen.getByLabelText('Task type'), { target: { value: 'run' } });
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Review progress' } });
    fireEvent.click(screen.getByText('Advanced options'));
    const model = screen.getByLabelText('Model');
    fireEvent.change(model, { target: { value: 'openai/test' } });
    expect(model).toHaveValue('openai/test');
    fireEvent.change(model, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }));

    await screen.findByText('Task scheduled.');
    expect(mocks.service.create.mock.calls[0][0].payload).not.toHaveProperty('model');
  });

  it('separates new conversations from existing destinations and saves the selected conversation', async () => {
    mocks.service.create.mockResolvedValue(task);
    render(view());
    await screen.findByText('Review synthetic notes');

    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    expect(screen.getByRole('radio', { name: 'New task conversation' })).toBeChecked();
    expect(screen.queryByLabelText('Conversation')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Existing conversation' }));
    expect(screen.getByLabelText('Conversation')).toBeRequired();
    fireEvent.change(screen.getByLabelText('Conversation'), { target: { value: 'owned-chat' } });
    fireEvent.change(screen.getByLabelText('Reminder message'), { target: { value: 'Review progress' } });
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }));

    await screen.findByText('Task scheduled.');
    expect(mocks.service.create).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'owned-chat', conversationRoutingPolicy: 'reply_to_origin' }),
    );
  });

  it('shows the saved destination during editing without allowing it to change', async () => {
    mocks.service.list.mockResolvedValue([
      { ...task, conversationRoutingPolicy: 'reply_to_origin', originConversationId: 'owned-chat' },
    ]);
    render(view());
    await screen.findByText('Review synthetic notes');

    fireEvent.click(screen.getByRole('button', { name: /More actions for/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));

    expect(screen.getByRole('radio', { name: 'Existing conversation' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'New task conversation' })).toBeDisabled();
    expect(screen.getByLabelText('Conversation')).toBeDisabled();
    expect(screen.getByLabelText('Conversation')).toHaveValue('owned-chat');
  });

  it('only offers Resume for paused tasks, not failed tasks', async () => {
    mocks.service.list.mockResolvedValue([{ ...task, status: 'failed' }]);
    render(view());
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    await screen.findByText('Review synthetic notes');

    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /More actions for/ }));
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
  });

  it('fetches the latest task before saving and blocks a conflicting edit without a write', async () => {
    mocks.service.get.mockResolvedValue({
      ...task,
      payload: { kind: 'message', content: [{ type: 'text', text: 'Changed by the AI tool' }] },
    });
    render(view());
    await screen.findByText('Review synthetic notes');
    fireEvent.click(screen.getByRole('button', { name: /More actions for/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Reminder message'), { target: { value: 'My newer draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('text changed elsewhere');
    expect(mocks.service.get).toHaveBeenCalledWith(task.id);
    expect(mocks.service.update).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Reminder message')).toHaveValue('My newer draft');
  });

  it('preserves form input on save errors without retrying', async () => {
    mocks.service.create.mockRejectedValue(new Error('Unavailable'));
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    fireEvent.change(screen.getByLabelText('Reminder message'), {
      target: { value: 'Saved draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unavailable');
    expect(screen.getByLabelText('Reminder message')).toHaveValue('Saved draft');
    expect(mocks.service.create).toHaveBeenCalledTimes(1);
  });

  it('refreshes after pausing and requires confirmation before deletion', async () => {
    mocks.service.pause.mockImplementation(async () => {
      mocks.service.list.mockResolvedValue([{ ...task, status: 'paused' }]);
    });
    render(view());
    await screen.findByText('Review synthetic notes');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await screen.findByText('Task paused.');
    fireEvent.click(screen.getByRole('button', { name: /Paused/ }));

    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /More actions for/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(mocks.service.delete).not.toHaveBeenCalled();

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Delete task',
      }),
    );
    await waitFor(() => expect(mocks.service.delete).toHaveBeenCalledWith('one'));
  });

  it('loads execution history and shows pending approval guidance', async () => {
    mocks.service.listExecutions.mockResolvedValue([
      {
        id: 'execution',
        status: 'awaiting_run',
        startedAt: '2030-01-01T12:00:00Z',
        runId: 'run-1',
      },
    ]);
    render(view());
    await screen.findByText('Review synthetic notes');
    fireEvent.click(screen.getByRole('button', { name: /More actions for/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details & history' }));

    expect(await screen.findByText('awaiting run')).toBeInTheDocument();
    expect(screen.getByText(/respond to approvals/)).toBeInTheDocument();
  });

  it('aborts obsolete reads and ignores late responses after refresh', async () => {
    let stale!: (tasks: ScheduledTask[]) => void;
    mocks.service.list
      .mockReturnValueOnce(
        new Promise((resolve) => {
          stale = resolve;
        }),
      )
      .mockResolvedValue([]);
    const rendered = render(view());
    const firstSignal = mocks.service.list.mock.calls[0][0].signal as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tasks' }));
    await screen.findByText('No scheduled tasks yet');

    await act(async () => {
      stale([task]);
    });

    expect(firstSignal.aborted).toBe(true);
    expect(screen.queryByText('Review synthetic notes')).not.toBeInTheDocument();
    const lastSignal = mocks.service.list.mock.calls.at(-1)?.[0].signal as AbortSignal;
    rendered.unmount();
    expect(lastSignal.aborted).toBe(true);
  });

  it('clears another user’s rows and editor when authenticated identity changes', async () => {
    const rendered = render(view());
    await screen.findByText('Review synthetic notes');
    fireEvent.click(screen.getByRole('button', { name: /More actions for/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));

    mocks.auth.currentUser = { id: 'other-owner' };
    mocks.service.list.mockResolvedValue([]);
    rendered.rerender(view());

    await screen.findByText('No scheduled tasks yet');
    expect(screen.queryByText('Review synthetic notes')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
