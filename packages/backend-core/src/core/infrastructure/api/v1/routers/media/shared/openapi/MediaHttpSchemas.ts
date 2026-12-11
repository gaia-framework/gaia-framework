import { z } from 'zod';
import type { ZodOpenApiOperationObject, ZodOpenApiResponsesObject } from 'zod-openapi';
import { withHttpExamples } from '../../../../../../../../shared/http/openapi/contractExamples.js';
import { readSecurity } from '../../../../../../../../shared/http/openapi/contractHelpers.js';
import { mediaRequestExamples, mediaSuccessExamples } from './MediaHttpExamples.js';

export const timestamp = z.iso.datetime({ offset: true });
export const jsonValue = z.json();
export const jsonObject = z.record(z.string(), jsonValue);
export const mediaType = z.enum(['image', 'audio', 'video', 'document', 'file']);
export const mediaOrigin = z.enum([
  'uploaded',
  'generated',
  'conversation_attachment',
  'connected_device',
  'tool_output',
  'realtime_audio',
  'workspace_artifact',
]);
export const mediaDto = z
  .object({
    id: z.string(),
    type: mediaType,
    mimeType: z.string(),
    fileName: z.string(),
    signedUrl: z.string(),
    signedUrlExpiresAt: timestamp,
    duration: z.number().nullable().optional(),
    resolution: z.object({ width: z.number(), height: z.number() }).nullable().optional(),
    fileSize: z.number(),
    metadata: jsonObject.nullable().optional(),
    origin: mediaOrigin,
    listedAt: timestamp.nullable().optional(),
    status: z.enum(['ready', 'deletion_pending']),
    createdAt: timestamp,
    updatedAt: timestamp,
    prompt: z.string().nullable().optional(),
    generationModel: z.string().nullable().optional(),
  })
  .meta({ id: 'Media' });

export const httpError = z
  .object({
    error: z.union([z.string(), jsonObject]).optional(),
    message: z.string().optional(),
    code: z.string().optional(),
    status: z.number().optional(),
    retryable: z.boolean().optional(),
    uncertain: z.boolean().optional().describe('Video generation may have started despite the error.'),
    completionNotified: z.boolean().optional().describe('The video outcome was already sent to the owner’s inbox.'),
    details: jsonValue.optional(),
  })
  .loose()
  .meta({ id: 'MediaHttpError' });

export const userSecurity = readSecurity;
export { writeSecurity as userWriteSecurity } from '../../../../../../../../shared/http/openapi/contractHelpers.js';
export const jsonResponse = (schema: z.ZodType, description = 'Successful response') => ({
  description,
  content: { 'application/json': { schema } },
});
export const jsonBody = (schema: z.ZodType, example?: unknown) => ({
  required: true,
  content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } },
});
export const errorResponses = (statuses: number[] = [400, 401, 403, 404, 500]): ZodOpenApiResponsesObject =>
  Object.fromEntries(
    statuses.map((status) => [
      String(status),
      jsonResponse(
        httpError,
        (
          {
            400: 'Invalid request',
            401: 'Authentication required',
            403: 'Access denied',
            404: 'Resource not found',
            409: 'State or idempotency conflict',
            413: 'Upload exceeds configured limit',
            415: 'Unsupported media format',
            416: 'Requested range is not satisfiable',
            422: 'Request cannot be processed',
            429: 'Rate limit exceeded',
            500: 'Internal error',
            502: 'Provider failed',
            503: 'Service unavailable',
            504: 'Provider timed out',
          } as Record<number, string>
        )[status] ?? 'Request failed',
      ),
    ]),
  );

export const pathParameters = (...names: string[]) =>
  names.map((name) =>
    z
      .string()
      .min(1)
      .meta({
        param: { name, in: 'path', required: true },
      }),
  );
export { queryParameter } from '../../../../../../../../shared/http/openapi/contractHelpers.js';
export const headerParameter = (name: string, schema: z.ZodType, description?: string, required = false) =>
  (required ? schema : schema.optional()).meta({ param: { name, in: 'header', required, ...(description ? { description } : {}) } });
export const mediaOperation = (
  operationId: string,
  summary: string,
  extra: Partial<ZodOpenApiOperationObject> = {},
): ZodOpenApiOperationObject =>
  withHttpExamples(
    {
      operationId,
      summary,
      tags: ['Media'],
      security: userSecurity,
      responses: { 200: jsonResponse(mediaDto), ...errorResponses() },
      ...extra,
    },
    mediaSuccessExamples[operationId],
    mediaRequestExamples[operationId],
  );

/** OpenAPI 3.1 describes the raw bytes with their media type, without a JSON/base64 encoding. */
export const binaryContent = (mime = 'application/octet-stream') => ({
  [mime]: { schema: { type: 'string' as const, format: 'binary' } },
});
export const downloadHeaders = {
  'Content-Disposition': {
    schema: { type: 'string' as const },
    description: 'Inline or attachment disposition and filename.',
  },
  'Content-Length': { schema: { type: 'string' as const }, description: 'Response byte length.' },
  'Cache-Control': { schema: { type: 'string' as const } },
};
