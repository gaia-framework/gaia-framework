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
    queueProvider: z.string().nullish(),
    queueName: z.string().nullish(),
    queueJobId: z.string().nullish(),
    idempotencyKey: z.string().nullish(),
    lastError: z.string().nullish(),
    metadata: z.unknown().optional().describe('Execution-provider-defined metadata.'),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    startedAt: z.iso.datetime().optional(),
    finishedAt: z.iso.datetime().optional(),
    processingToken: z.string().optional(),
    processingOwnerId: z.string().optional(),
    processingLeaseExpiresAt: z.iso.datetime().optional(),
  })
  .meta({ id: 'ExecutionsExecutionRun' });

export const executionRunHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'ExecutionRunRouter',
    tags: [
      {
        name: 'Executions',
        description:
          'Execution run status and trigger-based history, including attempts, queue metadata and processing timestamps.',
      },
    ],
    paths: {
      '/{runId}': {
        get: {
          operationId: 'executionsGetRun',
          summary: 'Get an execution run',
          tags: ['Executions'],
          security: readSecurity,
          parameters: [pathParameter('runId')],
          responses: {
            200: jsonResponse(z.object({ run: executionRun }), 'Execution run'),
            ...errorResponses(400, 401, 403, 404),
          },
        },
      },
      '/': {
        get: {
          operationId: 'executionsListRunsByTrigger',
          summary: 'List execution runs for a trigger',
          tags: ['Executions'],
          security: readSecurity,
          parameters: [
            queryParameter('triggerKind', z.string(), undefined, true),
            queryParameter('triggerId', z.string(), undefined, true),
          ],
          responses: {
            200: jsonResponse(z.object({ runs: z.array(executionRun) }), 'Matching execution runs'),
            ...errorResponses(400, 401, 403),
          },
        },
      },
    },
  },
  executionRunExamples,
);
