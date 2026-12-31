import type { ZodOpenApiComponentsObject, ZodOpenApiPathsObject } from 'zod-openapi';
import { rejected } from './parameters.js';

type Schema = NonNullable<ZodOpenApiComponentsObject['schemas']>[string];

const speechChoice: Schema = {
  type: 'object',
  required: ['provider', 'model', 'label', 'defaultVoice', 'voices'],
  properties: {
    provider: { type: 'string' },
    model: { type: 'string' },
    label: { type: 'string' },
    defaultVoice: { type: 'string' },
    textInput: { type: 'boolean', description: 'Whether this call accepts text in addition to PCM.' },
    voices: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'label'],
        properties: { id: { type: 'string' }, label: { type: 'string' } },
      },
    },
  },
};

const selection = {
  provider: { type: 'string', minLength: 1, maxLength: 80 },
  model: { type: 'string', minLength: 1, maxLength: 256 },
  voice: { type: 'string', minLength: 1, maxLength: 256 },
} as const;

const sessionId = { type: 'string', minLength: 1, maxLength: 128 } as const;
const messageId = { type: 'string', minLength: 1, maxLength: 64 } as const;
const callId = {
  type: 'string',
  format: 'uuid',
  description: 'Live call handle from startCodeCall.',
} as const;

const callEvent: Schema = {
  oneOf: [
    {
      type: 'object',
      required: ['type', 'pcm'],
      properties: {
        type: { const: 'audio' },
        pcm: { type: 'string', description: 'Base64-encoded mono 24 kHz signed 16-bit little-endian PCM.' },
      },
    },
    { type: 'object', required: ['type'], properties: { type: { const: 'interrupted' } } },
    {
      type: 'object',
      required: ['type', 'message'],
      properties: { type: { const: 'error' }, message: { type: 'string' } },
    },
    {
      allOf: [
        { $ref: '#/components/schemas/VoiceMessage' },
        { type: 'object', required: ['type'], properties: { type: { const: 'transcript' } } },
      ],
    },
  ],
};

function speechFailure(description: string, error: string) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object' as const,
          required: ['error'],
          properties: { error: { type: 'string' as const } },
          examples: [{ error }],
        },
      },
    },
  };
}

const callEnded = speechFailure('The call is no longer active.', 'Call ended. Start another call.');
const speechDisabled = speechFailure('Speech is unavailable.', 'Code speech is disabled on this server.');

export const speechPaths: ZodOpenApiPathsObject = {
  '/speech': {
    get: {
      operationId: 'listCodeSpeech',
      summary: 'List speech and call options',
      description:
        'Select a voice ID from the desired provider and model. Disabled speech returns empty lists.',
      security: [{ Paired: [] }],
      responses: {
        '200': {
          description: 'List speech and call options',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['calls', 'tts', 'historyEnabled'],
                properties: {
                  account: { type: 'string' },
                  calls: { type: 'array', items: speechChoice },
                  tts: { type: 'array', items: speechChoice },
                  historyEnabled: { type: 'boolean' },
                },
                examples: [{ calls: [], tts: [], historyEnabled: false }],
              },
            },
          },
        },
        '4XX': rejected,
      },
    },
  },
  '/speech/read': {
    post: {
      operationId: 'synthesizeTaskReply',
      summary: 'Read part of a written response aloud',
      description:
        'Choose a provider, model and voice from the tts list. Turn and part indices start at zero.',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['sessionId', 'turn', 'provider', 'model', 'voice'],
              properties: {
                sessionId,
                turn: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
                part: { type: ['integer', 'null'], minimum: 0, default: 0 },
                ...selection,
              },
              examples: [
                {
                  sessionId: 'task-1',
                  turn: 0,
                  part: 0,
                  provider: 'speech-provider',
                  model: 'tts-model',
                  voice: 'narrator',
                },
              ],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Read part of a written response aloud',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SpeechClip' } } },
        },
        '404': speechFailure('Speech or the selected reply is unavailable.', 'This reply is not available.'),
        '409': speechFailure('The reply changed during synthesis.', 'This answer changed.'),
        '429': speechFailure(
          'Only one read can run per device.',
          'Wait for the current speech request to finish.',
        ),
        '4XX': rejected,
      },
    },
  },
  '/voice/start': {
    post: {
      operationId: 'startCodeCall',
      summary: 'Start a call for an existing or new task',
      description:
        'Choose a model and voice from the calls list. Supply an existing sessionId or delegate a new task with its own coding model. Only one call can run per paired device.',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['provider', 'model', 'voice'],
              properties: {
                ...selection,
                sessionId,
                newTask: {
                  type: 'object',
                  required: ['targetId', 'model'],
                  properties: {
                    targetId: { type: 'string', minLength: 1, maxLength: 128 },
                    model: { type: 'string', minLength: 1, maxLength: 160, description: 'Coding model ID.' },
                    expectedBase: {
                      type: 'string',
                      pattern: '^(?:[0-9a-f]{40}|[0-9a-f]{64})$',
                      description:
                        'For a local target, supply the base commit returned by inspectLocalRepository.',
                    },
                    permissions: { $ref: '#/components/schemas/Permissions' },
                    reasoningEffort: { $ref: '#/components/schemas/ReasoningSelection' },
                    delegation: { enum: ['standard', 'team'] },
                    baseBranch: { type: 'string' },
                    accessMode: { type: 'string', enum: ['read', 'workspace'] },
                    additionalTargetIds: { type: 'array', uniqueItems: true, maxItems: 15, items: { type: 'string' } },
                    branchName: { type: 'string', minLength: 1, maxLength: 128 },
                    agentEdits: { type: 'boolean' },
                    agentWorkspace: { enum: ['shared', 'isolated'] },
                    projectId: { type: 'string', minLength: 1, maxLength: 80 },
                  },
                },
                delegate: {
                  type: 'boolean',
                  default: false,
                  description: 'Allow the call to delegate coding work.',
                },
              },
              oneOf: [
                { required: ['sessionId'], not: { properties: { newTask: {} }, required: ['newTask'] } },
                {
                  required: ['delegate', 'newTask'],
                  properties: { delegate: { const: true } },
                  not: { properties: { sessionId: {} }, required: ['sessionId'] },
                },
              ],
              examples: [
                {
                  provider: 'voice-provider',
                  model: 'call-model',
                  voice: 'voice-name',
                  sessionId: 'task-1',
                  delegate: true,
                },
                {
                  provider: 'voice-provider',
                  model: 'call-model',
                  voice: 'voice-name',
                  delegate: true,
                  newTask: { targetId: 'calendar', model: 'coding-model' },
                },
              ],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Start a call for an existing or new task',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id'],
                properties: { id: callId },
                examples: [{ id: 'c45b8a90-ac83-4639-849d-7b00f12961de' }],
              },
            },
          },
        },
        '404': speechDisabled,
        '409': speechFailure(
          'Another call is active or the local base needs review.',
          'Finish the current call first.',
        ),
        '503': speechFailure('Voice provider unavailable.', 'Could not connect the selected voice model.'),
        '4XX': rejected,
      },
    },
  },
  '/voice/exchange': {
    post: {
      operationId: 'exchangeCallFrame',
      summary: 'Exchange a sequenced audio frame or text command',
      description:
        'Poll with only id and sequence until ready. Start at zero and increment by one for each new frame. Retry only the most recent frame with identical content. Send at most one of pcm and text. Stop polling when closed.',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['id', 'sequence'],
              properties: {
                id: callId,
                sequence: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
                pcm: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 32000,
                  description:
                    'Canonical Base64 of complete mono 24 kHz signed 16-bit little-endian PCM samples.',
                },
                text: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 4000,
                  pattern: String.raw`\S`,
                  description: 'Requires a call model that supports text input.',
                },
              },
              not: { properties: { pcm: {}, text: {} }, required: ['pcm', 'text'] },
              examples: [{ id: 'c45b8a90-ac83-4639-849d-7b00f12961de', sequence: 0 }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Exchange a sequenced audio frame or text command',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['ready', 'closed', 'events'],
                properties: {
                  ready: { type: 'boolean' },
                  closed: { type: 'boolean' },
                  events: { type: 'array', items: callEvent },
                  sessionId,
                },
                examples: [
                  { ready: false, closed: false, events: [] },
                  {
                    ready: true,
                    closed: false,
                    sessionId: 'task-1',
                    events: [{ type: 'audio', pcm: 'AAA=' }],
                  },
                ],
              },
            },
          },
        },
        '404': speechDisabled,
        '409': speechFailure(
          'The call is connecting or the frame conflicts with its sequence.',
          'Call is out of sequence.',
        ),
        '410': callEnded,
        '429': speechFailure(
          'A call allows up to 1,000 exchanges per minute.',
          'Voice exchange rate exceeded.',
        ),
        '4XX': rejected,
      },
    },
  },
  '/voice/stop': {
    post: {
      operationId: 'stopCodeCall',
      summary: 'End a call without stopping delegated work',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['id'],
              properties: { id: callId },
              examples: [{ id: 'c45b8a90-ac83-4639-849d-7b00f12961de' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'End a call without stopping delegated work',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['closed'],
                properties: { closed: { const: true } },
                examples: [{ closed: true }],
              },
            },
          },
        },
        '404': speechDisabled,
        '410': callEnded,
        '4XX': rejected,
      },
    },
  },
  '/voice/history': {
    get: {
      operationId: 'listCallHistory',
      summary: 'Read voice transcripts for one task',
      description:
        'Messages are returned oldest first. Omit both cursors for the latest page. Use only one cursor per request. The cursor message is excluded.',
      security: [{ Paired: [] }],
      parameters: [
        { name: 'sessionId', in: 'query', required: true, schema: sessionId },
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 80, default: 80 } },
        { name: 'before', in: 'query', schema: messageId },
        { name: 'after', in: 'query', schema: messageId },
      ],
      responses: {
        '200': {
          description: 'Read voice transcripts for one task',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['messages'],
                properties: {
                  messages: { type: 'array', items: { $ref: '#/components/schemas/VoiceMessage' } },
                  before: messageId,
                  after: messageId,
                },
                examples: [{ messages: [] }],
              },
            },
          },
        },
        '404': speechFailure(
          'Speech or the cursor message is unavailable.',
          'Recording position unavailable',
        ),
        '4XX': rejected,
      },
    },
  },
  '/voice/replay': {
    post: {
      operationId: 'replayCodeCall',
      summary: 'Play the original audio for one assistant message',
      description:
        'Use the transcript message id when clip is true. The live call handle cannot replay a recording.',
      security: [{ Paired: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['sessionId', 'id'],
              properties: { sessionId, id: messageId },
              examples: [{ sessionId: 'task-1', id: 'c45b8a90-ac83-4639-849d-7b00f12961de' }],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Play the original audio for one assistant message',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SpeechClip' } } },
        },
        '404': speechFailure(
          'Speech or the recording is unavailable.',
          'No recording available for this reply.',
        ),
        '4XX': rejected,
      },
    },
  },
};
