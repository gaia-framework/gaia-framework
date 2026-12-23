import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { HttpErrorSchema, errorResponses, jsonBody, jsonResponse, pathParameter, queryParameter, readSecurity, writeSecurity } from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { SubagentListRequestSchema } from '../../../requests/subagents/SubagentRequestSchemas.js';
import { SpawnSubagentHttpRequestSchema, SubagentIdempotencyKeyHttpSchema, SubagentSchema, subagentExample } from './SubagentSchemas.openapi.js';

export const subagentErrors = {
  ...errorResponses(401, 403, 429, 500),
  400: jsonResponse(HttpErrorSchema, 'Invalid UUID, pagination, JSON body or idempotency key', { error: 'Invalid subagent request.', code: 'invalid_subagent_request' }),
  404: jsonResponse(HttpErrorSchema, 'Resource absent or inaccessible to this owner', { error: 'Subagent not found.', code: 'subagent_not_found' }),
};
export const subagentAdmissionConflict = jsonResponse(HttpErrorSchema,
  'Delegation disabled; parent/worker closed; mismatched idempotency replay; depth, total or shared-budget admission limit',
  { error: 'New delegation is disabled by server policy.', code: 'delegation_disabled' });
export const subagentPageParameters = [
  queryParameter('cursor', SubagentListRequestSchema.shape.cursor, 'Opaque continuation cursor from the preceding page'),
  queryParameter('limit', z.number().int().min(1).max(100).default(50)),
];

/** These operations belong to the existing RunsRouter rather than a synthetic router mount. */
export const subagentRunPaths: ZodOpenApiPathsObject = {
  '/{runId}/subagents': {
    parameters: [pathParameter('runId', z.uuid())],
    get: {
      operationId: 'listRunSubagents', summary: 'List workers associated with an owned parent Run', tags: ['Subagents'],
      description: 'Owner-scoped, cursor-paged worker projections. Does not require new delegation to be enabled and does not return full assignments or report collections.',
      security: readSecurity, parameters: subagentPageParameters,
      responses: { 200: jsonResponse(z.object({
        subagents: z.array(SubagentSchema), nextCursor: z.string().optional(), teamMode: z.boolean().optional(),
        team: z.object({ status: z.string(), objective: z.string(), revision: z.number().int() }).optional(),
      }),
        'Workers and an omitted continuation when exhausted', { subagents: [subagentExample] }), ...subagentErrors },
    },
    post: {
      operationId: 'spawnSubagent', summary: 'Create a named worker and admit its first assignment', tags: ['Subagents'],
      description: 'Requires server delegation policy and a coordination-enabled active parent Run. Configuration and tools are reauthorized for the owner. Reuse the same Idempotency-Key and normalized body when retrying; a successful replay still returns 201. New workers and admissions share the parent task budget.',
      security: writeSecurity, parameters: [SubagentIdempotencyKeyHttpSchema],
      requestBody: jsonBody(SpawnSubagentHttpRequestSchema, { name: 'Specification reviewer', task: 'Review the supplied specification.' }),
      responses: {
        201: { ...jsonResponse(SubagentSchema, 'Created or replayed worker', subagentExample), headers: {
          Location: { schema: { type: 'string' }, description: 'Owner-scoped worker resource', example: '/api/v1/subagents/11111111-1111-4111-8111-111111111111' },
        } }, ...subagentErrors, 409: subagentAdmissionConflict,
      },
    },
  },
};
