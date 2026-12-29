import { createDocument } from 'zod-openapi';

export function createCodeWorkerHttpDocument(version: string): ReturnType<typeof createDocument> {
  return createDocument({
    openapi: '3.1.1',
    info: {
      title: 'GAIA Code worker transport',
      license: { name: 'MIT', identifier: 'MIT' },
      description: 'Internal loopback endpoint for trusted Run workers colocated with the active Code owner.',
      version,
    },
    servers: [
      {
        url: 'https://127.0.0.1:{port}',
        variables: {
          port: {
            default: '24986',
            description:
              'Example only. Set GAIA_CODE_WORKER_PORT to a port from 1024 to 65535. Both processes require mutual TLS 1.3.',
          },
        },
      },
    ],
    security: [{ workerCertificate: [] }],
    paths: {
      '/draft-access': {
        post: {
          operationId: 'checkCodeDraftAccess',
          summary: 'Verify current Assistant draft access without forwarding conversation content',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['actor'],
                  properties: { actor: { type: 'string', minLength: 1, maxLength: 512 } },
                  examples: [{ actor: 'account' }],
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'The Assistant may prepare a draft for user review.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['allowed'],
                    properties: { allowed: { const: true } },
                    examples: [{ allowed: true }],
                  },
                },
              },
            },
            '403': { description: 'Access denied or unavailable' },
          },
        },
      },
      '/guidance': {
        post: {
          operationId: 'readCodeGuidance',
          summary: "Read or acknowledge steering for the authenticated worker's active run",
          description:
            'Only the run worker invokes this operation. The cursor is the last sequence\nsaved in the durable continuation. An acknowledgement advances delivery\nwithout requesting more messages.\n',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['actor', 'conversation', 'runId', 'after'],
                  properties: {
                    actor: { type: 'string', minLength: 1, maxLength: 512 },
                    conversation: { type: 'string', minLength: 1, maxLength: 512 },
                    runId: { type: 'string', minLength: 1, maxLength: 512 },
                    after: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
                    acknowledgeOnly: { type: 'boolean', default: false },
                  },
                  examples: [{ actor: 'account', conversation: 'conversation', runId: 'run-1', after: 1 }],
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Ordered steering messages after the cursor, or an empty list',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['messages'],
                    properties: {
                      messages: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['sequence', 'text'],
                          properties: { sequence: { type: 'integer', minimum: 1 }, text: { type: 'string' } },
                        },
                      },
                    },
                    examples: [{ messages: [] }],
                  },
                },
              },
            },
            '403': { description: 'Invalid request, access denied or guidance unavailable' },
          },
        },
      },
      '/workspace': {
        post: {
          operationId: 'executeCodeWorkspaceCall',
          summary: 'Dispatch a selected tool call for the active actor, conversation and Run',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['actor', 'conversation', 'runId', 'args'],
                  properties: {
                    actor: { type: 'string', minLength: 1, maxLength: 512 },
                    conversation: { type: 'string', minLength: 1, maxLength: 512 },
                    runId: { type: 'string', minLength: 1, maxLength: 512 },
                    args: {
                      type: 'object',
                      required: ['action', 'path', 'content', 'revision'],
                      properties: {
                        action: {
                          type: 'string',
                          enum: [
                            'list',
                            'read',
                            'write',
                            'check',
                            'diff',
                            'ask',
                            'askGroup',
                            'pollAnswer',
                            'progress',
                            'report',
                            'debug',
                            'browser',
                          ],
                        },
                        path: { type: 'string' },
                        content: { type: 'string' },
                        revision: { type: 'string' },
                      },
                    },
                  },
                  examples: [
                    {
                      actor: 'account',
                      conversation: 'conversation',
                      runId: 'run-1',
                      args: {
                        action: 'list',
                        path: '',
                        content: '',
                        revision: '',
                      },
                    },
                  ],
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Result of the workspace operation',
              content: {
                'application/json': {
                  schema: { oneOf: [{ type: 'object' }, { type: 'array', items: {} }], examples: [{}] },
                },
              },
            },
            '403': { description: 'Operation rejected or outcome unconfirmed. Do not replay writes.' },
          },
        },
      },
    },
    components: { securitySchemes: { workerCertificate: { type: 'mutualTLS' } } },
  });
}
