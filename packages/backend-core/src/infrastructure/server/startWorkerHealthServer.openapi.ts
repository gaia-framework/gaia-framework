import { z } from 'zod';
import type { HttpApiContract } from '../../shared/http/openapi/HttpApiContract.js';

const readiness = z.object({
  ready: z.boolean(),
  initialized: z.boolean(),
  workerRoles: z.record(z.string(), z.enum(["started", "disabled"])).optional(),
  draining: z.boolean(),
  instanceId: z.string().optional(),
  processRole: z.string().optional(),
  dependencies: z.record(z.string(), z.enum(['ready', 'unavailable'])),
});
const snapshot = {
  ready: true,
  initialized: true,
  draining: false,
  instanceId: 'worker-example',
  processRole: 'runs',
  dependencies: { database: 'ready' },
};
const description =
  'The raw listener matches the exact request URL and does not check HTTP method. GET is the normal probe; the same status/headers apply to other methods, with Node suppressing HEAD response bytes.';
export const workerHealthHttpContract: HttpApiContract = {
  router: 'WorkerHealthServer',
  tags: [{ name: 'Worker health', description: 'Operational worker process probes.' }],
  paths: {
    '/health': {
      get: {
        operationId: 'getWorkerHealth',
        summary: 'Probe worker listener',
        tags: ['Worker health'],
        security: [],
        description,
        'x-gaia-accepted-methods': '*',
        responses: {
          200: {
            description: 'Listener responds.',
            content: { 'text/plain': { schema: z.literal('OK'), example: 'OK' } },
          },
        },
      },
    },
    '/health/live': {
      get: {
        operationId: 'getWorkerLiveness',
        summary: 'Probe worker liveness',
        tags: ['Worker health'],
        security: [],
        description,
        'x-gaia-accepted-methods': '*',
        responses: {
          200: {
            description: 'Process live.',
            content: {
              'application/json': { schema: z.object({ status: z.literal('live') }), example: { status: 'live' } },
            },
          },
          500: {
            description: 'Process liveness failed.',
            content: {
              'application/json': { schema: z.object({ status: z.literal('live') }), example: { status: 'live' } },
            },
          },
        },
      },
    },
    '/health/ready': {
      get: {
        operationId: 'getWorkerReadiness',
        summary: 'Probe initialization, assigned worker roles and dependencies',
        tags: ['Worker health'],
        security: [],
        description,
        'x-gaia-accepted-methods': '*',
        responses: {
          200: {
            description: 'Enabled assigned hosts have completed startup and dependencies are ready. Grouped workers include the startup state of each assigned role.',
            content: { 'application/json': { schema: readiness, example: snapshot } },
          },
          503: {
            description: 'Initializing, draining, dependency unavailable, or no assigned role started.',
            content: {
              'application/json': { schema: readiness, example: { ...snapshot, ready: false, draining: true } },
            },
          },
        },
      },
    },
  },
};
