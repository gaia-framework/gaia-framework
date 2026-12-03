import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  binaryContent,
  downloadHeaders,
  errorResponses,
  headerParameter,
  mediaOperation,
  pathParameters,
  queryParameter,
} from '../../shared/openapi/MediaHttpSchemas.js';

const headers = {
  ...downloadHeaders,
  'Accept-Ranges': { schema: { type: 'string' as const, const: 'bytes' } },
  ETag: { schema: { type: 'string' as const } },
  'Last-Modified': { schema: { type: 'string' as const }, description: 'HTTP date.' },
  'Cross-Origin-Resource-Policy': { schema: { type: 'string' as const, const: 'cross-origin' } },
};
const parameters = [
  ...pathParameters('token'),
  queryParameter('download', z.literal('1'), 'Use attachment disposition when set to 1.'),
  headerParameter('Range', z.string(), 'Single byte range, for example bytes=0-1023.'),
];
const rangeHeader = { 'Content-Range': { schema: { type: 'string' as const }, example: 'bytes 0-1023/2048' } };
export const mediaContentHttpContract: HttpApiContract = {
  router: 'MediaContentRouter',
  paths: {
    '/{token}': {
      get: mediaOperation('getSignedMediaContent', 'Read media using an expiring capability', {
        security: [],
        parameters,
        description:
          'Available when filesystem object storage is enabled. The signed path token authorizes delivery; no account credential is required. Supports a single byte range.',
        responses: {
          200: {
            description: 'Stored content bytes with the original MIME type.',
            content: binaryContent('*/*'),
            headers,
          },
          206: {
            description: 'Requested byte range.',
            content: binaryContent('*/*'),
            headers: { ...headers, ...rangeHeader },
          },
          ...errorResponses([403, 404, 503]),
          416: {
            ...errorResponses([416])['416'],
            headers: { 'Content-Range': { schema: { type: 'string' }, example: 'bytes */2048' } },
          },
        },
      }),
      head: mediaOperation('headSignedMediaContent', 'Read signed media headers', {
        security: [],
        parameters,
        description: 'Same authorization and range semantics as GET. The successful response contains no bytes.',
        responses: {
          200: { description: 'Content metadata; no body.', headers },
          206: { description: 'Range metadata; no body.', headers: { ...headers, ...rangeHeader } },
          403: { description: 'Invalid or expired capability.' },
          404: { description: 'Content missing.' },
          416: {
            description: 'Unsatisfiable byte range.',
            headers: { 'Content-Range': { schema: { type: 'string' } } },
          },
          503: { description: 'Storage unavailable.' },
        },
      }),
    },
  },
};
