import { z } from 'zod';
import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';

const readiness = z.object({
  ready: z.boolean(),
  draining: z.boolean(),
  status: z.enum(['draining', 'ready', 'capacity_exhausted']),
  active: z.number(),
  capacity: z.number(),
});
export const voiceMediaHostHttpContract: HttpApiContract = {
  router: 'VoiceMediaHost',
  tags: [
    {
      name: 'Voice media operations',
      description:
        'Internal voice-worker health, admission capacity, metrics and drain. Authenticated WebSocket control/audio lanes use a separate protocol.',
    },
  ],
  components: {
    securitySchemes: {
      voiceWorkerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'Internal worker shared secret; distinct from account and run tokens.',
      },
    },
  },
  paths: {
    '/control/drain': {
      post: {
        operationId: 'drainVoiceMediaWorker',
        summary: 'Stop admitting new voice channels',
        tags: ['Voice media operations'],
        security: [{ voiceWorkerAuth: [] }],
        description:
          'Matches the exact URL. POST requires the internal worker secret. Other non-GET methods return 405; GET on this path returns 404.',
        responses: {
          202: { description: 'Drain enabled; no response body.' },
          401: { description: 'Invalid worker shared secret; no response body.' },
        },
      },
    },
    '/health/live': {
      get: {
        operationId: 'getVoiceMediaLiveness',
        summary: 'Check voice-worker liveness',
        tags: ['Voice media operations'],
        security: [],
        description: 'Exact request URL; query strings return 404. Non-GET methods, including HEAD, return 405.',
        responses: { 200: { description: 'Listener is live; empty response body.' } },
      },
    },
    '/health/ready': {
      get: {
        operationId: 'getVoiceMediaReadiness',
        summary: 'Check voice-worker admission capacity',
        tags: ['Voice media operations'],
        security: [],
        description: 'Exact request URL; query strings return 404. Non-GET methods, including HEAD, return 405.',
        responses: {
          200: {
            description: 'Capacity available.',
            content: {
              'application/json': {
                schema: readiness,
                example: { ready: true, draining: false, status: 'ready', active: 2, capacity: 16 },
              },
            },
          },
          503: {
            description: 'Draining or at capacity.',
            content: {
              'application/json': {
                schema: readiness,
                example: { ready: false, draining: true, status: 'draining', active: 2, capacity: 16 },
              },
            },
          },
        },
      },
    },
    '/metrics': {
      get: {
        operationId: 'getVoiceMediaMetrics',
        summary: 'Read voice-worker Prometheus metrics',
        tags: ['Voice media operations'],
        security: [],
        responses: {
          200: {
            description: 'Prometheus text exposition.',
            content: {
              'text/plain; version=0.0.4': {
                schema: z.string(),
                example: 'gaia_voice_media_sessions 2\ngaia_voice_media_capacity 16\ngaia_voice_media_draining 0\n',
              },
            },
          },
        },
      },
    },
  },
};
