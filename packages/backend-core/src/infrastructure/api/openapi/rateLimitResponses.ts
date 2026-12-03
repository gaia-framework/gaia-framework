import type { createDocument } from 'zod-openapi';
import { joinHttpPaths, type MountedHttpContract } from './composeDocument.js';

const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;
const message = 'Too many requests from this IP, please try again after some time.';
type Document = ReturnType<typeof createDocument>;
type Operation = NonNullable<NonNullable<Document['paths']>[string]['get']>;

function addResponse(operation: Operation, method: string): void {
  const responses = operation.responses ??= {};
  const existing = responses['429'];
  if (existing && '$ref' in existing) return;

  const json = existing?.content?.['application/json'];
  const schema = {
    type: 'object' as const, required: ['error'], additionalProperties: false,
    properties: { error: { type: 'string' as const, const: message } },
  };
  responses['429'] = {
    ...existing,
    description: [existing?.description,
      'The shared IP rate limiter can reject the request before authentication or controller execution (1,000 requests per minute).',
    ].filter(Boolean).join(' '),
    headers: {
      'Retry-After': { description: 'Seconds until the rate-limit window resets.', schema: { type: 'integer', minimum: 0 } },
      'X-RateLimit-Limit': { description: 'Request limit of the rejecting limiter.', schema: { type: 'integer', minimum: 1 } },
      'X-RateLimit-Remaining': { description: 'Remaining requests in the rate-limit window.', schema: { type: 'integer', minimum: 0 } },
      'X-RateLimit-Reset': { description: 'Unix time in seconds when the rate-limit window resets.', schema: { type: 'integer' } },
      ...existing?.headers,
    },
    content: method === 'head' ? undefined : {
      ...existing?.content,
      'application/json': {
        ...json,
        schema: json?.schema ? { anyOf: [json.schema, schema] } : schema,
        ...(json?.example === undefined && json?.examples === undefined ? { example: { error: message } } : {}),
      },
    },
  };
}

/** The server's IP limiter runs before API routers, raw webhooks and documentation. */
export function addRateLimitResponses(
  document: ReturnType<typeof createDocument>,
  mounts: readonly MountedHttpContract[],
): void {
  for (const { contract, mountPath } of mounts) {
    for (const [relativePath, sourcePath] of Object.entries(contract.paths)) {
      const path = document.paths?.[joinHttpPaths(mountPath, relativePath)];

      for (const method of methods) {
        const operation = sourcePath?.[method] && path?.[method];
        if (!operation) continue;

        addResponse(operation, method);
      }
    }
  }
}
