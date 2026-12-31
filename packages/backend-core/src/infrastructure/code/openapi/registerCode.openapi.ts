import { z } from 'zod';
import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';
import { jsonBody, jsonResponse } from '../../../shared/http/openapi/contractHelpers.js';
import { desktopBridgeRequest } from '../browser/desktop/DesktopBridgeRequest.js';

const signedResponse = z.object({
  body: z.string().describe(
    'JSON text echoing the ID and sequence. It carries task discovery results or an optional command, ' +
      'a stop flag and the current controller for a shared tab.',
  ),
  signature: z.string()
    .regex(/^[0-9a-f]{64}$/)
    .describe('Hex HMAC-SHA256 of response/{host}/{body}. Verify before processing the body.'),
});

const headers = {
  'Cache-Control': {
    description: 'Bridge messages must not be cached.',
    schema: { type: 'string' as const, const: 'no-store' },
  },
};

function unavailable(description: string) {
  const error = 'Tab sharing unavailable.';
  return { ...jsonResponse(z.object({ error: z.literal(error) }), description, { error }), headers };
}

const share = { id: '47c25164-85e5-4a31-a1ab-c88501728a1e', sequence: 1 };

export const codeHttpContract: HttpApiContract = {
  router: 'registerCode',
  tags: [{ name: 'GAIA Code', description: 'Desktop integrations for installations with Code sessions enabled.' }],
  paths: {
    '/browser-bridge': {
      post: {
        operationId: 'pollCodeBrowserBridge',
        summary: 'Poll the GAIA Code desktop bridge',
        tags: ['GAIA Code'],
        description:
          'Available when Code sessions are enabled with an interactive Chrome grant for the desktop owner. ' +
          'This native host endpoint authenticates the signed JSON envelope instead of a GAIA user session. ' +
          'Use the exact body string and a clock within 30 seconds of the server. Task discovery requires ' +
          '`allowTaskRequests`. Tab sharing requires an approved origin and increasing sequence numbers. ' +
          'Signatures in the examples are placeholders.',
        // OpenAPI security schemes cannot express a MAC carried inside a JSON request body.
        security: [],
        requestBody: jsonBody(desktopBridgeRequest, {
          host: 'example-desktop',
          body: JSON.stringify({ ...share, at: 1772546400000, origin: 'https://example.com' }),
          signature: 'a3'.repeat(32),
        }),
        responses: {
          200: {
            ...jsonResponse(signedResponse, 'Signed desktop poll response', {
              body: JSON.stringify({ ...share, stop: false }),
              signature: 'b4'.repeat(32),
            }),
            headers,
          },
          403: unavailable('Invalid packet, signature, timestamp, host or permission.'),
          409: unavailable('The authenticated share is closed, conflicting or out of sequence.'),
        },
      },
    },
  },
};
