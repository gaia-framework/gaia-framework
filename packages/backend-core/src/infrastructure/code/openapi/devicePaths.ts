import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { devicePlatforms } from '../../../modules/code/domain/DevicePolicy.js';
import { rejected } from './parameters.js';

const id = { type: 'string', pattern: '^[0-9a-f]{64}$' } as const;
const example = 'a'.repeat(64);
const verificationCode = { type: 'string', pattern: '^[0-9]{6}$' } as const;
const proof = {
  required: true,
  content: { 'application/json': { schema: {
    type: 'object' as const, required: ['id', 'challenge', 'signature'],
    properties: {
      id, challenge: { type: 'string' as const, maxLength: 512 },
      signature: { type: 'string' as const, pattern: '^[A-Za-z0-9_-]{86}$',
        description: 'Unpadded base64url P-256 SHA-256 signature of the UTF-8 challenge, raw R || S.' },
    },
    examples: [{ id: example, challenge: 'GAIA-Code-v1.' + example + '.example', signature: 'a'.repeat(86) }],
  } } },
};
const errors = { '4XX': rejected, default: { description: 'Unable to verify Code device access.' } };

export const devicePaths: ZodOpenApiPathsObject = {
  '/devices/policy': {
    get: {
      operationId: 'getCodeDevicePolicy', summary: 'Discover support for remembered Code devices', security: [],
      responses: {
        '200': { description: 'Operator policy for device approvals.', content: { 'application/json': { schema: {
          type: 'object', required: ['enabled', 'idleDays', 'allowUntilRemoved'],
          properties: { enabled: { type: 'boolean' }, idleDays: { type: 'integer', minimum: 1, maximum: 3650 },
            allowUntilRemoved: { type: 'boolean' } },
          examples: [{ enabled: true, idleDays: 90, allowUntilRemoved: false }],
        } } } }, ...errors,
      },
    },
  },
  '/devices/enroll': {
    post: {
      operationId: 'enrollCodeDevice', summary: 'Request human approval of a new device key', security: [{ Paired: [] }],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', required: ['publicKey', 'platform', 'label'],
        properties: { publicKey: { type: 'string', description: 'Uncompressed SEC1 P-256 key, unpadded base64url.',
          pattern: '^[A-Za-z0-9_-]{87}$' }, platform: { type: 'string', enum: [...devicePlatforms] },
          label: { type: 'string', minLength: 1, maxLength: 60 } },
        examples: [{ publicKey: 'B' + 'a'.repeat(86), platform: 'macos', label: 'Office Mac' }],
      } } } },
      responses: {
        '200': { description: 'Match the displayed code in Assistant within five minutes.',
          content: { 'application/json': { schema: {
            type: 'object', required: ['id', 'verificationCode', 'expiresAt'],
            properties: { id, verificationCode, expiresAt: { type: 'string', format: 'date-time' } },
            examples: [{ id: example, verificationCode: '012345', expiresAt: '2027-01-01T00:05:00Z' }],
          } } } }, ...errors,
      },
    },
  },
  '/devices/approve': {
    post: {
      operationId: 'approveCodeDevice', summary: 'Approve a matching code or verify an existing device again',
      security: [{ Human: [] }],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', required: ['id'], properties: { id, verificationCode, untilRemoved: { type: 'boolean' } },
        examples: [{ id: example, verificationCode: '012345', untilRemoved: false }, { id: example }],
      } } } },
      responses: {
        '200': { description: 'Updated device list. Obtain fresh access using the approved key.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/PairedSessions' } } } }, ...errors,
      },
    },
  },
  '/devices/challenge': {
    post: {
      operationId: 'challengeCodeDevice', summary: 'Request a single-use Code challenge', security: [],
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', required: ['id'], properties: { id, purpose: { type: 'string', enum: ['forget'] } },
        examples: [{ id: example }],
      } } } },
      responses: {
        '200': { description: 'A challenge valid for 60 seconds. A pending approval returns 409.',
          content: { 'application/json': { schema: { type: 'object', required: ['challenge'],
            properties: { challenge: { type: 'string', maxLength: 512 } },
            examples: [{ challenge: 'GAIA-Code-v1.' + example + '.example' }],
          } } } }, ...errors,
      },
    },
  },
  '/devices/resume': {
    post: {
      operationId: 'resumeCodeDevice', summary: 'Exchange a valid device proof for short-lived Code access',
      security: [], requestBody: proof,
      responses: {
        '200': { description: 'Code access token. Reconnect with a new proof when it expires.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Token' } } } }, ...errors,
      },
    },
  },
  '/devices/forget': {
    post: {
      operationId: 'forgetCodeDevice', summary: 'Revoke this installation with a purpose-specific signed proof',
      description: 'Use a forget challenge or the offline receipt GAIA-Code-forget-v1.{id}.offline.',
      security: [], requestBody: proof,
      responses: {
        '200': { description: 'Device and child tokens revoked.',
          content: { 'application/json': { schema: { type: 'object', additionalProperties: false, examples: [{}] } } } },
        ...errors,
      },
    },
  },
};
