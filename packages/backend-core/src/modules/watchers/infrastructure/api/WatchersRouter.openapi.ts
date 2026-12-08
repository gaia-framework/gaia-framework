import { z } from 'zod';
import type { HttpApiContract } from '../../../../shared/http/openapi/HttpApiContract.js';
import { errorResponses, jsonBody, jsonResponse, pathParameter, readSecurity, writeSecurity } from '../../../../shared/http/openapi/contractHelpers.js';
import { CreateWatcherHttpSchema, ManagedSourceSchema, WatcherInputSchema, WatcherUpdateSchema } from '../../application/WatcherRequest.js';

const timestamp = z.iso.datetime();
const watcher = WatcherInputSchema.extend({
  observe: ManagedSourceSchema,
  contextScope: z.object({
    version: z.literal(1), projectId: z.string().nullable(), mode: z.enum(['default', 'project-only']),
  }).optional(),
  engine: z.enum(['watcher', 'device_rule']).optional(),
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  status: z.enum(['active', 'paused', 'completed', 'needs_attention']),
  revision: z.number().int(),
  conversationId: z.string().nullable(),
  lastGoodCheckId: z.string().nullable(),
  nextCheckAt: timestamp.nullable(),
  lastError: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).passthrough().meta({ id: 'WatcherDefinition' });

const check = z.object({
  id: z.string(),
  watcherId: z.string(),
  revision: z.number(),
  scheduledAt: timestamp,
  observedAt: timestamp.nullable(),
  gapStartedAt: timestamp.nullable(),
  gapEndedAt: timestamp.nullable(),
  priorCheckId: z.string().nullable(),
  status: z.enum(['processing', 'completed', 'failed', 'cancelled']),
  decision: z.enum(['notify', 'quiet', 'insufficient_evidence']).nullable(),
  summary: z.string().nullable(),
  deliveryStatus: z.enum(['pending', 'dispatching', 'delivered', 'cancelled', 'failed']).nullable(),
  deliveryId: z.string().nullable(),
  completedAt: timestamp.nullable(),
}).meta({ id: 'WatcherCheck' });

const input = {
  name: 'Buffalo temperature',
  observe: { kind: 'tool', function: 'get_current_weather', arguments: { location: 'Buffalo, NY', unit: 'fahrenheit' } },
  schedule: { intervalSeconds: 300 },
  instruction: 'Notify me once when Buffalo is below 50 degrees Fahrenheit.',
  comparison: { field: 'temperature', operator: 'below', value: 50, unit: 'fahrenheit' },
  repeat: 'once',
};

const example = {
  ...input, id: 'watcher-1', userId: 'owner-1', status: 'active', revision: 1,
  conversationId: null, lastGoodCheckId: null, lastError: null,
  nextCheckAt: '2026-12-06T18:05:00Z', createdAt: '2026-12-06T18:00:00Z', updatedAt: '2026-12-06T18:00:00Z',
};

const tags = ['Watchers'];
const errors = errorResponses(400, 401, 403, 404, 409, 422, 429, 500, 503);
const parameters = [pathParameter('id')];
const item = jsonResponse(z.object({ watcher }), 'Owned watcher or device rule', { watcher: example });

export const watchersHttpContract = {
  router: 'WatchersRouter',
  tags: [{ name: 'Watchers', description: 'Owner-scoped standing observations. Available when watchers.enabled is enabled.' }],
  paths: {
    '/': {
      post: {
        operationId: 'createWatcher', summary: 'Create a standing observation', tags, security: writeSecurity,
        requestBody: jsonBody(CreateWatcherHttpSchema, input),
        responses: { 201: item, ...errors },
      },
      get: {
        operationId: 'listWatchers', summary: 'List owned watchers and device rules', tags, security: readSecurity,
        responses: { 200: jsonResponse(z.object({ watchers: z.array(watcher) }), 'Owned definitions', { watchers: [example] }), ...errors },
      },
    },
    '/{id}': {
      get: { operationId: 'getWatcher', summary: 'Get a watcher', tags, parameters, security: readSecurity, responses: { 200: item, ...errors } },
      patch: {
        operationId: 'updateWatcher', summary: 'Edit an owned watcher', tags, parameters, security: writeSecurity,
        requestBody: jsonBody(WatcherUpdateSchema, { schedule: { intervalSeconds: 7200 } }), responses: { 200: item, ...errors },
      },
      delete: { operationId: 'deleteWatcher', summary: 'Delete an owned watcher', tags, parameters, security: writeSecurity, responses: { 204: { description: 'Deleted' }, ...errors } },
    },
    '/{id}/pause': { post: { operationId: 'pauseWatcher', summary: 'Pause future checks', tags, parameters, security: writeSecurity, responses: { 200: item, ...errors } } },
    '/{id}/resume': { post: { operationId: 'resumeWatcher', summary: 'Resume future checks', tags, parameters, security: writeSecurity, responses: { 200: item, ...errors } } },
    '/{id}/checks/{checkId}': {
      get: {
        operationId: 'getWatcherCheck',
        summary: 'Get one retained check from an owned Watcher',
        tags,
        parameters: [pathParameter('id', z.uuid()), pathParameter('checkId', z.uuid())],
        security: readSecurity,
        responses: {
          200: jsonResponse(z.object({ check }), 'Check outcome and delivery status', {
            check: {
              id: '7db20130-5eef-4b7d-9fba-1fa031f77db1', watcherId: '98cfec9c-d81e-48c6-b6a4-d1344fffd204', revision: 1, scheduledAt: example.createdAt,
              observedAt: example.createdAt, gapStartedAt: null, gapEndedAt: null, priorCheckId: null,
              status: 'completed', decision: 'quiet', summary: null, deliveryStatus: null, deliveryId: null,
              completedAt: example.createdAt,
            },
          }),
          ...errors,
        },
      },
    },
    '/{id}/checks': {
      get: {
        operationId: 'listWatcherChecks', summary: 'List recent check outcomes and delivery status', tags, parameters, security: readSecurity,
        responses: { 200: jsonResponse(z.object({ checks: z.array(check) }), 'Check history without private evidence', { checks: [] }), ...errors },
      },
    },
  },
} satisfies HttpApiContract;
