---
title: Scheduled tasks
---

The **Tasks** sidebar page lists your scheduled work, including tasks created by
GAIA's AI tools. The page and tools use the same owned task definitions and
scheduler. No browser tab needs to stay open for an enabled backend scheduler to
execute a task.

## Create a task

Choose **New task**, then select:

- **Reminder** to deliver the message you enter without generating an AI response.
- **AI task** to run instructions through GAIA's normal Run engine at the scheduled
  time. Normal model access, permissions, execution policies and approvals apply.

Choose a one-time date and time, a daily/weekday/weekly repeat, or a custom cron
expression. Times use the displayed IANA timezone, not necessarily your device's
timezone. The backend validates schedules and calculates daylight-saving changes.
Custom cron expressions use seconds, minutes, hours, day of month, month and day of
week; `0 0 9 * * 1-5` means weekdays at 09:00.

Under **Deliver results to**, choose **New task conversation** to create a separate
chat when the task first runs, or **Existing conversation** to reveal a picker for
chats you own. AI tasks optionally select a model under **Advanced options**; leaving it
unset retains normal conversation/server default resolution. Access to that model
is checked when the task runs, not when the schedule is saved.

## Manage and inspect

Use **Upcoming**, **Paused**, **History**, or **All**, and search the task's
message/instructions. **Details & history** shows the full content, timezone,
schedule, delivery channels, model, execution outcomes and errors. Open the linked
conversation to read results or manage a Run awaiting approval.

- **Edit** changes content, schedule or an AI task's model. Existing destinations,
  delivery channels, instructions and execution settings are preserved. Editing
  just the schedule does not replace the payload. Unsupported custom schedules
  remain editable as cron rather than being approximated by a preset.
- Before saving an edit, the page reloads the task to preserve newer fields you
  did not change. If the same field changed elsewhere, your draft stays open with
  a conflict message; close and reopen Edit to review the latest version. This is
  an editor freshness check, not an atomic cross-client compare-and-swap API.
- **Pause / Resume** controls future occurrences of active/paused tasks. A failed
  task is not resumable through this action. A one-time task whose time has
  passed must be rescheduled before resuming.
- **Cancel task** stops future occurrences and retains its definition/history.
- **Delete** removes the task and its execution history after confirmation.
  Existing conversation messages remain.

Pausing, cancelling or deleting a schedule is not a guarantee that an already
admitted AI Run stops. Open its conversation to manage that Run. The page refreshes
while visible and on window focus; it reloads durable state after navigation or a
browser refresh. A network error during creation can leave the outcome uncertain:
check the list before submitting again.

## SDK and API

Both browser and Node `GaiaFrameworkClient` expose `client.tasks`. The client
supports `list`, `get`, `create`, `update`, `pause`, `resume`, `cancel`, `delete`,
`listExecutions`, and `getExecution`, with standard request options including an
abort signal. Aborting an HTTP request does not cancel an already saved schedule.

```typescript
const task = await client.tasks.create({
  executionMode: 'message',
  conversationRoutingPolicy: 'dedicated_conversation',
  deliveryChannels: ['conversation'],
  schedule: {
    relative: { amount: 2, unit: 'minutes' },
    timezone: 'America/New_York',
  },
  payload: {
    kind: 'message',
    content: [{ type: 'text', text: 'Review the project notes.' }],
  },
});

await client.tasks.pause(task.id);
```

The authenticated HTTP interface remains `/api/v1/tasks`. No new endpoint,
migration, tool schema or scheduler is introduced by the Tasks page. See
[Scheduled Tasks Architecture](../architecture/tasks.md) for worker composition,
durability, delivery and Run lifecycle details.
