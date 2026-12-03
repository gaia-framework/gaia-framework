import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import {
  CreateTaskDefinitionRequestSchema,
  UpdateTaskDefinitionRequestSchema,
} from '../../requests/tasks/TaskDefinitionRequestSchema.js';
import { DateTimeSchema, validationResponse } from '../../openapi/coreSchemas.js';

// The live parser coerces dates; the HTTP contract describes JSON date representations, not Date instances.
const scheduleInput = CreateTaskDefinitionRequestSchema.shape.schedule.extend({
  dueAt: z.union([DateTimeSchema, z.number().describe('Milliseconds since the Unix epoch')]).optional(),
});
export const CreateTaskHttpSchema = CreateTaskDefinitionRequestSchema.extend({ schedule: scheduleInput });
export const UpdateTaskHttpSchema = UpdateTaskDefinitionRequestSchema.extend({ schedule: scheduleInput.optional() });
export const TaskDefinitionSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    triggerType: z.literal('schedule'),
    executionMode: z.enum(['message', 'run']),
    status: z.enum(['active', 'paused', 'completed', 'cancelled', 'failed']),
    originConversationId: z.string().nullish(),
    targetConversationId: z.string().nullish(),
    conversationRoutingPolicy: z.enum(['reply_to_origin', 'dedicated_conversation']),
    deliveryChannels: CreateTaskDefinitionRequestSchema.shape.deliveryChannels,
    schedule: z.object({
      dueAt: DateTimeSchema.optional(),
      recurrenceRule: z.string().optional(),
      timezone: z.string(),
    }),
    payload: CreateTaskDefinitionRequestSchema.shape.payload,
    nextTriggerAt: DateTimeSchema,
    lastTriggeredAt: DateTimeSchema.optional(),
    lastRunId: z.string().nullish(),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
    lastErrorMessage: z.string().nullish(),
  })
  .meta({ id: 'CoreTaskDefinition' });
export const TaskExecutionSchema = z
  .object({
    id: z.string(),
    taskDefinitionId: z.string(),
    userId: z.string(),
    executionMode: z.enum(['message', 'run']),
    status: z.enum(['running', 'awaiting_run', 'completed', 'failed', 'cancelled', 'skipped']),
    scheduledFor: DateTimeSchema,
    startedAt: DateTimeSchema,
    completedAt: DateTimeSchema.optional(),
    runId: z.string().nullish(),
    messageId: z.string().nullish(),
    errorMessage: z.string().nullish(),
    skipReason: z.string().nullish(),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
    deliveryChannels: z.array(z.enum(['conversation', 'websocket', 'email'])),
  })
  .meta({ id: 'CoreTaskExecution' });
const errors = { ...errorResponses(401, 403, 429, 500), 400: validationResponse };
const taskExample = {
  id: 'task-1',
  originConversationId: null,
  targetConversationId: null,
  lastRunId: null,
  lastErrorMessage: null,
  userId: 'user-1',
  triggerType: 'schedule',
  executionMode: 'message',
  status: 'active',
  conversationRoutingPolicy: 'dedicated_conversation',
  deliveryChannels: ['conversation'],
  schedule: { dueAt: '2026-10-24T12:00:00.000Z', timezone: 'America/New_York' },
  payload: { kind: 'message', content: [{ type: 'text', text: 'Review the report.' }] },
  nextTriggerAt: '2026-10-24T12:00:00.000Z',
  createdAt: '2026-10-23T12:00:00.000Z',
  updatedAt: '2026-10-23T12:00:00.000Z',
};
const taskResponse = jsonResponse(TaskDefinitionSchema, 'Scheduled task, excluding the internal version', taskExample);
const scheduledRunPayloadExample = {
  kind: 'run',
  content: [{ type: 'text', text: 'Review the saved research and prepare a summary.' }],
  execution: { maxToolCallRounds: null, maxDurationMs: null, budget: { maxRequests: 40 } },
};
const scheduledRunExample = { ...taskExample, executionMode: 'run', payload: scheduledRunPayloadExample };
const createTaskRequest = {
  required: true,
  content: { 'application/json': {
    schema: CreateTaskHttpSchema,
    examples: {
      message: { value: { executionMode: 'message', deliveryChannels: ['conversation'],
        schedule: taskExample.schedule, payload: taskExample.payload } },
      run: { value: { executionMode: 'run', deliveryChannels: ['conversation'],
        schedule: taskExample.schedule, payload: scheduledRunPayloadExample } },
    },
  } },
};
const taskVariantsResponse = {
  description: 'Scheduled message or Run, excluding the internal version',
  content: { 'application/json': { schema: TaskDefinitionSchema,
    examples: { message: { value: taskExample }, run: { value: scheduledRunExample } } } },
};
const executionExample = {
  id: 'execution-1',
  taskDefinitionId: 'task-1',
  userId: 'user-1',
  executionMode: 'message',
  status: 'completed',
  scheduledFor: '2026-10-24T12:00:00.000Z',
  startedAt: '2026-10-24T12:00:00.000Z',
  completedAt: '2026-10-24T12:00:01.000Z',
  createdAt: '2026-10-24T12:00:00.000Z',
  updatedAt: '2026-10-24T12:00:01.000Z',
  deliveryChannels: ['conversation'],
  messageId: 'message-2',
  runId: null,
  errorMessage: null,
  skipReason: null,
};
const taskId = pathParameter('taskId');

export const tasksContract: HttpApiContract = {
  router: 'TaskDefinitionsRouter',
  tags: [{ name: 'Tasks', description: 'Scheduled messages and Runs. All timestamps serialize as ISO 8601 strings.' }],
  components: { schemas: { CoreTaskDefinition: TaskDefinitionSchema, CoreTaskExecution: TaskExecutionSchema } },
  paths: {
    '/': {
      post: {
        operationId: 'createTask',
        summary: 'Schedule a message or Run',
        description:
          'Supply a dueAt, localDateTime or relative schedule and an appropriate timezone. executionMode must agree with payload.kind; reply_to_origin needs an origin conversation. Schedule semantics are validated by the application service. Run payloads may store optional execution budgets, context settings, round limits and deadlines using the same request validator as ordinary Runs. Omitted execution settings defer to Run admission defaults at dispatch; null round/deadline or budget limits request no explicit limit. Model/provider support and effective execution policy are checked when the scheduled Run is admitted, not when its definition is saved.',
        tags: ['Tasks'],
        security: writeSecurity,
        requestBody: createTaskRequest,
        responses: { 201: taskVariantsResponse, ...errors },
      },
      get: {
        operationId: 'listTasks',
        summary: 'List owned scheduled tasks',
        tags: ['Tasks'],
        security: readSecurity,
        responses: { 200: jsonResponse(z.array(TaskDefinitionSchema), 'Owned tasks', [taskExample]), ...errors },
      },
    },
    '/{taskId}': {
      parameters: [taskId],
      get: {
        operationId: 'getTask',
        summary: 'Get an owned scheduled task',
        tags: ['Tasks'],
        security: readSecurity,
        responses: { 200: taskResponse, ...errorResponses(404), ...errors },
      },
      put: {
        operationId: 'updateTask',
        summary: 'Update supplied task fields',
        description: 'Omitting payload retains the stored payload, including its execution settings. Supplying payload replaces it; omit payload.execution in that replacement to restore admission defaults for future dispatches. Explicit null limits and configured budgets are retained when provided.',
        tags: ['Tasks'],
        security: writeSecurity,
        requestBody: jsonBody(UpdateTaskHttpSchema, {
          schedule: { relative: { amount: 2, unit: 'hours' }, timezone: 'America/New_York' },
        }),
        responses: { 200: taskResponse, ...errors },
      },
      delete: {
        operationId: 'deleteTask',
        summary: 'Delete an owned scheduled task',
        tags: ['Tasks'],
        security: writeSecurity,
        responses: { 204: { description: 'Task deleted; empty body' }, ...errors },
      },
    },
    '/{taskId}/pause': {
      parameters: [taskId],
      post: {
        operationId: 'pauseTask',
        summary: 'Pause an owned task',
        tags: ['Tasks'],
        security: writeSecurity,
        responses: { 204: { description: 'Task paused; empty body' }, ...errors },
      },
    },
    '/{taskId}/resume': {
      parameters: [taskId],
      post: {
        operationId: 'resumeTask',
        summary: 'Resume an owned task',
        tags: ['Tasks'],
        security: writeSecurity,
        responses: { 200: taskResponse, ...errors },
      },
    },
    '/{taskId}/cancel': {
      parameters: [taskId],
      post: {
        operationId: 'cancelTask',
        summary: 'Cancel an owned task',
        tags: ['Tasks'],
        security: writeSecurity,
        responses: { 204: { description: 'Task cancelled; empty body' }, ...errors },
      },
    },
    '/{taskId}/executions': {
      parameters: [taskId],
      get: {
        operationId: 'listTaskExecutions',
        summary: 'List executions of an owned task',
        tags: ['Tasks'],
        security: readSecurity,
        responses: {
          200: jsonResponse(z.array(TaskExecutionSchema), 'Task executions without internal versions', [
            executionExample,
          ]),
          ...errors,
        },
      },
    },
    '/{taskId}/executions/{executionId}': {
      parameters: [taskId, pathParameter('executionId')],
      get: {
        operationId: 'getTaskExecution',
        summary: 'Get an owned task execution',
        tags: ['Tasks'],
        security: readSecurity,
        responses: {
          200: jsonResponse(TaskExecutionSchema, 'Task execution without internal version', executionExample),
          ...errorResponses(404),
          ...errors,
        },
      },
    },
  },
};
