import { useEffect, useState } from 'react';
import { Alert, Button, Modal, Spinner } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import type { ScheduledTask, TaskExecution, TasksClient } from '@gaia-framework/browser-sdk';
import { useTheme } from '../../hooks/useTheme';
import { formatTaskTime, scheduleLabel, taskText } from './taskPresentation';

export default function TaskDetails({
  task,
  service,
  onClose,
}: Readonly<{
  task: ScheduledTask;
  service: TasksClient;
  onClose: () => void;
}>) {
  const { theme } = useTheme();
  const [executions, setExecutions] = useState<TaskExecution[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const conversationId = task.targetConversationId || task.originConversationId;

  useEffect(() => {
    let request: AbortController | undefined;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;

      try {
        const result = await service.listExecutions(task.id, { signal: controller.signal });
        if (controller.signal.aborted) return;

        const ordered = [...result];
        ordered.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        setExecutions(ordered);
        setError('');
      } catch (error_) {
        if (!controller.signal.aborted)
          setError(error_ instanceof Error ? error_.message : 'Unable to load history.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 15_000);

    return () => {
      request?.abort();
      window.clearInterval(timer);
    };
  }, [service, task.id]);

  return (
    <Modal
      show
      onHide={onClose}
      size="lg"
      centered
      className={`tasks-dialog ${theme}`}
      data-bs-theme={theme}
      aria-labelledby="task-details-title"
    >
      <Modal.Header closeButton>
        <Modal.Title id="task-details-title">Task details</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <span className={`task-status task-status--${task.status}`}>{task.status}</span>
        <p className="task-full-text mt-3">{taskText(task)}</p>
        <dl className="task-facts">
          <dt>Type</dt>
          <dd>{task.executionMode === 'run' ? 'AI task' : 'Reminder'}</dd>
          <dt>Schedule</dt>
          <dd>
            {scheduleLabel(task)} · {task.schedule.timezone}
          </dd>
          <dt>Next scheduled</dt>
          <dd>
            {task.status === 'active'
              ? formatTaskTime(task.nextTriggerAt, task.schedule.timezone)
              : 'Not scheduled'}
          </dd>
          <dt>Delivery</dt>
          <dd>{task.deliveryChannels.join(', ')}</dd>
          {task.payload.kind === 'run' && (
            <>
              <dt>Model</dt>
              <dd>{task.payload.model || 'Conversation / server default'}</dd>
            </>
          )}
        </dl>
        {task.payload.kind === 'run' && task.payload.instructions && (
          <details className="mb-3">
            <summary>Saved instructions</summary>
            <p className="task-full-text mt-2">{task.payload.instructions}</p>
          </details>
        )}
        {conversationId && (
          <Link to={`/conversations/${conversationId}`} onClick={onClose}>
            Open conversation →
          </Link>
        )}
        {task.lastErrorMessage && (
          <Alert variant="danger" className="mt-3">
            {task.lastErrorMessage}
          </Alert>
        )}

        <h3 className="h6 mt-4">Execution history</h3>
        {loading && <Spinner size="sm" aria-label="Loading execution history" />}
        {error && <Alert variant="danger">{error}</Alert>}
        {!loading && !error && !executions.length && (
          <p className="tasks-muted">No executions yet. Results will appear here after the task runs.</p>
        )}
        <ul className="task-executions">
          {executions.map((execution) => (
            <li key={execution.id}>
              <div className="task-execution-heading">
                <strong>{execution.status.replace('_', ' ')}</strong>
                <time dateTime={execution.startedAt}>
                  {formatTaskTime(execution.startedAt, task.schedule.timezone)}
                </time>
              </div>
              {(execution.errorMessage || execution.skipReason) && (
                <p>{execution.errorMessage || execution.skipReason}</p>
              )}
              {execution.runId && <small>AI execution · {execution.runId}</small>}
            </li>
          ))}
        </ul>
        <p className="tasks-muted small mt-3">
          Pausing stops future occurrences. An AI execution already in progress may continue; open its
          conversation to manage it or respond to approvals.
        </p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onClose}>
          Close
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
