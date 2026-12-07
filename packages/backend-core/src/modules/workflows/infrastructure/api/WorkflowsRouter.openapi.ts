import { resourceBindingsSchema } from '../../domain/WorkflowValidation.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../shared/http/openapi/HttpApiContract.js';
import {
  jsonResponse,
  jsonBody,
  errorResponses,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../shared/http/openapi/contractHelpers.js';
import * as req from './requests/WorkflowRequests.js';
import * as model from './openapi/WorkflowSchemas.js';
import * as samples from './openapi/WorkflowExamples.js';

const tags = ['Workflows'];
const tag = {
  name: 'Workflows',
  description: 'Owner-scoped published workflows, runtime profiles and executions. Requires workflows.enabled.',
};
const example = samples.graph;
const errors = errorResponses(400, 401, 403, 404, 409, 410, 412, 422, 428, 429, 503);
const commonPaging = [
  queryParameter('limit', z.number().int().min(1).max(100), 'Maximum rows in this page'),
  queryParameter('cursor', z.string().min(1).max(1024), 'Opaque continuation from the preceding page'),
  queryParameter('projectId', z.string(), 'Restrict results to this project'),
];
const paging = [
  ...commonPaging,
  queryParameter('status', z.enum(['active', 'archived'])),
  queryParameter('search', z.string().max(160), 'Case-insensitive literal substring of the workflow name'),
];
const executionPaging = [
  ...commonPaging,
  queryParameter(
    'status',
    z.enum(['pending', 'running', 'waiting', 'cancelling', 'needs_attention', 'completed', 'failed', 'cancelled']),
  ),
  queryParameter('since', z.iso.datetime(), 'Earliest start timestamp'),
  queryParameter('until', z.iso.datetime(), 'Latest start timestamp'),
  queryParameter('workflowId', z.string()),
  queryParameter('parentExecutionId', z.string(), 'Limit to direct child executions'),
];
const nextCursor = z.string().nullable();
const id = pathParameter('id');
const bind = pathParameter('bindingId');
const key = z
  .string()
  .min(1)
  .max(180)
  .meta({ param: { name: 'Idempotency-Key', in: 'header', required: true } });
const match = z
  .string()
  .regex(/^"\d+(?:-\d+)?"$/)
  .meta({ param: { name: 'If-Match', in: 'header', required: true } });
type Parameter = ReturnType<typeof pathParameter>;
function read(
  operationId: keyof typeof samples.responses,
  summary: string,
  schema: z.ZodType,
  parameters: Parameter[] = [],
) {
  return {
    operationId,
    summary,
    tags,
    security: readSecurity,
    parameters,
    responses: { 200: jsonResponse(schema, summary, samples.responses[operationId]), ...errors },
  };
}
function write(
  operationId: keyof typeof samples.responses,
  summary: string,
  body: z.ZodType | undefined,
  out: z.ZodType,
  parameters: Parameter[],
  status = 200,
  example?: unknown,
) {
  return {
    operationId,
    summary,
    tags,
    security: writeSecurity,
    parameters,
    ...(body ? { requestBody: jsonBody(body, example ?? samples.requests[operationId]) } : {}),
    responses: { [status]: jsonResponse(out, summary, samples.responses[operationId]), ...errors },
  };
}
const saved = z.object({ workflow: model.workflow });
const published = z.object({ version: model.version });
const started = z.object({ execution: model.execution });
const commandResult = z.object({ command: model.command, execution: model.execution });
const bound = z.object({ binding: model.binding });
const approved = z.object({ approval: model.approval });

export const workflowsHttpContract: HttpApiContract = {
  router: 'WorkflowsRouter',
  tags: [tag],
  paths: {
    '/{id}/template': {
      get: read(
        'exportWorkflowTemplate',
        'Export a private draft or a published version with replacement slots',
        z.object({ template: req.portableTemplate }),
        [id, queryParameter('version', z.string().regex(/^\d+$/))],
      ),
    },
    '/imports': {
      post: write(
        'importWorkflowTemplate',
        'Import a portable template into a new private draft',
        req.templateImport,
        saved,
        [],
        201,
        { template: samples.template, bindings: {} },
      ),
    },
    '/': {
      get: read(
        'listWorkflows',
        'List accessible workflows',
        z.object({ workflows: z.array(model.workflow), nextCursor }),
        paging,
      ),
      post: write('createWorkflow', 'Create a workflow draft', req.create, saved, [], 201, {
        name: 'Readiness check',
        draft: example,
      }),
    },
    '/{id}': {
      get: read('getWorkflow', 'Read an owned workflow', saved, [id]),
      patch: write('updateWorkflow', 'Edit or archive a workflow', req.edit, saved, [id, match]),
    },
    '/{id}/draft': {
      get: read(
        'getWorkflowDraft',
        'Read the editable draft and its revision',
        z.object({ draft: req.draft, resourceBindings: resourceBindingsSchema.optional(), revision: z.number().int() }),
        [id],
      ),
      put: write(
        'replaceWorkflowDraft',
        'Replace a draft under its ETag',
        req.draftUpdate,
        saved,
        [id, match],
        200,
        example,
      ),
    },
    '/{id}/validations': {
      post: write(
        'validateWorkflow',
        'Validate a candidate without applying effects',
        req.validation,
        z.object({ valid: z.boolean(), diagnostics: z.array(model.diagnostic) }),
        [id],
        200,
        { draft: example },
      ),
    },
    '/{id}/versions': {
      get: read(
        'listWorkflowVersions',
        'List immutable published versions',
        z.object({ versions: z.array(model.version) }),
        [id],
      ),
      post: write('publishWorkflow', 'Publish a draft revision', req.publish, published, [id, key], 201, {
        revision: 1,
      }),
    },
    '/{id}/versions/{version}': {
      get: read('getWorkflowVersion', 'Read an immutable version', published, [
        id,
        pathParameter('version', z.coerce.number().int().positive()),
      ]),
    },
    '/{id}/bindings': {
      get: read(
        'listWorkflowBindings',
        'List workflow trigger bindings',
        z.object({ bindings: z.array(model.binding) }),
        [id],
      ),
      post: write('createWorkflowBinding', 'Bind a source to an immutable version', req.bindingInput, bound, [id], 201),
    },
    '/{id}/bindings/{bindingId}': {
      get: read('getWorkflowBinding', 'Read a trigger binding', bound, [id, bind]),
      patch: write('setWorkflowBindingState', 'Pause or reactivate a trigger binding', req.bindingChange, bound, [
        id,
        bind,
      ]),
      delete: {
        operationId: 'retireWorkflowBinding',
        summary: 'Retire a trigger binding',
        tags,
        parameters: [id, bind],
        security: writeSecurity,
        responses: { 204: { description: 'Binding retired' }, ...errors },
      },
    },
    '/{id}/bindings/{bindingId}/deliveries': {
      post: write(
        'deliverWorkflowWebhook',
        'Deliver authenticated JSON to an owned webhook binding',
        req.openObject,
        started,
        [id, bind, key],
        202,
      ),
    },
    '/{id}/executions': {
      get: read(
        'listExecutionsForWorkflow',
        'List executions for a workflow',
        z.object({ executions: z.array(model.execution), nextCursor }),
        [id, ...executionPaging],
      ),
      post: write(
        'startWorkflowExecution',
        'Admit or recover a published workflow execution',
        req.start,
        started,
        [id, key],
        202,
        { version: 1, input: {}, runtimeProfile: 'native' },
      ),
    },
  },
};
const history = z.object({ events: z.array(model.event), nextCursor: z.number().int(), highWater: z.number().int() });
export const workflowExecutionsHttpContract: HttpApiContract = {
  router: 'WorkflowExecutionsRouter',
  paths: {
    '/': {
      get: read(
        'listWorkflowExecutions',
        'List owned workflow executions',
        z.object({ executions: z.array(model.execution), nextCursor }),
        executionPaging,
      ),
    },
    '/{id}': { get: read('getWorkflowExecution', 'Read an owned execution', started, [id]) },
    '/{id}/steps': {
      get: read(
        'listWorkflowSteps',
        'List execution steps and effect references',
        z.object({ steps: z.array(model.step) }),
        [id],
      ),
    },
    '/{id}/events': {
      get: {
        ...read('listWorkflowEvents', 'Read ordered events or stream via SSE', history, [
          id,
          queryParameter('after', z.string()),
          queryParameter('limit', z.string()),
          z
            .string()
            .optional()
            .meta({ param: { name: 'Last-Event-ID', in: 'header' } }),
        ]),
        responses: {
          200: {
            description: 'JSON page or SSE workflow events with numeric sequence IDs',
            content: {
              'application/json': { schema: history, example: samples.history },
              'text/event-stream': {
                schema: z.string(),
                example: 'id: 3\nevent: workflow\ndata: ' + JSON.stringify(samples.event) + '\n\n',
              },
            },
          },
          ...errors,
          410: {
            ...errors[410],
            description: 'History was compacted. Read the execution snapshot at details.snapshotUrl and resume from firstAvailableSequence.',
            headers: { Link: { schema: { type: 'string' }, description: 'Related execution snapshot' } },
          },
        },
      },
    },
    '/{id}/reruns': {
      post: write(
        'rerunWorkflowExecution',
        'Start a linked execution of the same version and input',
        undefined,
        started,
        [id, key],
        201,
      ),
    },
    '/{id}/cancellations': {
      post: write('cancelWorkflowExecution', 'Request cancellation', undefined, commandResult, [id, key], 202),
    },
    '/{id}/signals': {
      post: write(
        'signalWorkflowExecution',
        'Record a decision for the active wait',
        req.decision,
        commandResult,
        [id, key],
        202,
      ),
    },
    '/{id}/resolutions': {
      post: write(
        'resolveWorkflowStep',
        'Record evidence for an uncertain outcome',
        req.resolution,
        commandResult,
        [id, key],
        202,
      ),
    },
  },
};
export const workflowCapabilitiesHttpContract: HttpApiContract = {
  router: 'WorkflowCapabilitiesRouter',
  paths: {
    '/': {
      get: read('getWorkflowCapabilities', 'List runtime profiles and available functions', model.capabilities, [
        queryParameter('conversationId', req.catalogQuery.shape.conversationId.unwrap()),
        queryParameter('projectId', req.catalogQuery.shape.projectId.unwrap()),
        queryParameter('search', req.catalogQuery.shape.search.unwrap()),
        queryParameter('cursor', req.catalogQuery.shape.cursor.unwrap()),
        queryParameter('limit', req.catalogQuery.shape.limit.unwrap()),
      ]),
    },
  },
};
export const toolOperationsHttpContract: HttpApiContract = {
  router: 'ToolOperationsRouter',
  paths: {
    '/{id}/approval': {
      get: read('getToolOperationApproval', 'Inspect an exact workflow tool operation', approved, [id]),
    },
    '/{id}/approval/decisions': {
      post: write(
        'decideToolOperationApproval',
        'Approve or reject the prepared arguments',
        req.approvalDecision,
        approved,
        [id],
      ),
    },
  },
};
