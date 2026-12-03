/** Loopback callback contract, independent of backend-core and of runtime OAuth credentials. */
export const cliLoopbackHttpContract = {
  router: 'CliOAuthLoopback',
  tags: [
    {
      name: 'CLI OAuth loopback',
      description:
        'Ephemeral 127.0.0.1 listener. The callback accepts any HTTP method; GET is the OAuth browser flow. The calling OAuth flow validates state after receiving this callback.',
    },
  ],
  paths: {
    '/callback': {
      get: {
        operationId: 'receiveCliOAuthCallback',
        summary: 'Receive an OAuth browser authorization callback',
        tags: ['CLI OAuth loopback'],
        security: [],
        'x-gaia-accepted-methods': '*',
        description:
          'The listener closes after a successful callback, a missing code/state, or its configured timeout. Unknown paths return 404 text. The query is matched by pathname, so extra query parameters are ignored.',
        parameters: [
          {
            name: 'code',
            in: 'query',
            required: true,
            schema: { type: 'string', minLength: 1 },
            example: 'example-authorization-code',
          },
          {
            name: 'state',
            in: 'query',
            required: true,
            schema: { type: 'string', minLength: 1 },
            example: 'example-csrf-state',
          },
        ],
        responses: {
          200: {
            description: 'Authorization received; browser may close.',
            content: {
              'text/html; charset=utf-8': {
                schema: { type: 'string' },
                example:
                  '<!doctype html><title>GAIA authorization complete</title><h1>Authorization complete</h1><p>You may close this window.</p>',
              },
            },
          },
          400: {
            description: 'Missing code or state. The raw listener does not set Content-Type on this response.',
            content: { '*/*': { schema: { type: 'string' }, example: 'GAIA authorization failed.' } },
          },
        },
      },
    },
  },
};

export function createCliLoopbackHttpDocument(version: string) {
  return {
    openapi: '3.1.1' as const,
    info: { title: 'GAIA CLI OAuth loopback callback', version, license: { name: 'MIT', identifier: 'MIT' } },
    servers: [
      { url: '/', description: 'Relative reference only; this callback listens on an ephemeral loopback port.' },
    ],
    tags: cliLoopbackHttpContract.tags,
    paths: cliLoopbackHttpContract.paths,
  };
}
