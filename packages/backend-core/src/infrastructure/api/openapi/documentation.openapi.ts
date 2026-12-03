import { z } from 'zod';
import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';

export const documentationHttpContract: HttpApiContract = {
  router: 'OpenApiDocumentation',
  tags: [{ name: 'API reference', description: 'Available only when openapi.enabled is true.' }],
  paths: {
    '/docs': {
      get: {
        operationId: 'getApiReference',
        summary: 'Read the interactive API reference',
        tags: ['API reference'],
        security: [],
        description:
          'Opt-in public documentation. Actual API requests retain their normal authentication and authorization.',
        responses: {
          '200': {
            description: 'Scalar HTML reference',
            content: {
              'text/html': {
                schema: z.string(),
                example: '<!doctype html><html lang="en"><title>GAIA API reference</title></html>',
              },
            },
          },
        },
      },
    },
    '/openapi.json': {
      get: {
        operationId: 'getOpenApiJson',
        summary: 'Download the OpenAPI document as JSON',
        tags: ['API reference'],
        security: [],
        responses: {
          '200': {
            description: 'OpenAPI 3.1.1 document',
            content: {
              'application/json': {
                schema: z
                  .object({
                    openapi: z.literal('3.1.1'),
                    info: z.object({ title: z.string(), version: z.string() }).loose(),
                    paths: z.record(z.string(), z.unknown()),
                  })
                  .loose(),
                example: { openapi: '3.1.1', info: { title: 'GAIA API', version: '1.0.0' }, paths: {} },
              },
            },
          },
        },
      },
    },
    '/openapi.yaml': {
      get: {
        operationId: 'getOpenApiYaml',
        summary: 'Download the OpenAPI document as YAML',
        tags: ['API reference'],
        security: [],
        responses: {
          '200': {
            description: 'OpenAPI 3.1.1 document',
            content: {
              'application/yaml': {
                schema: z.string(),
                example: 'openapi: 3.1.1\ninfo:\n  title: GAIA API\n  version: 1.0.0\npaths: {}\n',
              },
            },
          },
        },
      },
    },
    '/docs/scalar.js': {
      get: {
        operationId: 'getApiReferenceAsset',
        summary: 'Load the locally packaged API reference renderer',
        tags: ['API reference'],
        security: [],
        responses: {
          '200': {
            description: 'Pinned Scalar browser bundle',
            content: {
              'application/javascript': { schema: z.string(), example: '/* Scalar API reference browser bundle */' },
            },
          },
        },
      },
    },
    '/docs/config.js': {
      get: {
        operationId: 'getApiReferenceConfiguration',
        summary: 'Load the API reference configuration',
        tags: ['API reference'],
        security: [],
        responses: {
          '200': {
            description: 'Same-origin reference configuration without credentials',
            content: {
              'application/javascript': {
                schema: z.string(),
                example: 'Scalar.createApiReference("#app", {url: "../openapi.json"});',
              },
            },
          },
        },
      },
    },
  },
};
