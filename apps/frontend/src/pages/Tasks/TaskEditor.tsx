import React, { useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import type { ScheduledTask } from '@gaia-framework/browser-sdk';
import { useConversation } from '../../hooks/useConversation';
import useModels from '../../hooks/useModels';
import { useTheme } from '../../hooks/useTheme';
import { initialTaskForm, type Repeat, type TaskForm } from './taskPresentation';

interface Props {
  task?: ScheduledTask;
  onClose: () => void;
  onSave: (form: TaskForm) => Promise<void>;
}

export default function TaskEditor({ task, onClose, onSave }: Readonly<Props>) {
  const { theme } = useTheme();
  const { conversations } = useConversation();
  const { models, modelCatalog } = useModels();
  const [form, setForm] = useState(() => initialTaskForm(task));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const change = <K extends keyof TaskForm>(key: K, value: TaskForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current) return;

    submitting.current = true;
    setSaving(true);
    setError('');

    try {
      await onSave(form);
      onClose();
    } catch (error_) {
      setError(
        error_ instanceof Error ? error_.message : 'Unable to save. Refresh the list before trying again.',
      );
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal
      show
      onHide={() => !saving && onClose()}
      centered
      className={`tasks-dialog tasks-editor ${theme}`}
      data-bs-theme={theme}
      aria-labelledby="task-editor-title"
    >
      <Modal.Header closeButton={!saving}>
        <Modal.Title id="task-editor-title">{task ? 'Edit task' : 'New scheduled task'}</Modal.Title>
      </Modal.Header>
      <Form onSubmit={save}>
        <Modal.Body>
          {error && (
            <Alert variant="danger" role="alert">
              {error} If the connection failed, check Tasks before submitting again.
            </Alert>
          )}
          <fieldset disabled={saving}>
            <Form.Group className="mb-3" controlId="task-kind">
              <Form.Label>Task type</Form.Label>
              <Form.Select
                value={form.kind}
                disabled={!!task}
                onChange={(event) => change('kind', event.target.value as TaskForm['kind'])}
              >
                <option value="message">Reminder</option>
                <option value="run">AI task</option>
              </Form.Select>
              <Form.Text>
                {form.kind === 'message'
                  ? 'Deliver your message at the scheduled time. No AI generation.'
                  : 'Ask GAIA to carry out instructions later. AI usage and normal approvals apply.'}
              </Form.Text>
            </Form.Group>

            <Form.Group className="mb-3" controlId="task-text">
              <Form.Label>{form.kind === 'message' ? 'Reminder message' : 'Instructions'}</Form.Label>
              <Form.Control
                as="textarea"
                rows={3}
                required
                value={form.text}
                onChange={(event) => change('text', event.target.value)}
                placeholder={
                  form.kind === 'message'
                    ? 'Review the project notes'
                    : 'Prepare a short summary of my project notes'
                }
              />
            </Form.Group>

            <ScheduleFields form={form} change={change} />

            <TaskDestinationFields
              form={form}
              change={change}
              conversations={conversations}
              locked={!!task}
            />

            {form.kind === 'run' && (
              <details className="tasks-advanced">
                <summary>Advanced options</summary>
                <Form.Group className="mt-3" controlId="task-model">
                  <Form.Label>Model</Form.Label>
                  <Form.Select value={form.model} onChange={(event) => change('model', event.target.value)}>
                    <option value="">Use conversation / server default</option>
                    {form.model && !models.includes(form.model) && (
                      <option value={form.model}>{form.model} (saved model)</option>
                    )}
                    {models.map((model) => (
                      <option key={model} value={model}>
                        {modelCatalog?.find((item) => item.id === model)?.displayName || model}
                      </option>
                    ))}
                  </Form.Select>
                  <Form.Text>
                    Model access is checked when the task runs. Other saved execution settings are preserved.
                  </Form.Text>
                </Form.Group>
              </details>
            )}
          </fieldset>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving && <Spinner size="sm" className="me-2" />} {task ? 'Save changes' : 'Schedule task'}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}

function TaskDestinationFields({
  form,
  change,
  conversations,
  locked,
}: Readonly<{
  form: TaskForm;
  change: <K extends keyof TaskForm>(key: K, value: TaskForm[K]) => void;
  conversations: ReadonlyArray<{ id: string; title?: string }>;
  locked: boolean;
}>) {
  return (
    <fieldset disabled={locked} className="tasks-destination mb-3">
      <legend>Deliver results to</legend>
      <div className="tasks-destination__choices">
        <Form.Check
          type="radio"
          name="task-destination"
          id="task-destination-new"
          label="New task conversation"
          checked={form.destination === 'dedicated'}
          onChange={() => change('destination', 'dedicated')}
        />
        <Form.Check
          type="radio"
          name="task-destination"
          id="task-destination-existing"
          label="Existing conversation"
          checked={form.destination === 'existing'}
          onChange={() => change('destination', 'existing')}
        />
      </div>
      {form.destination === 'existing' ? (
        <Form.Group className="mt-3" controlId="task-conversation">
          <Form.Label>Conversation</Form.Label>
          <Form.Select
            required
            value={form.conversationId}
            onChange={(event) => change('conversationId', event.target.value)}
          >
            <option value="">Choose a conversation</option>
            {form.conversationId && !conversations.some((item) => item.id === form.conversationId) && (
              <option value={form.conversationId}>Original conversation</option>
            )}
            {conversations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title || 'Untitled conversation'}
              </option>
            ))}
          </Form.Select>
          {!conversations.length && !form.conversationId && (
            <Form.Text>No conversations yet. Choose a new task conversation instead.</Form.Text>
          )}
        </Form.Group>
      ) : (
        <Form.Text>GAIA creates a separate conversation when this task first runs.</Form.Text>
      )}
      {locked && <Form.Text>Existing tasks keep their destination and delivery channels.</Form.Text>}
    </fieldset>
  );
}

function ScheduleFields({
  form,
  change,
}: Readonly<{
  form: TaskForm;
  change: <K extends keyof TaskForm>(key: K, value: TaskForm[K]) => void;
}>) {
  return (
    <div className="tasks-schedule-fields">
      <Form.Group className="mb-3" controlId="task-repeat">
        <Form.Label>Schedule</Form.Label>
        <Form.Select value={form.repeat} onChange={(event) => change('repeat', event.target.value as Repeat)}>
          <option value="once">Once</option>
          <option value="daily">Every day</option>
          <option value="weekdays">Weekdays</option>
          <option value="weekly">Every week</option>
          <option value="custom">Custom cron schedule</option>
        </Form.Select>
      </Form.Group>

      {form.repeat === 'once' && (
        <Form.Group className="mb-3" controlId="task-date">
          <Form.Label>Date and time</Form.Label>
          <Form.Control
            required
            type="datetime-local"
            value={form.localDateTime}
            onChange={(event) => change('localDateTime', event.target.value)}
          />
        </Form.Group>
      )}
      {form.repeat !== 'once' && form.repeat !== 'custom' && (
        <div className="tasks-form-row">
          <Form.Group className="mb-3" controlId="task-time">
            <Form.Label>Time</Form.Label>
            <Form.Control
              required
              type="time"
              value={form.time}
              onChange={(event) => change('time', event.target.value)}
            />
          </Form.Group>
          {form.repeat === 'weekly' && (
            <Form.Group className="mb-3" controlId="task-weekday">
              <Form.Label>Day</Form.Label>
              <Form.Select value={form.weekday} onChange={(event) => change('weekday', event.target.value)}>
                {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(
                  (day, index) => (
                    <option key={day} value={index}>
                      {day}
                    </option>
                  ),
                )}
              </Form.Select>
            </Form.Group>
          )}
        </div>
      )}
      {form.repeat === 'custom' && (
        <Form.Group className="mb-3" controlId="task-cron">
          <Form.Label>Cron expression</Form.Label>
          <Form.Control required value={form.cron} onChange={(event) => change('cron', event.target.value)} />
          <Form.Text>
            Seconds, minutes, hours, day of month, month, day of week. Example: 0 0 9 * * 1-5.
          </Form.Text>
        </Form.Group>
      )}

      <Form.Group className="mb-3" controlId="task-timezone">
        <Form.Label>Timezone</Form.Label>
        <Form.Control
          required
          value={form.timezone}
          onChange={(event) => change('timezone', event.target.value)}
          placeholder="America/New_York"
        />
        <Form.Text>All times above use this timezone, including daylight-saving changes.</Form.Text>
      </Form.Group>
    </div>
  );
}
