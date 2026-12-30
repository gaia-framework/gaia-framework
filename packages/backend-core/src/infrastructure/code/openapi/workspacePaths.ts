import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { sessionId, rejected, unconfirmed } from './parameters.js';

export const workspacePaths: ZodOpenApiPathsObject = {
  '/sessions/{id}/ci': {
    get: {
      operationId: 'readHostedChecks',
      summary: 'Inspect CI for the published GitHub commit',
      parameters: [sessionId],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/HostedChecks' } } },
        },
        '4XX': rejected,
        default: { description: 'Unconfirmed operation. Refresh the authorized state before retrying.' },
      },
    },
  },
  '/sessions/{id}/freshness': {
    get: {
      operationId: 'verifyLocalReview',
      summary: 'Compare the paired worktree with the saved review',
      parameters: [sessionId],
      responses: {
        '200': {
          description: 'Revision match at a specific session version.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['current', 'version'],
                properties: { current: { type: 'boolean' }, version: { type: 'integer' } },
                examples: [{ current: false, version: 1 }],
              },
            },
          },
        },
        '4XX': rejected,
        default: { description: 'Pairing, checkout or grant unavailable.' },
      },
    },
  },
  '/sessions/{id}/location': {
    get: {
      operationId: 'getLocalWorkingDirectory',
      security: [{ Paired: [] }],
      summary: 'Locate the worktree on its paired host after review',
      parameters: [sessionId],
      responses: {
        '200': {
          description: 'A path on the Local Agent host for an interactive client.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['directory'],
                properties: { directory: { type: 'string' } },
                examples: [{ directory: 'directory' }],
              },
            },
          },
        },
        '4XX': rejected,
        default: { description: 'Pairing, checkout or grant unavailable.' },
      },
    },
  },
  '/sessions/{id}/diff': {
    get: {
      operationId: 'compareChanges',
      summary: 'Compare revisions in the retained checkout',
      parameters: [
        sessionId,
        {
          name: 'scope',
          in: 'query',
          required: true,
          schema: {
            type: 'string',
            enum: ['branch', 'last', 'committed', 'staged', 'unstaged', 'uncommitted', 'range'],
          },
        },
        {
          name: 'from',
          in: 'query',
          description:
            'Saved starting revision. Required with range for an interactive managed task and a paired client.',
          schema: { type: 'string', maxLength: 64 },
        },
        {
          name: 'to',
          in: 'query',
          description: 'Different saved ending revision of this same task. Required with range.',
          schema: { type: 'string', maxLength: 64 },
        },
      ],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Review' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/tree': {
    get: {
      operationId: 'listFiles',
      summary: 'List editable paths',
      security: [{ Paired: [] }],
      parameters: [
        sessionId,
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 500 },
          description:
            'Return a page of paths. Providing q or cursor alone defaults to 250. Without query parameters returns the entire list.',
        },
        {
          name: 'q',
          in: 'query',
          schema: { type: 'string', maxLength: 512 },
          description: 'Case-insensitive path substring',
        },
        {
          name: 'cursor',
          in: 'query',
          schema: { type: 'string', maxLength: 128 },
          description: 'Opaque next page. Restart after HTTP 409 if the tree changed.',
        },
      ],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Tree' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/file': {
    get: {
      operationId: 'readFile',
      summary: 'Read a text file or preview a three-way merge with the approved local branch',
      security: [{ Paired: [] }],
      parameters: [
        sessionId,
        { name: 'path', in: 'query', required: true, schema: { type: 'string' } },
        {
          name: 'merge',
          in: 'query',
          description:
            'Preview a single tracked text file against the current configured source branch on a managed task.',
          schema: { type: 'string', enum: ['target'] },
        },
      ],
      responses: {
        '200': {
          description: 'OK',
          content: {
            'application/json': {
              schema: {
                oneOf: [{ $ref: '#/components/schemas/File' }, { $ref: '#/components/schemas/MergePreview' }],
                examples: [{ path: 'src/calendar.ts', revision: 'revision', content: 'content' }],
              },
            },
          },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
    post: {
      operationId: 'editFile',
      summary: 'Save or delete a file at the expected revision',
      security: [{ Paired: [] }],
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Edit' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/restore-preview': {
    get: {
      operationId: 'previewRestore',
      summary: 'Preview changes before restoring a checkpoint',
      security: [{ Paired: [] }],
      parameters: [
        sessionId,
        { name: 'checkpoint', in: 'query', required: true, schema: { type: 'string' } },
      ],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Review' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/actions': {
    post: {
      operationId: 'applyDecision',
      summary: 'Apply an explicit decision to a reviewed revision',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Action' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/terminal': {
    post: {
      operationId: 'runCommand',
      summary: 'Run a command in an isolated copy',
      security: [{ Paired: [] }],
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Command' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Result' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/rebase': {
    parameters: [sessionId],
    get: {
      operationId: 'previewTaskRebase',
      summary: 'Compare clean unpublished task commits to the approved mirror',
      security: [{ Paired: [] }],
      responses: {
        '200': {
          description: 'Initial rebase plan',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/RebasePlan' } } },
        },
        '4XX': rejected,
        default: { description: 'Preview failed' },
      },
    },
    post: {
      operationId: 'resolveTaskRebase',
      summary: 'Preview cumulative file choices or explicitly apply the rebase',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['version', 'revision', 'head', 'base', 'target', 'requestId', 'choices', 'apply'],
              properties: {
                version: { type: 'integer' },
                revision: { type: 'string' },
                head: { type: 'string' },
                base: { type: 'string' },
                target: { type: 'string' },
                requestId: { type: 'string' },
                apply: { type: 'boolean' },
                choices: {
                  type: 'array',
                  maxItems: 256,
                  items: {
                    type: 'object',
                    required: ['id', 'side'],
                    properties: { id: { type: 'string' }, side: { enum: ['task', 'target'] } },
                  },
                },
              },
              examples: [
                {
                  version: 1,
                  revision: 'revision',
                  head: 'head',
                  base: 'base',
                  target: 'target',
                  requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
                  choices: [],
                  apply: false,
                },
              ],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'A new preview or the saved task after applying',
          content: {
            'application/json': {
              schema: {
                oneOf: [{ $ref: '#/components/schemas/RebasePlan' }, { $ref: '#/components/schemas/Detail' }],
                examples: [
                  {
                    base: 'base',
                    head: 'head',
                    target: 'target',
                    ready: false,
                    commits: 1,
                    conflicts: [],
                  },
                ],
              },
            },
          },
        },
        '4XX': rejected,
        default: { description: 'Check task state before retrying' },
      },
    },
  },
  '/sessions/{id}/shell': {
    post: {
      operationId: 'accessShell',
      summary: 'Control an isolated interactive terminal',
      security: [{ Paired: [] }],
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Shell' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Screen' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/browser': {
    post: {
      operationId: 'controlTaskBrowser',
      summary: 'Request an authorized browser operation',
      description:
        'Requires an interactive browser grant and a paired session. The response depends on the browser operation and current controller.',
      security: [{ Paired: [] }],
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['op'],
              properties: {
                op: {
                  type: 'string',
                  description:
                    'List destinations, open a target, read or close a session, or send one of its available actions.',
                },
                targetId: { type: 'string' },
                id: { type: 'string', description: 'Active browser session ID.' },
                version: {
                  type: 'integer',
                  description: 'Use the latest view version when changing the page or controller.',
                },
                address: { type: 'string' },
                tabId: { type: 'string' },
                text: { type: 'string' },
                key: { type: 'string' },
                x: { type: 'number' },
                y: { type: 'number' },
                deltaX: { type: 'number' },
                deltaY: { type: 'number' },
                width: { type: 'integer' },
                height: { type: 'integer' },
              },
              if: { properties: { op: { const: 'open' } } },
              then: { properties: { targetId: {} }, required: ['targetId'] },
              else: {
                if: { properties: { op: { not: { const: 'list' } } } },
                then: { properties: { id: {} }, required: ['id'] },
              },
              examples: [{ op: 'list' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Request an authorized browser operation',
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  { $ref: '#/components/schemas/BrowserDestinations' },
                  { $ref: '#/components/schemas/BrowserView' },
                  { type: 'object', required: ['closed'], properties: { closed: { const: true } } },
                ],
                examples: [{ targets: [] }],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
};
