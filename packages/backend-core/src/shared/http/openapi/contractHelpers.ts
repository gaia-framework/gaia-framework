import { z } from 'zod';
import type { ZodOpenApiResponseObject, ZodOpenApiRequestBodyObject, ZodOpenApiParameterObject } from 'zod-openapi';

export const SqliteTimestampTextSchema = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
export const DatabaseTimestampSchema = z
  .union([z.iso.datetime({ offset: true }), SqliteTimestampTextSchema, z.number().int()])
  .describe('ISO 8601 date, SQLite epoch milliseconds, or SQLite CURRENT_TIMESTAMP text, as stored by the persistence adapter.');
export const DatabaseBooleanSchema = z.union([z.boolean(), z.literal(0), z.literal(1)])
  .describe('Boolean flag; adapters that forward SQLite values return 0 or 1, while PostgreSQL returns a boolean.');

/** Alternatives accepted by standard GAIA authentication for safe HTTP methods. */
export const readSecurity: Array<Record<string, string[]>> = [
  { bearerAuth: [] },
  { apiKeyAuth: [] },
  { browserSession: [] },
  { browserSessionDevelopment: [] },
];
/** Standard authentication alternatives with CSRF required for browser-session writes. */
export const writeSecurity: Array<Record<string, string[]>> = [
  { bearerAuth: [] },
  { apiKeyAuth: [] },
  { browserSession: [], csrfToken: [] },
  { browserSessionDevelopment: [], csrfToken: [] },
];

/** Standard framework error envelope; use a separate schema for other response shapes. */
export const HttpErrorSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  retryable: z.boolean().optional(),
  status: z.number().int().optional(),
  details: z.unknown().optional(),
});

export function jsonResponse(schema: z.ZodType, description: string, example?: unknown): ZodOpenApiResponseObject {
  const responseExample = example === undefined ? schema.meta()?.example : example;
  return {
    description,
    content: { 'application/json': { schema, ...(responseExample === undefined ? {} : { example: responseExample }) } },
  };
}

/** Describes a required JSON body. Runtime parsing and validation remain the router's responsibility. */
export function jsonBody(schema: z.ZodType, example?: unknown): ZodOpenApiRequestBodyObject {
  const requestExample = example === undefined ? schema.meta()?.example : example;
  return {
    required: true,
    content: { 'application/json': { schema, ...(requestExample === undefined ? {} : { example: requestExample }) } },
  };
}

export function pathParameter(name: string, schema: z.ZodType = z.string()): ZodOpenApiParameterObject {
  return schema.meta({ param: { name, in: 'path', required: true } });
}

export function queryParameter(
  name: string,
  schema: z.ZodType,
  description?: string,
  required = false,
): ZodOpenApiParameterObject {
  return (required ? schema : schema.optional()).meta({ param: { name, in: 'query', required, ...(description ? { description } : {}) } });
}

export function errorResponses(...statuses: number[]): Record<string, ZodOpenApiResponseObject> {
  return Object.fromEntries(
    statuses.map((status) => [String(status), jsonResponse(HttpErrorSchema, `HTTP ${status} error`)]),
  );
}
