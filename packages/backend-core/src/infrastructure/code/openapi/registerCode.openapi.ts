import { z } from 'zod';
import type { ZodOpenApiParameterObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';
import { jsonBody, jsonResponse, pathParameter } from '../../../shared/http/openapi/contractHelpers.js';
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

const gitCache = {
  'Cache-Control': { schema: { type: 'string' as const, const: 'no-store, no-transform' } },
};
const gitBody = { 'application/octet-stream': { schema: z.string().meta({ format: 'binary' }), example: 'PACK' } };
const gitSecurity = [{ codeGitSignature: [] }];
const gitLength = { schema: { type: 'integer' as const, minimum: 1, maximum: 524288 }, example: 4 };
const gitContentRange = {
  schema: { type: 'string' as const, pattern: '^bytes (0|[1-9][0-9]*)-[0-9]+/[1-9][0-9]*$' },
  example: 'bytes 524288-524291/524292',
};
const gitDigest = { type: 'string' as const, pattern: '^[0-9a-f]{64}$' };
const positiveDecimal = { type: 'string' as const, pattern: '^[1-9][0-9]{0,15}$' };
const gitParameters: ZodOpenApiParameterObject[] = [
  pathParameter('id', z.uuidv4().meta({ examples: [share.id] })),
  {
    name: 'X-GAIA-Size', in: 'header', required: true, schema: positiveDecimal, example: '524292',
    description: 'Whole Git pack length in bytes as a positive safe integer, without leading zeros.',
  },
  {
    name: 'X-GAIA-SHA256', in: 'header', required: true, schema: gitDigest,
    description: 'SHA-256 of the entire pack, in lowercase hexadecimal.',
    example: '0d23041f4603850b601b87e2c166b5c2cfe8d385a307f4164737de1062e64b7f',
  },
  {
    name: 'X-GAIA-Sequence', in: 'header', required: true, schema: positiveDecimal, example: '2',
    description: 'Use a new positive safe integer for every attempt, including retries. ' +
      'Concurrent requests may arrive out of order within a 64-sequence replay window.',
  },
];
const gitDescription =
  'Requires an active transfer on the Code owner, initiated by a signed Local Agent command for the approved repository. ' +
  'Use HTTPS except on loopback. Request at most four ranges concurrently, aligned to 524288 bytes. ' +
  'Each range covers exactly 524288 bytes except for the final remainder. End offsets are inclusive. ';
const gitError = 'Git transfer unavailable.';
const gitErrors = {
  403: {
    ...jsonResponse(z.object({ error: z.literal(gitError) }),
      'Unknown, expired or revoked transfer, rejected signature, replay, invalid range or failed integrity check.',
      { error: gitError }),
    headers: gitCache,
  },
  503: { description: 'The range is in flight or the transfer is busy. Retry with a new sequence.', headers: gitCache },
};

export const codeHttpContract: HttpApiContract = {
  router: 'registerCode',
  tags: [{ name: 'GAIA Code', description: 'Desktop integrations for installations with Code sessions enabled.' }],
  components: {
    securitySchemes: {
      codeGitSignature: {
        type: 'apiKey', in: 'header', name: 'X-GAIA-Signature',
        description: 'Lowercase hexadecimal HMAC-SHA256 using the local grant key. Sign the UTF-8 bytes of ' +
          'JSON.stringify(["gaia-code-git-v1", id, method, start, size, digest, chunk, sequence]). ' +
          'The method is uppercase. Start and size are numbers. The sequence is a decimal string. ' +
          'The chunk is the range digest for PUT and an empty string for GET. Never send the grant key.',
      },
    },
  },
  paths: {
    '/git-transfer/{id}': {
      get: {
        operationId: 'downloadCodeGitRange',
        summary: 'Download a Git pack range to a paired Local Agent',
        tags: ['GAIA Code'],
        security: gitSecurity,
        description: gitDescription + 'Verify the assembled pack digest before importing it into the task checkout.',
        parameters: [
          ...gitParameters,
          {
            name: 'Range', in: 'header', required: true,
            schema: { type: 'string', pattern: '^bytes=(0|[1-9][0-9]*)-[0-9]+$' }, example: 'bytes=524288-524291',
          },
        ],
        responses: {
          206: {
            description: 'Unencoded binary bytes of the requested range.',
            headers: { ...gitCache, 'Content-Range': gitContentRange, 'Content-Length': gitLength },
            content: gitBody,
          },
          ...gitErrors,
        },
      },
      put: {
        operationId: 'uploadCodeGitRange',
        summary: 'Upload a reviewed Git pack range from a paired Local Agent',
        tags: ['GAIA Code'],
        security: gitSecurity,
        description: gitDescription + 'Send raw bytes without Content-Encoding. ' +
          'Start within four ranges of the first missing byte. Acknowledgements can be retried with a fresh signature.',
        parameters: [
          ...gitParameters,
          { name: 'Content-Range', in: 'header', required: true, ...gitContentRange },
          { name: 'Content-Length', in: 'header', required: true, ...gitLength },
          {
            name: 'X-GAIA-Chunk-SHA256', in: 'header', required: true, schema: gitDigest,
            description: 'SHA-256 of the bytes in this request, in lowercase hexadecimal.',
            example: '0a1f4adb6f560d2864be0441d942f0e08b283991b35f574673d715ed6769409d',
          },
        ],
        requestBody: { required: true, content: gitBody },
        responses: {
          204: { description: 'Range acknowledged. Whole-pack verification precedes publication.', headers: gitCache },
          ...gitErrors,
        },
      },
    },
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
