import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import { errorResponses, jsonResponse, readSecurity } from '../../../../../../shared/http/openapi/contractHelpers.js';

export const FunctionParameterSchema: z.ZodType = z
  .lazy(() =>
    z.object({
      minItems: z.number().optional(),
      maxItems: z.number().optional(),
      minLength: z.number().optional(),
      maxLength: z.number().optional(),
      minimum: z.number().optional(),
      maximum: z.number().optional(),
      type: z.string().optional(),
      description: z.string().optional(),
      pattern: z.string().optional(),
      enum: z.array(z.string()).optional(),
      format: z.string().optional(),
      items: FunctionParameterSchema.optional(),
      additionalProperties: z.union([z.boolean(), FunctionParameterSchema]).optional(),
      properties: z.record(z.string(), FunctionParameterSchema).optional(),
      required: z.array(z.string()).optional(),
      oneOf: z.array(FunctionParameterSchema).optional(),
      anyOf: z.array(FunctionParameterSchema).optional(),
    }),
  )
  .meta({ id: 'CoreFunctionParameter' });
export const SupportedToolSchema = z
  .object({
    id: z.string(),
    description: z.string(),
    provider: z.string(),
    functions: z.array(
      z.object({
        name: z.string(),
        description: z.string(),
        parameters: z
          .union([
            z.object({
              type: z.literal('object'),
              properties: z.record(z.string(), FunctionParameterSchema),
              required: z.array(z.string()).optional(),
              additionalProperties: z.boolean().optional(),
            }),
            z.object({}).strict(),
          ])
          .optional(),
      }),
    ),
  })
  .meta({ id: 'CoreSupportedTool' });
export const ToolsResponseSchema = z.object({
  tools: z.array(SupportedToolSchema),
  totalResults: z.number().int().nonnegative(),
});

export const toolsContract: HttpApiContract = {
  router: 'ToolsRouter',
  tags: [{ name: 'Tools', description: 'GAIA and provider-native tool catalog.' }],
  components: { schemas: { CoreSupportedTool: SupportedToolSchema, CoreFunctionParameter: FunctionParameterSchema } },
  paths: {
    '/': {
      get: {
        operationId: 'listTools',
        summary: 'List supported tools and function parameter schemas',
        tags: ['Tools'],
        security: readSecurity,
        responses: {
          200: jsonResponse(ToolsResponseSchema, 'Combined GAIA and provider tool catalog', {
            tools: [
              {
                id: 'example',
                description: 'Example tool',
                provider: 'gaia-framework',
                functions: [
                  {
                    name: 'lookup',
                    description: 'Look up a value',
                    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                  },
                ],
              },
            ],
            totalResults: 1,
          }),
          ...errorResponses(401, 403, 429, 500),
        },
      },
    },
  },
};
