import type { ZodOpenApiResponseObject } from 'zod-openapi';
import { HttpErrorSchema, jsonResponse } from './contractHelpers.js';

const parserMessages = {
  400: ['Invalid request body', 'Invalid request parameters'],
  413: ['Request body is too large', 'Too many request parameters'],
  415: ['Unsupported request encoding', 'Unsupported request charset'],
};

export type MiddlewareErrorStatus = keyof typeof parserMessages | 401 | 403 | 500;

/** Shared by root parser composition and explicit consumer response selection. */
export function createRequestParserErrorResponse(status: keyof typeof parserMessages) {
  const messages = parserMessages[status];
  return {
    description: 'The shared request parser can reject this body before authentication or controller validation. ' +
      'JSON, URL-encoded and octet-stream bodies have a 25 MiB limit.',
    content: {
      'application/json': {
        schema: {
          type: 'object' as const, required: ['error'], additionalProperties: false,
          properties: { error: { type: 'string' as const, enum: [...messages] } },
        },
        example: { error: messages[0] },
      },
    },
  };
}

function middlewareResponse(status: MiddlewareErrorStatus): ZodOpenApiResponseObject {
  switch (status) {
    case 400:
    case 413:
    case 415:
      return createRequestParserErrorResponse(status);
    case 401:
      return {
        ...jsonResponse(HttpErrorSchema, 'Credentials are missing, invalid or expired.', { error: 'Unauthorized: Missing bearer token' }),
        headers: {
          'WWW-Authenticate': {
            description: 'Bearer challenge when bearer authentication is rejected.',
            schema: { type: 'string' },
          },
        },
      };
    case 403:
      return jsonResponse(HttpErrorSchema, 'Origin or account policy rejected the request.', { error: 'Request origin is not allowed.' });
    case 500:
      return jsonResponse(HttpErrorSchema, 'Unexpected server failure.', { error: 'Internal Server Error' });
    default:
      throw new Error(`Unsupported GAIA middleware response status: ${status}`);
  }
}

/** Select only errors produced by the installed GAIA middleware; this does not install middleware. */
export function middlewareErrorResponses(...statuses: MiddlewareErrorStatus[]): Record<string, ZodOpenApiResponseObject> {
  return Object.fromEntries(statuses.map(status => [String(status), middlewareResponse(status)]));
}
