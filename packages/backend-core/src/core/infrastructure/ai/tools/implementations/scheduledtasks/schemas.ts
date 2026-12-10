import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

const taskIdProperty = {
  type: "string",
  description: "The scheduled task identifier.",
  format: "uuid",
} as const;

export const scheduledTaskToolSchemas = defineFunctionToolSchemas({
  create_scheduled_task: {
    name: "create_scheduled_task",
    description: "Create a scheduled task for a future one-time reminder or a recurring cron-based task. The schedule must include exactly one timing mode: recurrenceRule, relative, localDateTime, or dueAt. Prefer structured relative scheduling for phrases like 'in 3 minutes' so the server computes the actual future timestamp.",
    parameters: {
      type: "object",
      properties: {
        commitmentMemoryId: { type: 'string', format: 'uuid', description: 'For an owner-requested reminder linked to an open commitment in this project, supply the ID from query_memory. Retries reuse one task.' },
        executionMode: { type: "string", enum: ["message", "run"], description: "Whether the task sends a message or launches an AI run." },
        conversationRoutingPolicy: {
          type: "string",
          enum: ["reply_to_origin", "dedicated_conversation"],
          description: "Optional routing preference. If omitted, the system replies in the current conversation for one-time message reminders and uses a dedicated task conversation for recurring or run-based work.",
        },
        deliveryChannels: { type: "array", items: { type: "string", enum: ["conversation", "websocket", "email"] }, description: "Delivery channels to fan out the result across." },
        schedule: {
          type: "object",
          description: "Provide exactly one of recurrenceRule, relative, localDateTime, or dueAt.",
          properties: {
            dueAt: { type: "string", description: "Use only when you already have an exact future ISO-8601 instant with timezone or UTC offset." },
            localDateTime: { type: "string", description: "Future local date/time in the provided timezone, for example 2026-03-25T14:30:00 in America/New_York. Use this for explicit local clock times like 'tomorrow at 9am New York time'." },
            relative: {
              type: "object",
              description: "Preferred for requests like 'in 3 minutes' or 'in 2 days'. The server computes the actual dueAt from current time.",
              properties: {
                amount: { type: "number", description: "Positive amount of time to add." },
                unit: { type: "string", enum: ["minutes", "hours", "days", "weeks", "months"], description: "Unit for the relative delay." },
              },
              required: ["amount", "unit"],
            },
            recurrenceRule: { type: "string", description: "Cron expression for recurring execution." },
            timezone: { type: "string", description: "IANA timezone, such as America/New_York. Required for localDateTime and recurrenceRule. Optional for relative and dueAt." },
          },
          oneOf: [
            {
              required: ["recurrenceRule"],
              description: "Use for recurring schedules. Also provide timezone.",
            },
            {
              required: ["relative"],
              description: "Use for delays like 'in 3 minutes'. Timezone is optional.",
            },
            {
              required: ["localDateTime", "timezone"],
              description: "Use for explicit local wall-clock times. Timezone is required.",
            },
            {
              required: ["dueAt"],
              description: "Use for an exact absolute instant. Timezone is optional.",
            },
          ],
        },
        payload: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["message", "run"] },
            content: {
              type: "array",
              description: "Plain text content items to send or use as the run trigger. Provide text only; the system assigns internal content types.",
              items: {
                type: "object",
                properties: {
                  text: {
                    type: "string",
                    description: "Plain text reminder or instruction content. Do not provide internal content type fields.",
                  },
                },
                required: ["text"],
              },
            },
            subject: { type: "string" },
            previewText: { type: "string" },
            instructions: { type: "string" },
            model: { type: "string" },
          },
          required: ["kind", "content"],
        },
      },
      required: ["executionMode", "deliveryChannels", "schedule", "payload"],
    },
  },
  update_scheduled_task: {
    name: "update_scheduled_task",
    description: "Update the routing, delivery, schedule, or payload for an existing scheduled task. Prefer relative scheduling when the user specifies a delay from now.",
    parameters: {
      type: "object",
      properties: {
        taskId: taskIdProperty,
        conversationRoutingPolicy: {
          type: "string",
          enum: ["reply_to_origin", "dedicated_conversation"],
          description: "Optional routing preference. The system keeps ownership of actual conversation identifiers.",
        },
        deliveryChannels: { type: "array", items: { type: "string", enum: ["conversation", "websocket", "email"] } },
        schedule: {
          type: "object",
          properties: {
            dueAt: { type: "string", description: "Updated exact future ISO-8601 instant with timezone or UTC offset." },
            localDateTime: { type: "string", description: "Updated future local date/time in the provided timezone." },
            relative: {
              type: "object",
              description: "Preferred for updates like 'push this back 10 minutes' or 'move it to 2 days from now'.",
              properties: {
                amount: { type: "number", description: "Positive amount of time to add." },
                unit: { type: "string", enum: ["minutes", "hours", "days", "weeks", "months"], description: "Unit for the relative delay." },
              },
              required: ["amount", "unit"],
            },
            recurrenceRule: { type: "string", description: "Updated cron recurrence." },
            timezone: { type: "string", description: "Updated IANA timezone. Required for localDateTime and recurrenceRule. Optional for relative and dueAt." },
          },
        },
        payload: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["message", "run"] },
            content: {
              type: "array",
              description: "Plain text content items to send or use as the run trigger. Provide text only; the system assigns internal content types.",
              items: {
                type: "object",
                properties: {
                  text: {
                    type: "string",
                    description: "Plain text reminder or instruction content. Do not provide internal content type fields.",
                  },
                },
                required: ["text"],
              },
            },
            subject: { type: "string" },
            previewText: { type: "string" },
            instructions: { type: "string" },
            model: { type: "string" },
          },
        },
      },
      required: ["taskId"],
    },
  },
  list_scheduled_tasks: {
    name: "list_scheduled_tasks",
    description: "List the current user's scheduled tasks.",
    parameters: { type: "object", properties: {} },
  },
  get_scheduled_task: {
    name: "get_scheduled_task",
    description: "Get a scheduled task and its current state.",
    parameters: { type: "object", properties: { taskId: taskIdProperty }, required: ["taskId"] },
  },
  pause_scheduled_task: {
    name: "pause_scheduled_task",
    description: "Pause an active scheduled task.",
    parameters: { type: "object", properties: { taskId: taskIdProperty }, required: ["taskId"] },
  },
  resume_scheduled_task: {
    name: "resume_scheduled_task",
    description: "Resume a paused scheduled task.",
    parameters: { type: "object", properties: { taskId: taskIdProperty }, required: ["taskId"] },
  },
  cancel_scheduled_task: {
    name: "cancel_scheduled_task",
    description: "Cancel a scheduled task so it will no longer trigger.",
    parameters: { type: "object", properties: { taskId: taskIdProperty }, required: ["taskId"] },
  },
  delete_scheduled_task: {
    name: "delete_scheduled_task",
    description: "Delete a scheduled task permanently.",
    parameters: { type: "object", properties: { taskId: taskIdProperty }, required: ["taskId"] },
  },
  list_scheduled_task_executions: {
    name: "list_scheduled_task_executions",
    description: "List execution history for a scheduled task.",
    parameters: { type: "object", properties: { taskId: taskIdProperty }, required: ["taskId"] },
  },
  get_scheduled_task_execution: {
    name: "get_scheduled_task_execution",
    description: "Get a specific execution record for a scheduled task.",
    parameters: {
      type: "object",
      properties: {
        taskId: taskIdProperty,
        executionId: { type: "string", description: "The scheduled task execution identifier.", format: "uuid" },
      },
      required: ["taskId", "executionId"],
    },
  },
});
