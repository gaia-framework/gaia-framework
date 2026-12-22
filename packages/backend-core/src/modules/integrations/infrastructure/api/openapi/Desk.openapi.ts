import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { jsonBody, jsonResponse, pathParameter, readSecurity, writeSecurity } from '../../../../../shared/http/openapi/contractHelpers.js';
import { deskDraftCheck, deskId, deskInput, deskDecision, deskPrepare, deskSearch, deskMessageLink } from '../requests/DeskSchemas.js';

const entry = z.object({
  id: z.string(), title: z.string(), detail: z.string(), followUpEmail: z.email().optional(),
  otherEmails: z.array(z.email()).optional(), importantDate: z.iso.date().optional(), relationship: z.string().optional(),
  email: z.string().optional(), alias: z.string().optional(), phone: z.string().optional(), version: z.string().optional(), kind: z.string().optional(),
});
const searchEntry = entry.extend({
  otherEmails: z.array(z.string()).optional().describe('Additional directory values. Verify each address before use.'),
  mailState: z.enum(['draft', 'read', 'unread']).optional().describe('Mail state at search time. Drafts cannot be organized.'),
  canReply: z.boolean().optional().describe('Whether this mail result supports a threaded reply. The server checks again at review and approval.'),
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
const errors = Object.fromEntries([400, 401, 403, 404, 405, 409, 413, 422, 429, 500, 502, 503].map(code => [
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
      description: 'Mail search requires gmail.read or outlook.read on the selected account. Mail results include mailState and canReply. Other sources omit them.',
      requestBody: jsonBody(deskSearch, { provider: 'google', providerAccountId: 'account', source: 'mail', query: 'is:unread' }),
      responses: {
        ...errors,
        200: jsonResponse(z.object({ entries: z.array(searchEntry), partial: z.boolean() }), 'Bounded matches', {
          entries: [{
            id: 'message-1', kind: 'mail', title: 'Project update', version: 'revision-1', email: 'alex@example.com',
            mailState: 'unread', canReply: true, detail: 'Unread · 2026-12-19T12:00:00.000Z · From: alex@example.com',
          }],
          partial: false,
        }),
        400: jsonResponse(z.object({ error: z.string(), code: z.string().optional() }), 'Invalid search', { error: 'Check the selected action and fields.' }),
      },
    },
  },
  '/desk/message-link': {
    post: {
      operationId: 'getDeskMessageLink', summary: 'Open the original message in the connected mailbox', tags, security: write,
      description: 'Requires gmail.read or outlook.read. Verifies the selected message on demand. Returns only a supported provider web URL. A missing or unsafe link is unavailable (422).',
      requestBody: jsonBody(deskMessageLink, { provider: 'google', providerAccountId: 'account', messageId: 'abcd1234' }),
      responses: {
        ...errors,
        200: jsonResponse(z.object({ url: z.url() }), 'Verified mailbox link', {
          url: 'https://mail.google.com/mail/u/?authuser=alex%40example.com#all/abcd1234',
        }),
      },
    },
  },
  '/desk/prepare': {
    post: {
      operationId: 'prepareDesk', summary: 'Prepare an exact screen review or compare selected sources', tags, security: write,
      description: 'Supply both id and revision to replace a pending review. In shared browser sessions, send expectedOwnerId from the editor to reject a changed account with HTTP 409. Connected actions need a providerAccountId. Existing resources need resourceId and version. Reads return completed items. Mutations require a separate decision.',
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
  '/desk/items/{id}/check-draft': {
    post: {
      operationId: 'checkDeskDraft', summary: 'Compare a saved mailbox draft revision without fetching its body',
      tags, security: write, parameters,
      description: 'Requires read and draft access to the original mailbox. Send an empty JSON object. Only the stored review selects a draft. The result describes the last check and cannot authorize sending or overwriting it.',
      requestBody: jsonBody(deskDraftCheck, {}),
      responses: {
        ...errors,
        200: jsonResponse(z.object({ status: z.enum(['unchanged', 'changed', 'unavailable']) }),
          'Revision at the time of the check', { status: 'unchanged' }),
      },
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
