import { withOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { executionRunExamples } from './ExecutionRunExamples.openapi.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
} from '../../../../../shared/http/openapi/contractHelpers.js';

const executionRun = z
  .object({
    id: z.string(),
    type: z.string(),
    status: z.string(),
    attempts: z.number(),
    triggerKind: z.string().nullish(),
    triggerId: z.string().nullish(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    startedAt: z.iso.datetime().optional(),
    finishedAt: z.iso.datetime().optional(),
  })
  .meta({ id: 'ExecutionsExecutionRun' });

const statusHeaders = {
  'Cache-Control': {
    schema: { type: 'string' as const, const: 'no-store' },
    description: 'Execution status must not be cached.',
  },
};

export const executionRunHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'ExecutionRunRouter',
    tags: [
      {
        name: 'Executions',
        description: 'Deployment-wide execution status and trigger history for administrators and owners.',
      },
    ],
    paths: {
      '/{runId}': {
        get: {
          operationId: 'executionsGetRun',
          summary: 'Get an execution run',
          description: 'Requires the admin or owner role. Returns status, attempts, trigger and timing information.',
          tags: ['Executions'],
          security: readSecurity,
          parameters: [pathParameter('runId')],
          responses: {
            200: { ...jsonResponse(z.object({ run: executionRun }), 'Execution run'), headers: statusHeaders },
            ...errorResponses(400, 401, 403, 404),
          },
        },
      },
      '/': {
        get: {
          operationId: 'executionsListRunsByTrigger',
          summary: 'List execution runs for a trigger',
          description: 'Requires the admin or owner role. Returns status, attempts, trigger and timing information.',
          tags: ['Executions'],
          security: readSecurity,
          parameters: [
            queryParameter('triggerKind', z.string(), undefined, true),
            queryParameter('triggerId', z.string(), undefined, true),
          ],
          responses: {
            200: { ...jsonResponse(z.object({ runs: z.array(executionRun) }), 'Matching execution runs'), headers: statusHeaders },
            ...errorResponses(400, 401, 403),
          },
        },
      },
    },
  },
  executionRunExamples,
);
