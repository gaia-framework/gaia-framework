import { createHash } from 'node:crypto';
import { z } from 'zod';
import { createDocument, type ZodOpenApiPathsObject } from 'zod-openapi';
import {
  ColdSourceConfigurationChallengeRequestV2Schema,
  ColdSourceConfigurationUploadRequestV2Schema,
  ColdSignedConfigurationIssuerMessageV2Schema,
  ColdSourceRuntimeEnrollmentRequestSchema,
  ColdSourceRuntimeEnrollmentResponseSchema,
  ColdCurrentNativeCompletionQuerySchema,
  ColdCurrentNativeCompletionReplySchema,
  COLD_CURRENT_NATIVE_QUERY_PATH
} from '@gaia-framework/workspace-machine-protocol';

const id = '11111111-1111-4111-8111-111111111111',
  hash = 'a'.repeat(64);
const issuedAt = '2026-11-16T00:00:00.000Z',
  expiresAt = '2026-11-16T00:00:30.000Z';
const record = {
  version: 1,
  profile: 'gaia-actual-normal-configuration-v1',
  loadOrdinal: 1,
  factory: 'createConfigServiceFromFiles',
  origin: 'files',
  process: {
    pid: 121,
    ppid: 1,
    executable: '/opt/gaia/node/bin/node',
    argv: ['/opt/gaia/node/bin/node', '/opt/gaia/backend/main.js'],
    execArgv: [],
    platform: 'linux',
    nodeVersion: 'v24.22.1',
    credentials: {
      availability: 'observed',
      platform: 'linux',
      uid: 10001,
      euid: 10001,
      gid: 10001,
      egid: 10001,
      groups: [10001]
    }
  },
  cwd: '/opt/gaia/backend',
  environment: [
    { name: 'LANG', value: 'C.UTF-8' },
    { name: 'INVOCATION_ID', value: 'b'.repeat(32) },
    { name: 'SYSTEMD_EXEC_PID', value: '121' },
    { name: 'JOURNAL_STREAM', value: '9:101' }
  ],
  loadOptions: {},
  originalObjectInput: null,
  validated: { synthetic: true },
  validatedSha256: createHash('sha256')
    .update(JSON.stringify({ synthetic: true }))
    .digest('hex')
};
const recordSha256 = createHash('sha256')
  .update(JSON.stringify(record) + '\n')
  .digest('hex');
const executionContext = {
  version: 1,
  profile: 'gaia-qualified-original-backend-environment-context-v1',
  backendRecordSha256: recordSha256,
  unit: 'gaia-backend.service',
  bootId: id,
  invocationId: 'b'.repeat(32),
  controlGroup: '/system.slice/gaia-backend.service',
  systemdExecTask: { pid: 121, startTimeTicks: '100' },
  nodeTask: { pid: 121, startTimeTicks: '100' },
  stdout: { kind: 'journal', dev: '9', ino: '100' },
  stderr: { kind: 'journal', dev: '9', ino: '101' },
  journal: { descriptor: 'stderr', dev: '9', ino: '101' }
};
const executionContextSha256 = createHash('sha256')
  .update(JSON.stringify(executionContext) + '\n')
  .digest('hex');
const enrollmentRequest = {
  version: 2,
  profile: 'gaia-source-runtime-enrollment-request-v2',
  administrationId: id,
  bootstrapAttemptId: id,
  uploadNonce: hash,
  configurationRecordSha256: recordSha256,
  uploadReceipt: { path: '/authority/catalog/synthetic-upload.json', sha256: hash },
  uploadRequestBodySha256: hash,
  staticEnrollmentSha256: hash,
  qualificationTemplate: {
    reference: { path: '/authority/synthetic-qualification.json', sha256: hash },
    bytes: 4096,
    original: { dev: '1', ino: '2', ctimeNs: '3', mtimeNs: '4', uid: 0, gid: 0, mode: 0o400, nlink: 1 }
  },
  sourcePrincipal: {
    machineId: id,
    computerId: id,
    userId: 'synthetic|owner',
    publicKeySha256: hash,
    assignmentGeneration: 1
  },
  action: 'initial-source-enrollment-v1'
};
const completion = {
  version: 1,
  profile: 'gaia-cold-current-native-accepted-completion-v1',
  phase: 'accepted-pending-native-publication',
  operationId: id,
  deploymentId: id,
  enrollmentId: id,
  enrollmentSha256: hash,
  recipientId: id,
  recipientPrincipalCertificateSha256: hash,
  recipientPublicKeySha256: hash,
  assignment: { machineId: id, computerId: id, userId: 'synthetic|owner', assignmentGeneration: 1 },
  planSha256: hash,
  backupCutSha256: hash,
  finalRetirementSha256: hash,
  transformationSha256: hash,
  targetReadbackSha256: hash,
  registrationId: id,
  policySha256: hash,
  preparationSha256: hash,
  softwareSha256: hash,
  dataSha256: hash,
  priorCatalog: { revision: 1, etag: '"synthetic-before"', entrySha256: hash },
  acceptedCatalog: { revision: 2, etag: '"synthetic-accepted"', entrySha256: hash },
  acceptedAt: issuedAt
};
const signedCompletion = { completion, signature: Buffer.alloc(64).toString('base64url') };
const completionQuery = {
  version: 1,
  purpose: 'read-current-native-completion',
  enrollmentId: id,
  operationId: id,
  recipientId: id,
  recipientPublicKeySha256: hash,
  nonce: hash
};
export const coldIssuerContractExamples = {
  challenge: {
    version: 2,
    enrollmentId: id,
    sourceVmId: id,
    requestNonce: hash,
    configurationRecordSha256: recordSha256,
    executionContextSha256
  },
  upload: {
    version: 2,
    profile: 'gaia-original-source-configuration-upload-v2',
    enrollmentId: id,
    nonce: hash,
    record,
    executionContext
  },
  challengeResponse: {
    payload: {
      version: 2,
      profile: 'gaia-source-configuration-challenge-v2',
      deploymentId: id,
      enrollmentId: id,
      sourceVmId: id,
      requestNonce: hash,
      uploadNonce: hash,
      configurationRecordSha256: recordSha256,
      executionContextSha256,
      issuedAt,
      expiresAt
    },
    signature: Buffer.alloc(64).toString('base64url')
  },
  uploadResponse: {
    payload: {
      version: 2,
      profile: 'gaia-source-configuration-active-v2',
      deploymentId: id,
      enrollmentId: id,
      sourceVmId: id,
      uploadNonce: hash,
      configurationRecordSha256: recordSha256,
      executionContextSha256,
      validatedSha256: record.validatedSha256,
      sourceRuntimeInputSha256: hash,
      enrollmentSha256: hash,
      authorityRevision: 1,
      authorityEtag: '"synthetic-active"',
      issuedAt,
      expiresAt
    },
    signature: Buffer.alloc(64).toString('base64url')
  },
  enrollmentRequest,
  enrollmentResponse: {
    version: 2,
    status: 'source-enrolled',
    administrationId: id,
    bootstrapAttemptId: id,
    configurationRecordSha256: recordSha256,
    enrollmentSha256: hash,
    sourceRuntimeInputSha256: hash,
    authorityRevision: 1,
    authorityEtag: '"synthetic-active"'
  },
  completionQuery,
  completionResponse: {
    payload: {
      version: 1,
      profile: 'gaia-cold-current-native-completion-readback-v1',
      nonce: hash,
      requestSha256: createHash('sha256')
        .update(JSON.stringify(completionQuery) + '\n')
        .digest('hex'),
      signedCompletion,
      currentA: {
        deploymentId: id,
        enrollmentId: id,
        enrollmentSha256: hash,
        issuerPublicKey: Buffer.alloc(32).toString('base64url'),
        operationId: id,
        recipientId: id,
        principalCertificateSha256: hash,
        currentCatalog: completion.acceptedCatalog,
        signedCompletionSha256: createHash('sha256')
          .update(JSON.stringify(signedCompletion) + '\n')
          .digest('hex')
      },
      issuedAt,
      expiresAt
    },
    signature: Buffer.alloc(64).toString('base64url')
  }
};
const transportResponses = {
  '400': { description: 'Node may reject malformed HTTP before the handler; no backend JSON error envelope.' },
  '408': { description: 'The original request/header deadline may close the connection; no readiness is granted.' },
  '431': { description: 'Node may reject headers exceeding the original listener limit before route handling.' }
};
const common =
  'Exact canonical UTF-8 JSON plus one LF and exact Content-Length; application/json only, no transfer/content encoding. ' +
  'Synthetic examples provide no authority. Wrong mTLS peer, Host/SNI, method/path, current state, nonce, expiry or body closes the actual socket ' +
  'without an invented 401/403/409 JSON response. Every request/response/socket must positively settle independently; uncertain original work remains retained.';
function post(
  operationId: string,
  description: string,
  request: z.ZodType,
  response: z.ZodType,
  example?: unknown,
  responseExample?: unknown
) {
  return {
    operationId,
    tags: ['Independent cold authority'],
    summary: description,
    description: common + ' ' + description,
    security: [{ independentMutualTls: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: request,
          ...(example ? { example } : {})
        }
      }
    },
    responses: {
      ...transportResponses,
      '200': {
        description: 'Exact successful signed/canonical response; its own original transport must positively close.',
        headers: {
          'Content-Type': {
            schema: { type: 'string' as const, const: 'application/json' },
            example: 'application/json'
          },
          Connection: { schema: { type: 'string' as const, const: 'close' }, example: 'close' }
        },
        content: { 'application/json': { schema: response, ...(responseExample ? { example: responseExample } : {}) } }
      }
    },
    'x-gaia-auth-failure': 'socket-close-without-http-json',
    'x-gaia-canonical-json-lf': true
  };
}
export const coldRecoveryIssuerPaths: ZodOpenApiPathsObject = {
  '/v1/cold-authority/configuration-challenge': {
    post: post(
      'challengeOriginalSourceFirstConfiguration',
      'NONADMITTING initial-source mode only: exact enrolled source backend mTLS peer; original V2 FIRST and execution-context challenge.',
      ColdSourceConfigurationChallengeRequestV2Schema,
      ColdSignedConfigurationIssuerMessageV2Schema,
      coldIssuerContractExamples.challenge,
      coldIssuerContractExamples.challengeResponse
    )
  },
  '/v1/cold-authority/configuration-upload': {
    post: post(
      'uploadOriginalSourceFirstConfiguration',
      'NONADMITTING initial-source mode only: complete actual V2 FIRST/context upload <=262144 bytes. Shape/upload custody is not active source authority.',
      ColdSourceConfigurationUploadRequestV2Schema,
      ColdSignedConfigurationIssuerMessageV2Schema,
      coldIssuerContractExamples.upload,
      coldIssuerContractExamples.uploadResponse
    )
  },
  '/v1/cold-authority/source-enrollment': {
    post: post(
      'enrollOriginalSourceAuthority',
      'NONADMITTING initial-source mode only: independent admin mTLS and genuine original upload/materialization owners; pending/active conditional Azure writes never replay.',
      ColdSourceRuntimeEnrollmentRequestSchema,
      ColdSourceRuntimeEnrollmentResponseSchema,
      coldIssuerContractExamples.enrollmentRequest,
      coldIssuerContractExamples.enrollmentResponse
    )
  },
  [COLD_CURRENT_NATIVE_QUERY_PATH]: {
    post: post(
      'readCurrentNativeAcceptedCompletion',
      'Current-native read mode only: exact enrolled recipient backend mTLS peer. Bounded 2048-byte query and 32768-byte reply; fresh nonce-bound reply lasts at most30s. ' +
        'The same genuinely current V6 accepted record/head ETag establish only durable accepted-state facts. The read performs no CAS, native admission or retry, ' +
        'and cannot acknowledge or settle an earlier unknown HTTP/process operation.',
      ColdCurrentNativeCompletionQuerySchema,
      ColdCurrentNativeCompletionReplySchema,
      coldIssuerContractExamples.completionQuery,
      coldIssuerContractExamples.completionResponse
    )
  }
};
/** Pure document: no listener, environment, credential, provider or native input imports. */
export function createColdRecoveryIssuerHttpDocument(): ReturnType<typeof createDocument> {
  return createDocument({
    openapi: '3.1.0',
    info: {
      title: 'Independent cold recovery issuer',
      version: '1.0.0',
      license: { name: 'MIT', identifier: 'MIT' },
      description:
        'Explicit subsets on the existing recovery listener: original nonadmitting source-FIRST and current-native durable-state readback. No obsolete recipient native grant stack.'
    },
    servers: [{ url: '/', description: 'Independently enrolled HTTPS origin, Host and SNI.' }],
    components: {
      securitySchemes: {
        independentMutualTls: {
          type: 'mutualTLS',
          description:
            'Exact independently protected source, admin or recipient certificate domain. TLS possession alone is not current cloud/native authority.'
        }
      }
    },
    paths: coldRecoveryIssuerPaths
  });
}
