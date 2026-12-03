import { withOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { codeReviewWebhookExamples } from './CodeReviewExamples.openapi.js';
import { z } from 'zod';
import { jsonResponse } from '../../../../../shared/http/openapi/contractHelpers.js';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';

const providerId = z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]);
const installation = z
  .object({
    id: providerId,
    account: z.object({ id: providerId, login: z.string().min(1), type: z.string().optional() }).loose(),
    repository_selection: z.enum(['all', 'selected']),
    permissions: z.record(z.string(), z.string()).optional(),
    created_at: z.iso.datetime({ offset: true }).optional(),
    updated_at: z.iso.datetime({ offset: true }).optional(),
    suspended_at: z.iso.datetime({ offset: true }).nullish(),
  })
  .loose();
const signedEvent = z.union([
  z.object({ action: z.string().min(1), installation }).loose(),
  z.object({ installation }).loose(),
  z
    .object({
      action: z.enum(['rerequested', 'requested_action']),
      check_run: z
        .object({
          id: providerId,
          name: z.literal('GAIA Code Review'),
          external_id: z.string().min(1).max(128),
          head_sha: z.string().regex(/^[a-f0-9]{40}$/i),
          app: z.object({ id: providerId }).loose(),
        })
        .loose(),
      repository: z.object({ id: providerId, full_name: z.string() }).loose(),
      installation: z.object({ id: providerId }).loose(),
      requested_action: z.object({ identifier: z.string() }).optional(),
    })
    .loose(),
  z
    .object({ action: z.string().optional() })
    .loose()
    .describe('Other signed GitHub events are acknowledged without processing.'),
]);
const text = (description: string, contentType: 'text/plain' | 'text/html' = 'text/plain') => ({
  description,
  content: { [contentType]: { schema: z.string() } },
});

export const codeReviewWebhookHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'CodeReviewWebhookRouter',
    tags: [
      {
        name: 'Code review',
        description:
          'Repository review administration, GitHub Actions triggers and signed GitHub App lifecycle or check rerun events.',
      },
    ],
    paths: {
      '/github': {
        post: {
          operationId: 'codeReviewReceiveGithubWebhook',
          summary: 'Receive code-review GitHub App events',
          tags: ['Code review'],
          security: [{ githubSignature: [] }],
          description:
            'Requires code review to be enabled. Verifies HMAC-SHA256 over the exact raw JSON bytes before parsing. Accepts installation, installation_repositories and check_run events. Re-requested checks require delivery ID; unsupported signed events are acknowledged. Maximum raw body is 2 MiB.',
          parameters: [
            { name: 'x-github-event', in: 'header', required: true, schema: { type: 'string' } },
            {
              name: 'x-github-delivery',
              in: 'header',
              schema: { type: 'string', maxLength: 128 },
              description: 'Required for check_run rerun actions; used for replay protection.',
            },
          ],
          requestBody: { required: true, content: { 'application/json': { schema: signedEvent } } },
          responses: {
            202: text('Accepted'),
            400: text('Invalid webhook request', 'text/html'),
            401: text('Signature verification failed', 'text/html'),
            404: { description: 'Code review disabled; empty body' },
            415: jsonResponse(
              z.object({ error: z.literal('Unsupported request encoding') }),
              'Unsupported Content-Encoding; rejected before webhook verification',
              { error: 'Unsupported request encoding' },
            ),
            413: jsonResponse(
              z.object({ error: z.literal('Request body is too large') }),
              'Raw body exceeds 2 MiB; rejected by the parser before webhook verification',
              { error: 'Request body is too large' },
            ),
            503: text('Code review temporarily unavailable', 'text/html'),
          },
        },
      },
    },
  },
  codeReviewWebhookExamples,
);
