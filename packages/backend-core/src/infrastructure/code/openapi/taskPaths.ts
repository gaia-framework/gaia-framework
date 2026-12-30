import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { sessionId, rejected, unconfirmed } from './parameters.js';

export const taskPaths: ZodOpenApiPathsObject = {
  '/routines': {
    get: {
      operationId: 'listRoutines',
      summary: 'List routines approved for the current user',
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Routines' } } },
        },
        '4XX': rejected,
        default: { description: 'Unconfirmed operation. Refresh the authorized state before retrying.' },
      },
    },
    post: {
      operationId: 'runRoutine',
      summary: 'Start one routine in a fresh checkout',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/RunRoutine' } } },
      },
      responses: {
        '202': {
          description: 'Accepted',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
        default: { description: 'Unconfirmed operation. Refresh the authorized state before retrying.' },
      },
    },
  },
  '/schedules': {
    post: {
      operationId: 'manageSchedule',
      summary: 'Schedule or cancel a bounded routine',
      security: [{ Human: [] }],
      description: 'Assistant only. Cancellation does not stop running tasks.',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ManageSchedule' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Routines' } } },
        },
        '4XX': rejected,
        default: { description: 'Unconfirmed operation. Refresh the authorized state before retrying.' },
      },
    },
  },
  '/projects': {
    get: {
      operationId: 'readProjects',
      summary: 'Read Code projects and preferences',
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Organization' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
    post: {
      operationId: 'updateProjects',
      summary: 'Update projects, pins and archive state',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Organize' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Organization' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions': {
    get: {
      operationId: 'listSessions',
      summary: 'Page through authorized sessions',
      parameters: [
        {
          name: 'origin',
          in: 'query',
          description:
            'Limit results to the specified Assistant conversation. Paired Code credentials cannot use this filter.',
          required: false,
          schema: { type: 'string', minLength: 1, maxLength: 100 },
        },
        { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
      ],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Page' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
    post: {
      operationId: 'createSession',
      summary: 'Start a coding task',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Create' } } },
      },
      responses: {
        '202': {
          description: 'Accepted',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}': {
    get: {
      operationId: 'readSession',
      summary: 'Read the latest session snapshot',
      parameters: [sessionId],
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
  '/sessions/{id}/activity/{entryId}': {
    get: {
      operationId: 'readCodeActivityDetail',
      summary: 'Read the output of a configured check or the patch for one recorded edit',
      parameters: [
        sessionId,
        { name: 'entryId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      ],
      responses: {
        '200': {
          description: 'Display preview. Read the current review before approving changes.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['truncated'],
                properties: {
                  patch: { type: 'string' },
                  output: { type: 'string' },
                  truncated: { type: 'boolean' },
                },
                examples: [{ truncated: false }],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/sessions/{id}/side': {
    get: {
      operationId: 'readDiscussion',
      summary: 'Read side chat replies',
      parameters: [sessionId],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Replies' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
    post: {
      operationId: 'askQuestion',
      summary: 'Ask a read-only question about this task',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Ask' } } },
      },
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Replies' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/events': {
    get: {
      operationId: 'readEvents',
      summary: 'Read journal events after a sequence number',
      parameters: [
        sessionId,
        { name: 'after', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
      ],
      responses: {
        '200': {
          description: 'OK',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Events' } } },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/stream': {
    get: {
      operationId: 'watchSession',
      summary: 'Subscribe to session version changes',
      parameters: [sessionId],
      responses: {
        '200': {
          description: 'OK',
          content: {
            'text/event-stream': {
              schema: {
                type: 'string',
                examples: ['data: 12\n\n'],
                description: 'Version changed. Read the session snapshot. Reconnect after 30 seconds.',
              },
            },
          },
        },
        '4XX': rejected,
        default: unconfirmed,
      },
    },
  },
  '/sessions/{id}/turns': {
    post: {
      operationId: 'continueSession',
      summary: 'Run a follow-up prompt',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Turn' } } },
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
  '/sessions/{id}/approval': {
    post: {
      operationId: 'decideCodeToolApproval',
      summary: 'Resolve one pending tool proposal for the current interactive run',
      description:
        'The decision covers all displayed actions. Approving requires recent sign-in when configured. Re-read the task after conflicts or an uncertain response. Never replay a decision automatically.',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['approvalId', 'decision'],
              properties: {
                approvalId: { type: 'string', minLength: 1, maxLength: 160 },
                decision: { type: 'string', enum: ['approve', 'reject'] },
              },
              examples: [{ approvalId: 'approvalId', decision: 'approve' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Updated session',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
      },
    },
  },
  '/sessions/{id}/answer': {
    post: {
      operationId: 'answerCodeQuestion',
      summary: 'Answer or skip a question, or submit a complete group of answers',
      description:
        'An unread answer can start a follow-up. Skip never starts work. Refresh on a conflict or a lost response.',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['questionId'],
              properties: {
                questionId: { type: 'string' },
                answers: {
                  type: 'array',
                  minItems: 1,
                  items: {
                    type: 'object',
                    required: ['id'],
                    properties: {
                      id: { type: 'string' },
                      answer: { type: 'string', minLength: 1 },
                      skip: { const: true },
                    },
                    oneOf: [{ required: ['answer'] }, { required: ['skip'] }],
                  },
                },
                answer: { type: 'string', minLength: 1, maxLength: 4000 },
                skip: { type: 'boolean' },
              },
              oneOf: [
                { required: ['answer'], properties: { skip: { const: false } } },
                { required: ['answers'] },
                {
                  required: ['skip'],
                  properties: { skip: { const: true } },
                  not: { properties: { answer: {} }, required: ['answer'] },
                },
              ],
              examples: [{ questionId: 'question-1', answer: 'Use local dates.' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Updated session',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
        default: { description: 'Read the session to confirm the pending question.' },
      },
    },
  },
  '/sessions/{id}/rename': {
    post: {
      operationId: 'renameCodeSession',
      summary: 'Rename a task if its previous title still matches',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['title', 'previousTitle'],
              properties: {
                previousTitle: { type: 'string' },
                title: { type: 'string', minLength: 1, maxLength: 120 },
              },
              examples: [{ title: 'Review date filters', previousTitle: 'previousTitle' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Updated session',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
        default: { description: 'Read the session to confirm its title.' },
      },
    },
  },
  '/sessions/{id}/queue': {
    post: {
      operationId: 'queueTurn',
      summary: 'Queue one prompt behind the current attempt',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Queue' } } },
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
  '/sessions/{id}/stop': {
    post: {
      operationId: 'stopAttempt',
      summary: 'Stop the active attempt',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Stop' } } },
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
  '/sessions/{id}/history': {
    get: {
      operationId: 'readTaskHistory',
      summary: 'Read a page of task history',
      description: 'Supply exactly one of start or before. Positions count turns from zero.',
      parameters: [
        sessionId,
        { name: 'start', in: 'query', required: false, schema: { type: 'integer', minimum: 0 } },
        { name: 'before', in: 'query', required: false, schema: { type: 'integer', minimum: 0 } },
      ],
      responses: {
        '200': {
          description: 'Read a page of task history',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['historyStart', 'historyTotal', 'history'],
                properties: {
                  historyStart: { type: 'integer', minimum: 0 },
                  historyTotal: { type: 'integer', minimum: 0 },
                  history: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['prompt'],
                      properties: {
                        prompt: { type: 'string' },
                        summary: { type: 'string' },
                        attachments: { type: 'array', items: { $ref: '#/components/schemas/Attachment' } },
                      },
                    },
                  },
                },
                examples: [{ historyStart: 1, historyTotal: 1, history: [] }],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/sessions/{id}/steer': {
    post: {
      operationId: 'steerTask',
      summary: 'Guide a running attempt',
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['requestId', 'attempt', 'prompt'],
              properties: {
                requestId: { type: 'string' },
                attempt: { type: 'string' },
                prompt: { type: 'string' },
              },
              examples: [
                {
                  requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
                  attempt: 'attempt',
                  prompt: 'Check how events are grouped.',
                },
              ],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Guide a running attempt',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
      },
    },
  },
  '/sessions/{id}/permissions': {
    post: {
      operationId: 'revokeTaskPermissions',
      summary: 'Revoke session permissions',
      security: [{ Paired: [] }],
      parameters: [sessionId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['version', 'permissions'],
              properties: {
                version: { type: 'integer', minimum: 0 },
                permissions: {
                  type: 'object',
                  required: ['debug', 'autoApprove'],
                  properties: { debug: { const: false }, autoApprove: { const: false } },
                },
              },
              examples: [{ version: 1, permissions: { debug: false, autoApprove: false } }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Revoke session permissions',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Detail' } } },
        },
        '4XX': rejected,
      },
    },
  },
  '/sessions/{id}/agents/{agentId}': {
    get: {
      operationId: 'readAgentThread',
      summary: 'Read the selected agent conversation',
      parameters: [
        sessionId,
        { name: 'agentId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'activity', in: 'query', required: true, schema: { type: 'string' } },
        {
          name: 'before',
          in: 'query',
          required: false,
          schema: { type: 'string', pattern: '^[0-9]{1,16}$' },
        },
      ],
      responses: {
        '200': {
          description: 'Read the selected agent conversation',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['messages'],
                properties: {
                  before: {
                    type: 'string',
                    pattern: '^[0-9]{1,16}$',
                    description: 'Use this cursor to request earlier messages.',
                  },
                  messages: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['id', 'role', 'text', 'at'],
                      properties: {
                        id: { type: 'string' },
                        role: { enum: ['lead', 'assistant', 'tool', 'status'] },
                        text: { type: 'string' },
                        at: { type: 'string' },
                      },
                    },
                  },
                },
                examples: [{ messages: [] }],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/attachments': {
    post: {
      operationId: 'uploadCodeAttachment',
      summary: 'Upload a base64 chunk to private Media storage',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              allOf: [
                { $ref: '#/components/schemas/Attachment' },
                {
                  type: 'object',
                  required: ['offset', 'data'],
                  properties: { offset: { type: 'integer', minimum: 0 }, data: { type: 'string' } },
                },
              ],
              examples: [
                {
                  id: 'c45b8a90-ac83-4639-849d-7b00f12961de',
                  name: 'sample.png',
                  mimeType: 'image/png',
                  size: 68,
                  offset: 0,
                  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a64sAAAAASUVORK5CYII=',
                },
              ],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Upload a base64 chunk to private Media storage',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['offset'],
                properties: {
                  offset: { type: 'integer', minimum: 0 },
                  attachment: { $ref: '#/components/schemas/Attachment' },
                },
                examples: [
                  {
                    offset: 68,
                    attachment: {
                      id: 'c45b8a90-ac83-4639-849d-7b00f12961de',
                      name: 'sample.png',
                      mimeType: 'image/png',
                      size: 68,
                    },
                  },
                ],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/sessions/{id}/attachments/{attachmentId}': {
    get: {
      operationId: 'readCodeAttachment',
      summary: 'Read a chunk of an attachment linked to this task',
      parameters: [
        sessionId,
        { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
      ],
      responses: {
        '200': {
          description: 'Read a chunk of an attachment linked to this task',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['offset', 'done', 'data'],
                properties: {
                  offset: { type: 'integer', minimum: 0 },
                  done: { type: 'boolean' },
                  data: { type: 'string' },
                },
                examples: [
                  {
                    offset: 68,
                    done: true,
                    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a64sAAAAASUVORK5CYII=',
                  },
                ],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/workflow': {
    get: {
      operationId: 'getCodeWorkflow',
      summary: 'Read the current workflow',
      security: [{ Paired: [] }],
      responses: {
        '200': {
          description: 'Read the current workflow',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { workflow: { type: 'object', properties: {} } },
                examples: [{}],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
    post: {
      operationId: 'updateCodeWorkflow',
      summary: 'Start or cancel a linked workflow',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              oneOf: [
                { type: 'object', required: ['cancel'], properties: { cancel: { type: 'string' } } },
                {
                  type: 'object',
                  required: ['requestId', 'steps'],
                  properties: {
                    requestId: { type: 'string' },
                    steps: { type: 'array', items: { type: 'object', properties: {} } },
                  },
                },
              ],
              examples: [{ cancel: 'cancel' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Start or cancel a linked workflow',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { workflow: { type: 'object', properties: {} } },
                examples: [{}],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
};
