import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { rejected, unconfirmed } from './parameters.js';

const preferences = { $ref: '#/components/schemas/GithubPreferences' };
const preferenceResponses = {
  '200': { description: 'Approved repositories and access limits. No credentials are returned.',
    content: { 'application/json': { schema: preferences } } },
  '4XX': rejected,
  default: { description: 'Unable to verify the current GitHub permissions.' },
};

export const accessPaths: ZodOpenApiPathsObject = {
  '/github/preferences': {
    get: {
      operationId: 'getCodeGithubPreferences',
      summary: 'Show Code access through the signed-in user’s existing GitHub integration',
      security: [{ Human: [] }],
      responses: preferenceResponses,
    },
    post: {
      operationId: 'updateCodeGithubPreferences',
      summary: 'Set a default and repository overrides after a recent sign-in',
      security: [{ Human: [] }],
      requestBody: { required: true, content: { 'application/json': { schema: preferences } } },
      responses: preferenceResponses,
    },
  },
  '/devices': {
    get: {
      operationId: 'listPairedSessions',
      summary: "List the current user's active Code pairings",
      security: [{ Human: [] }],
      responses: {
        '200': {
          description: 'Active paired sessions for this account',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/PairedSessions' } } },
        },
        '4XX': rejected,
        default: { description: 'Unable to verify paired sessions.' },
      },
    },
    post: {
      operationId: 'disconnectPairedSession',
      summary: 'Revoke one Code pairing without cancelling independent runs',
      security: [{ Human: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['id'],
              properties: { id: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
              examples: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Active paired sessions for this account',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/PairedSessions' } } },
        },
        '4XX': rejected,
        default: { description: 'Unable to verify paired sessions.' },
      },
    },
  },
  '/pairings': {
    post: {
      operationId: 'issuePair',
      summary: 'Issue a single-use pairing code',
      security: [{ Human: [] }],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Pair' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
      requestBody: {
        content: {
          'application/json': {
            schema: { type: 'object', properties: { computerId: { type: 'string' } }, examples: [{}] },
          },
        },
      },
    },
  },
  '/exchange': {
    post: {
      operationId: 'exchangePair',
      summary: 'Exchange a pairing code for scoped Code access',
      security: [],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Exchange' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Token' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/renew': {
    post: {
      operationId: 'renewCodeAccess',
      summary: 'Extend a valid paired session within its original renewal horizon',
      security: [{ Paired: [] }],
      responses: {
        '200': {
          description: 'Current deadline for this bearer. Authentication age is unchanged.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['expiresAt', 'renewable'],
                properties: {
                  expiresAt: { type: 'string', format: 'date-time' },
                  renewable: { type: 'boolean' },
                },
                examples: [{ expiresAt: '2026-01-01T00:00:00Z', renewable: false }],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/logout': {
    post: {
      operationId: 'revokeCodeAccess',
      summary: 'Disconnect this paired client',
      security: [{ Paired: [] }],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Empty' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/capabilities': {
    get: {
      operationId: 'readCapabilities',
      summary: 'Discover the authorized Code features',
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Capabilities' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/repositories': {
    get: {
      operationId: 'listRepositories',
      summary: 'List approved repositories',
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Targets' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/targets/{targetId}/branches': {
    get: {
      operationId: 'listCodeStartingBranches',
      security: [{ Paired: [] }],
      summary: 'List approved starting branches from the connected Git checkout',
      parameters: [{ name: 'targetId', in: 'path', required: true, schema: { type: 'string', minLength: 1, maxLength: 80 } }],
      responses: {
        '200': {
          description: 'Default branch first, followed by eligible local Git heads. No remote fetch or checkout occurs.',
          content: { 'application/json': { schema: {
            type: 'object', required: ['branches', 'defaultBranch', 'truncated'],
            properties: {
              branches: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'string' } },
              defaultBranch: { type: 'string' }, truncated: { type: 'boolean' },
            },
            examples: [{ branches: ['main', 'develop'], defaultBranch: 'main', truncated: false }],
          } } },
        },
        '4XX': rejected,
        default: { description: 'The computer or repository is unavailable.' },
      },
    },
  },
  '/repositories/status': {
    get: {
      operationId: 'inspectLocalRepository',
      security: [{ Paired: [] }],
      summary: 'Inspect the approved local branch before creating a worktree',
      parameters: [
        { name: 'target', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'baseBranch', in: 'query', required: false, schema: { type: 'string', minLength: 1, maxLength: 128 } },
      ],
      responses: {
        '200': {
          description: 'Pinned base commit and a bounded list of paths left in the original checkout.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['base', 'changed', 'paths', 'check'],
                properties: {
                  base: { type: 'string' },
                  changed: { type: 'integer', minimum: 0 },
                  paths: { type: 'array', maxItems: 12, items: { type: 'string' } },
                  check: { type: 'boolean' },
                },
                examples: [{ base: 'base', changed: 1, paths: [], check: false }],
              },
            },
          },
        },
        '4XX': rejected,
        default: { description: 'Pairing, device or grant unavailable.' },
      },
    },
  },
  '/locations': {
    get: {
      operationId: 'listLocations',
      summary: 'List allowed execution locations',
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Targets' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
};
