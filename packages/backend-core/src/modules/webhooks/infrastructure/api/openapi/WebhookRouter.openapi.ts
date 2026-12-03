import { withOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { webhookExamples } from './WebhookExamples.openapi.js';
import { z } from 'zod';
import { jsonResponse } from '../../../../../shared/http/openapi/contractHelpers.js';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';

export const webhookHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'WebhookRouter',
    tags: [
      {
        name: 'Webhooks',
        description:
          'Signed provider event callbacks for enabled integrations; signatures cover the exact raw request bytes.',
      },
    ],
    paths: {
      '/github': {
        post: {
          operationId: 'webhooksReceiveGithub',
          summary: 'Receive GitHub integration webhooks',
          tags: ['Webhooks'],
          security: [{ githubSignature: [] }],
          description:
            'Mounted only when the GitHub integration is enabled. Verifies x-hub-signature-256 over exact raw JSON bytes before parsing and records the delivery ID for processing. The JSON envelope is provider/event-specific and retains additional GitHub fields.',
          parameters: [
            { name: 'x-github-event', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'x-github-delivery', in: 'header', required: true, schema: { type: 'string', minLength: 1 } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: z
                  .object({
                    action: z.string().optional(),
                    installation: z.object({ id: z.number() }).loose().optional(),
                    repository: z
                      .object({ id: z.number(), name: z.string(), full_name: z.string() })
                      .loose()
                      .optional(),
                    sender: z.object({ id: z.number(), login: z.string() }).loose().optional(),
                  })
                  .loose(),
              },
            },
          },
          responses: {
            202: { description: 'Accepted', content: { 'text/plain': { schema: z.literal('Accepted') } } },
            400: {
              description: 'Integration unavailable, missing headers, invalid JSON or webhook processing failure',
              content: { 'text/html': { schema: z.string() } },
            },
            401: { description: 'Invalid signature', content: { 'text/html': { schema: z.literal('Unauthorized') } } },
            415: jsonResponse(
              z.object({ error: z.literal('Unsupported request encoding') }),
              'Unsupported Content-Encoding; rejected before webhook verification',
              { error: 'Unsupported request encoding' },
            ),
            413: jsonResponse(
              z.object({ error: z.literal('Request body is too large') }),
              'Raw body exceeds the parser limit (100 KiB)',
              { error: 'Request body is too large' },
            ),
          },
        },
      },
    },
  },
  webhookExamples,
);
