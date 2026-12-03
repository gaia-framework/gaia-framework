/** Standalone operational contract; does not import backend-core or start the preflight listener. */
const headers = {
  'Cache-Control': { schema: { type: 'string', const: 'no-store' } },
};
const getProbe = (operationId: string) => ({
  operationId,
  summary: 'Probe FCM preflight mode',
  tags: ['FCM preflight'],
  security: [],
  responses: {
    200: {
      description: 'Preflight listener available.',
      headers,
      content: { 'text/plain; charset=utf-8': { schema: { type: 'string', const: 'OK' }, example: 'OK' } },
    },
  },
});
const headProbe = (operationId: string) => ({
  operationId,
  summary: 'Probe FCM preflight headers',
  tags: ['FCM preflight'],
  security: [],
  responses: { 200: { description: 'No response body.', headers } },
});
export const fcmPreflightHealthHttpContract = {
  router: 'FcmPreflightHealthServer',
  tags: [
    {
      name: 'FCM preflight',
      description:
        'Temporary health listener enabled by --serve-health. All unknown paths/methods return 503 text. GET /robots{digits}.txt warmup requests return 404.',
    },
  ],
  paths: {
    '/health': { get: getProbe('getFcmPreflightHealth'), head: headProbe('headFcmPreflightHealth') },
    '/health/ready': { get: getProbe('getFcmPreflightReadiness'), head: headProbe('headFcmPreflightReadiness') },
    '/robots{digits}.txt': {
      get: {
        operationId: 'getFcmPreflightWarmup',
        summary: 'Handle App Service warmup',
        tags: ['FCM preflight'],
        security: [],
        parameters: [
          {
            name: 'digits',
            in: 'path',
            required: true,
            schema: { type: 'string', pattern: String.raw`^\d+$` },
            example: '12345',
          },
        ],
        responses: {
          404: {
            description: 'Expected warmup response.',
            headers,
            content: { 'text/plain; charset=utf-8': { schema: { type: 'string' }, example: 'FCM preflight mode' } },
          },
        },
      },
    },
  },
};

export function createFcmPreflightHttpDocument(version: string) {
  return {
    openapi: '3.1.1' as const,
    info: { title: 'GAIA FCM preflight HTTP probes', version, license: { name: 'MIT', identifier: 'MIT' } },
    servers: [
      { url: '/', description: 'Relative reference only; preflight uses its separately configured listener port.' },
    ],
    tags: fcmPreflightHealthHttpContract.tags,
    paths: fcmPreflightHealthHttpContract.paths,
  };
}
