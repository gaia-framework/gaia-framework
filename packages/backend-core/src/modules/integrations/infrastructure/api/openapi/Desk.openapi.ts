import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { jsonBody, jsonResponse, pathParameter, readSecurity, writeSecurity } from '../../../../../shared/http/openapi/contractHelpers.js';
import { deskId, deskInput, deskDecision, deskPrepare, deskSearch } from '../requests/DeskSchemas.js';

const entry = z.object({
  id: z.string(), title: z.string(), detail: z.string(), followUpEmail: z.email().optional(),
  email: z.string().optional(), alias: z.string().optional(), phone: z.string().optional(), version: z.string().optional(), kind: z.string().optional(),
});
const item = z.object({
  id: deskId,
  revision: z.number().int().positive(),
  status: z.enum(['pending', 'completed', 'cancelled', 'unknown', 'failed', 'dispatching']),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  input: deskInput,
  details: z.array(z.string()),
  result: z.string().optional(),
  digest: z.string(),
}).meta({ id: 'DeskItem' });
const errors = Object.fromEntries([400, 401, 403, 404, 409, 422, 429, 500, 502, 503].map(code => [
  String(code), jsonResponse(z.object({ error: z.string(), code: z.string().optional() }), 'Request refused or unavailable'),
]));
const tags = ['Integrations'];
const security = readSecurity.filter(scheme => !('apiKeyAuth' in scheme));
const write = writeSecurity.filter(scheme => !('apiKeyAuth' in scheme));
const parameters = [pathParameter('id', deskId)];
const sample = {
  id: '064dc624-f445-405e-b7f8-994646fe9982', revision: 1, status: 'pending',
  createdAt: '2026-12-19T12:00:00.000Z', expiresAt: '2026-12-20T12:00:00.000Z',
  input: { kind: 'contact', provider: 'local', title: 'Alex', email: 'alex@example.com' },
  digest: 'a'.repeat(64), details: ['Private to your GAIA account'],
};

export const deskPaths: ZodOpenApiPathsObject = {
  '/desk': {
    get: {
      operationId: 'listDesk', summary: 'List private reviews, recent outcomes and contacts', tags, security,
      responses: { 200: jsonResponse(z.object({ items: z.array(item), contacts: z.array(entry) }), 'Private items', { items: [sample], contacts: [] }), ...errors },
    },
  },
  '/desk/search': {
    post: {
      operationId: 'searchDesk', summary: 'Search a selected connected account', tags, security: write,
      requestBody: jsonBody(deskSearch, { provider: 'google', providerAccountId: 'account', source: 'mail', query: 'is:unread' }),
      responses: { 200: jsonResponse(z.object({ entries: z.array(entry), partial: z.boolean() }), 'Bounded matches', { entries: [], partial: false }), ...errors },
    },
  },
  '/desk/prepare': {
    post: {
      operationId: 'prepareDesk', summary: 'Prepare an exact screen review or compare selected sources', tags, security: write,
      description: 'Supply both id and revision to replace a pending review. Connected actions need a providerAccountId. Existing resources need resourceId and version. Reads return completed items. Mutations require a separate decision.',
      requestBody: jsonBody(deskPrepare, sample.input),
      responses: { 200: jsonResponse(item, 'Review or read result', sample), ...errors },
    },
  },
  '/desk/items/{id}': {
    get: {
      operationId: 'getDeskItem', summary: 'Refresh an owned desk item', tags, security, parameters,
      responses: { 200: jsonResponse(item, 'Current review or outcome', sample), ...errors },
    },
  },
  '/desk/items/{id}/decision': {
    post: {
      operationId: 'decideDesk', summary: 'Approve or cancel one exact reviewed revision', tags, security: write, parameters,
      description: 'The decision must match the active review. A successful HTTP response can report an unknown or failed provider outcome. Never resubmit an uncertain operation.',
      requestBody: jsonBody(deskDecision, { decision: 'cancel', revision: 1, digest: sample.digest, reviewVersion: 1 }),
      responses: { 200: jsonResponse(item, 'Receipt', { ...sample, status: 'cancelled', result: 'Canceled' }), ...errors },
    },
  },
  '/desk/items/{id}/download': {
    get: {
      operationId: 'downloadDeskDocument', summary: 'Download a completed private document', tags, security, parameters,
      responses: {
        200: {
          description: 'Private attachment',
          headers: { 'Content-Disposition': { schema: { type: 'string' } } },
          content: {
            'text/plain': { example: 'Testing results', schema: { type: 'string' } },
            'text/markdown': { example: '# Testing results', schema: { type: 'string' } },
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { example: 'PK…', schema: { type: 'string', format: 'binary' } },
          },
        },
        ...errors,
      },
    },
  },
};
