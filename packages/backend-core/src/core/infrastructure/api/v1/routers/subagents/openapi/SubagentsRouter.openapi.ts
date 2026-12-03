import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { jsonBody, jsonResponse, pathParameter, readSecurity, writeSecurity } from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { RunSchema } from '../../runs/openapi/RunsRouter.openapi.js';
import { SubagentIdempotencyKeyHttpSchema, SubagentReportSchema, SubagentRunHttpRequestSchema, SubagentSchema, subagentExample, subagentIds, subagentRunExample } from './SubagentSchemas.openapi.js';
import { subagentAdmissionConflict, subagentErrors, subagentPageParameters } from './SubagentRunAliases.openapi.js';

const workerParameter = pathParameter('subagentId', z.uuid());
export const subagentsContract: HttpApiContract = {
  router: 'SubagentsRouter',
  tags: [{ name: 'Subagents', description: 'Owner-scoped persistent workers; child work uses the existing Conversation, Run and approval contracts.' }],
  components: { schemas: { CoreSubagent: SubagentSchema, CoreSubagentReport: SubagentReportSchema } },
  paths: {
    '/{subagentId}': {
      parameters: [workerParameter],
      get: {
        operationId: 'getSubagent', summary: 'Inspect an owned worker, original assignment and durable reports', tags: ['Subagents'],
        security: readSecurity,
        responses: { 200: jsonResponse(SubagentSchema, 'Worker detail including reports and assignment when present', {
          ...subagentExample, assignment: 'Review the supplied specification.', reports: [{ id: 'report-example', subagentId: subagentIds.worker,
            childRunId: subagentIds.child, parentRunId: subagentIds.parent, sequence: 1,
            message: 'The specification review is complete.', createdAt: '2026-10-26T00:00:00.000Z' }],
        }), ...subagentErrors },
      },
    },
    '/{subagentId}/runs': {
      parameters: [workerParameter],
      get: {
        operationId: 'listSubagentRuns', summary: 'List admitted child Runs in worker admission order', tags: ['Subagents'],
        description: 'Cursor is the preceding admission Run ID. An unknown cursor returns 400 invalid_cursor. The continuation is omitted after the final page.',
        security: readSecurity, parameters: subagentPageParameters,
        responses: { 200: jsonResponse(z.object({ runs: z.array(RunSchema), nextCursor: z.string().optional() }), 'Owned admitted Runs', { runs: [subagentRunExample] }), ...subagentErrors },
      },
      post: {
        operationId: 'createSubagentRun', summary: 'Admit another assignment to an existing worker', tags: ['Subagents'],
        description: 'Requires enabled delegation and an active coordination-enabled parent. Optional parentRunId must belong to the worker’s owning conversation; omission uses its originating parent. Identity and child conversation persist; authorization/configuration are refreshed. Replays preserve the admission and return 201.',
        security: writeSecurity, parameters: [SubagentIdempotencyKeyHttpSchema],
        requestBody: jsonBody(SubagentRunHttpRequestSchema, { parentRunId: subagentIds.parent, content: [{ type: 'text', text: 'Review the next specification.' }] }),
        responses: { 201: { ...jsonResponse(RunSchema, 'Created or replayed canonical child Run', subagentRunExample), headers: {
          Location: { schema: { type: 'string' }, description: 'Canonical Run resource', example: `/api/v1/runs/${subagentIds.child}` },
        } }, ...subagentErrors, 409: subagentAdmissionConflict },
      },
    },
    '/{subagentId}/close': {
      parameters: [workerParameter],
      post: {
        operationId: 'closeSubagent', summary: 'Close a worker and request cancellation of its active assignment', tags: ['Subagents'],
        description: 'No request body or idempotency key is required. Closure prevents future admissions. An active child may still be settling; 202 reports closing, and 200 reports closed.',
        security: writeSecurity,
        responses: {
          200: jsonResponse(SubagentSchema, 'Closed worker', { ...subagentExample, state: 'closed', closedAt: '2026-10-26T00:00:00.000Z' }),
          202: jsonResponse(SubagentSchema, 'Closure accepted; child cancellation is settling', { ...subagentExample, state: 'closing', currentRunId: subagentIds.child }),
          ...subagentErrors,
        },
      },
    },
  },
};
