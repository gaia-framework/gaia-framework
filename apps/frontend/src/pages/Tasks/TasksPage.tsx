import { FiCalendar, FiSearch } from 'react-icons/fi';
import ItemActionsMenu from '../../components/Layout/ItemActionsMenu';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { Link, useSearchParams } from 'react-router-dom';
import AddIcon from '@mui/icons-material/Add';
import EventAvailableIcon from '@mui/icons-material/EventAvailable';
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { ScheduledTask } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useAuth } from '../../hooks/useAuth';
import {
  createTaskFromForm,
  formatTaskTime,
  scheduleLabel,
  taskText,
  updateTaskFromForm,
  type TaskForm,
} from './taskPresentation';
import { useScheduledTasks } from './useScheduledTasks';
import TaskEditor from './TaskEditor';
import TaskDetails from './TaskDetails';
import './TasksPage.css';

type Filter = 'upcoming' | 'paused' | 'history' | 'all';
type Action = 'pause' | 'resume' | 'cancel' | 'delete';
const actionNotices: Record<Action, string> = {
  pause: 'Task paused.',
  resume: 'Task resumed.',
  cancel: 'Task cancelled.',
  delete: 'Task deleted.',
};

export default function TasksPage() {
  const { currentUser } = useAuth();

  return <OwnedTasksPage key={currentUser?.id ?? 'signed-out'} />;
}

function OwnedTasksPage() {
  const { tasksService } = useServices();
  const { theme } = useTheme();
  const { tasks, loading, error, refresh } = useScheduledTasks(tasksService);
  const [params, setParams] = useSearchParams();
  const requestedFilter = params.get('view');
  const filter: Filter =
    requestedFilter === 'paused' || requestedFilter === 'history' || requestedFilter === 'all'
      ? requestedFilter
      : 'upcoming';
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<ScheduledTask | 'new' | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ task: ScheduledTask; action: 'cancel' | 'delete' } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const actionPending = useRef(false);
  const confirmButtonText = confirm?.action === 'delete' ? 'Delete task' : 'Cancel task';
  const selected = tasks.find((task) => task.id === detailId);
  const visible = tasks
    .filter(
      (task) => matchesFilter(task, filter) && taskText(task).toLowerCase().includes(search.toLowerCase()),
    )
    .sort((a, b) =>
      filter === 'history'
        ? b.updatedAt.localeCompare(a.updatedAt)
        : a.nextTriggerAt.localeCompare(b.nextTriggerAt),
    );

  function setFilter(value: Filter) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('view', value);

        return next;
      },
      { replace: true },
    );
  }

  async function save(form: TaskForm) {
    if (editor && editor !== 'new') {
      const update = updateTaskFromForm(editor, form);

      if (Object.keys(update).length) {
        const latest = await tasksService.get(editor.id);
        await tasksService.update(editor.id, updateTaskFromForm(editor, form, latest));
      }
      setNotice('Task updated.');
    } else {
      await tasksService.create(createTaskFromForm(form));
      setFilter('upcoming');
      setNotice('Task scheduled.');
    }

    await refresh();
  }

  async function act(task: ScheduledTask, action: Action) {
    if (actionPending.current) return;

    actionPending.current = true;
    setBusy(task.id);
    setActionError('');

    try {
      await tasksService[action](task.id);
      setConfirm(null);
      setNotice(actionNotices[action]);
      await refresh();
    } catch (error_) {
      setActionError(error_ instanceof Error ? error_.message : 'Unable to update the task.');
    } finally {
      actionPending.current = false;
      setBusy(null);
    }
  }

  return (
    <main className={`tasks-page workspace-page-scroll ${theme}`} data-bs-theme={theme} aria-labelledby="tasks-title">
      <div className="workspace-page-body">
        <WorkspacePageHeader title="Scheduled tasks" icon={<FiCalendar />}
          description="Manage reminders, recurring tasks and past runs." id="tasks-title">
          <Button onClick={() => setEditor('new')}>
            <AddIcon fontSize="small" /> New task
          </Button>
        </WorkspacePageHeader>

        <div className="tasks-toolbar">
          <fieldset className="tasks-filters scheduled-task-filters">
            <legend className="visually-hidden">Filter tasks</legend>
            {(['upcoming', 'paused', 'history', 'all'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === 'all' ? 'All' : value[0].toUpperCase() + value.slice(1)}{' '}
                <span>{tasks.filter((task) => matchesFilter(task, value)).length}</span>
              </button>
            ))}
          </fieldset>
        </div>
        <div className="tasks-search-row">
          <div className="workspace-search">
            <FiSearch aria-hidden="true" />
            <Form.Control
              aria-label="Search tasks"
              placeholder="Search your tasks"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              type="search"
            />
          </div>
          <Button variant="outline-secondary" onClick={() => void refresh()} aria-label="Refresh tasks">
            <RefreshIcon fontSize="small" />
          </Button>
        </div>

        {notice && (
          <Alert variant="success" dismissible onClose={() => setNotice('')} role="status">
            {notice}
          </Alert>
        )}
        {error && (
          <Alert variant="danger" role="alert">
            {error}{' '}
            <Button variant="link" onClick={() => void refresh()}>
              Try again
            </Button>
          </Alert>
        )}
        {actionError && !confirm && (
          <Alert variant="danger" role="alert">
            {actionError}
          </Alert>
        )}
        {loading && (
          <output className="tasks-empty d-block">
            <Spinner size="sm" /> Loading tasks…
          </output>
        )}
        {!loading && !error && !visible.length && (
          <div className="workspace-empty gaia-themed-actions tasks-empty">
            <EventAvailableIcon />
            <h2>{tasks.length ? 'No matching tasks' : 'No scheduled tasks yet'}</h2>
            <p>
              {tasks.length
                ? 'Create a new task, or use the filters to view your other tasks.'
                : 'Schedule a reminder or ask GAIA to work on something later.'}
            </p>
            {!tasks.length && (
              <Button variant="primary" onClick={() => setEditor('new')}>
                Create your first task
              </Button>
            )}
          </div>
        )}

        <ul className="tasks-list">
          {visible.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              busy={busy !== null}
              onDetails={() => setDetailId(task.id)}
              onEdit={() => setEditor(task)}
              onAction={(action) => {
                if (action === 'delete' || action === 'cancel') {
                  setActionError('');
                  setConfirm({ task, action });
                } else {
                  void act(task, action);
                }
              }}
            />
          ))}
        </ul>
      </div>

      {editor && (
        <TaskEditor
          task={editor === 'new' ? undefined : editor}
          onClose={() => setEditor(null)}
          onSave={save}
        />
      )}
      {selected && <TaskDetails task={selected} service={tasksService} onClose={() => setDetailId(null)} />}
      {confirm && (
        <Modal
          show
          onHide={() => !busy && setConfirm(null)}
          centered
          className={`tasks-dialog ${theme}`}
          data-bs-theme={theme}
          aria-labelledby="task-confirm-title"
        >
          <Modal.Header closeButton={!busy}>
            <Modal.Title id="task-confirm-title">
              {confirm.action === 'delete' ? 'Delete task?' : 'Cancel task?'}
            </Modal.Title>
          </Modal.Header>
          <Modal.Body>
            {actionError && (
              <Alert variant="danger" role="alert">
                {actionError}
              </Alert>
            )}
            <p>
              {confirm.action === 'delete'
                ? 'Remove this task and its execution history. Existing conversation messages are kept.'
                : 'Stop future occurrences and keep this task in history.'}
            </p>
            <p className="tasks-muted">
              An AI execution already in progress may continue. Manage it from its conversation.
            </p>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline-secondary" disabled={!!busy} onClick={() => setConfirm(null)}>
              Keep task
            </Button>
            <Button variant="danger" disabled={!!busy} onClick={() => void act(confirm.task, confirm.action)}>
              {busy ? 'Working…' : confirmButtonText}
            </Button>
          </Modal.Footer>
        </Modal>
      )}
    </main>
  );
}

function matchesFilter(task: ScheduledTask, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'upcoming') return task.status === 'active';
  if (filter === 'paused') return task.status === 'paused';

  return ['completed', 'cancelled', 'failed'].includes(task.status);
}

function TaskCard({
  task,
  busy,
  onDetails,
  onEdit,
  onAction,
}: Readonly<{
  task: ScheduledTask;
  busy: boolean;
  onDetails: () => void;
  onEdit: () => void;
  onAction: (action: Action) => void;
}>) {
  const editable = ['active', 'paused', 'failed'].includes(task.status);
  const conversationId = task.targetConversationId || task.originConversationId;

  return (
    <li className="task-card">
      <div className="task-card__icon">
        {task.executionMode === 'run' ? <AutoAwesomeIcon /> : <NotificationsNoneIcon />}
      </div>
      <div className="task-card__body">
        <div className="task-card__eyebrow">
          <span>{task.executionMode === 'run' ? 'AI task' : 'Reminder'}</span>
          <span className={`task-status task-status--${task.status}`}>{task.status}</span>
        </div>
        <button type="button" className="task-card__title" onClick={onDetails}>
          {taskText(task)}
        </button>
        <p className="task-card__schedule">
          {scheduleLabel(task)} · {task.schedule.timezone}
        </p>
        <p className="task-card__next">{taskTimingLabel(task)}</p>
        {task.lastErrorMessage && <p className="text-danger">{task.lastErrorMessage}</p>}
        <div className="task-card__actions">
          {conversationId && (
            <Link className="btn btn-sm btn-outline-secondary" to={`/conversations/${conversationId}`}>
              Open conversation
            </Link>
          )}
          {task.status === 'active' && (
            <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => onAction('pause')}>
              Pause
            </Button>
          )}
          {task.status === 'paused' && (
            <Button size="sm" variant="outline-primary" disabled={busy} onClick={() => onAction('resume')}>
              Resume
            </Button>
          )}
          <ItemActionsMenu name={taskText(task)} actions={[
            { label: 'Details & history', onSelect: onDetails },
            ...(editable ? [
              { label: 'Edit', disabled: busy, onSelect: onEdit },
              { label: 'Cancel task', disabled: busy, onSelect: () => onAction('cancel') },
            ] : []),
            { label: 'Delete', danger: true, disabled: busy, onSelect: () => onAction('delete') },
          ]} />
        </div>
      </div>
    </li>
  );
}

function taskTimingLabel(task: ScheduledTask): string {
  if (task.status === 'active') return `Next: ${formatTaskTime(task.nextTriggerAt, task.schedule.timezone)}`;
  if (task.lastTriggeredAt)
    return `Last ran: ${formatTaskTime(task.lastTriggeredAt, task.schedule.timezone)}`;

  return 'No upcoming execution';
}
