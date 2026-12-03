import { createDocument, type ZodOpenApiPathsObject } from 'zod-openapi';
import {
  COLD_BLOB_REQUEST_BYTES,
  COLD_BLOB_PENDING_REQUESTS
} from '../../../../../../core/infrastructure/services/storage/azure/RecoveryOwnedAzureBlobHttpClient.js';

const writer = '/v1/blob/{enrollmentId}/{generation}/{container}';
const delivery = '/{container}/{blob}';
const common =
  'Original A-owned Azure Blob proxy, not a management or recovery-admission API. ' +
  'Only the independently enrolled SOURCE namespace is exposed; recipient ingress remains sealed. ' +
  'Host and TLS SNI must exactly match the enrolled interface. Original escaped paths/query must not normalize, redirect, ' +
  'select another account, contain duplicate/unknown query fields, or leave the enrolled containers. ' +
  'Decoded keys are at most1024 UTF-8 bytes, with no empty/dot segments, control characters or backslashes. ' +
  'Headers are bounded to32768 bytes, each scalar value to8192 bytes; unsupported/duplicate case-folded mapped headers and transfer framing refuse. ' +
  'The shared parseOriginalAzureBlobRequest validator and actual current A generation/ingress checks are authoritative. ' +
  'No synthetic example grants permission. Invalid route, auth or current state closes the actual socket without a JSON error. ' +
  'Once Azure dispatch is durably accepted, client loss cannot cancel it; unknown outcomes retain the original operation and owners. ' +
  'A forwarded result is exposed only after original Azure EOF/socket closure and durable journal acknowledgement. ' +
  'There is no retry, redirect or invented success/failure envelope. ';
const parameters = {
  enrollmentId: {
    in: 'path' as const,
    name: 'enrollmentId',
    required: true,
    schema: { type: 'string' as const, format: 'uuid' },
    example: '11111111-1111-4111-8111-111111111111'
  },
  generation: {
    in: 'path' as const,
    name: 'generation',
    required: true,
    schema: { type: 'integer' as const, minimum: 1 },
    example: 1
  },
  container: {
    in: 'path' as const,
    name: 'container',
    required: true,
    schema: { type: 'string' as const, minLength: 3, maxLength: 63 },
    example: 'private',
    description: 'Exact independently enrolled Azure container; arbitrary account/container selection is refused.'
  },
  blob: {
    in: 'path' as const,
    name: 'blob',
    required: true,
    schema: { type: 'string' as const, minLength: 1, maxLength: 1024 },
    example: 'example.txt',
    description:
      'The remaining canonical escaped key may include slash-separated segments; decoded UTF-8 length is separately bounded.',
    'x-gaia-captures-remaining-path': true
  }
};
function query(name: string, description: string, required = false, values?: string[]) {
  return {
    in: 'query' as const,
    name,
    required,
    description,
    schema: { type: 'string' as const, ...(values ? { enum: values } : {}) }
  };
}
const transportResponses = {
  '400': { description: 'Node may reject malformed HTTP framing before the original handler.' },
  '408': { description: 'The original HTTP request/header timeout may close the connection; it grants no readiness.' },
  '431': { description: 'Node may reject excessive headers before routing.' }
};
function forwarded(head: boolean) {
  const response = {
    description:
      'Actual bounded Azure response, unchanged status and opaque body. ' +
      'Hop-by-hop headers are rebuilt; original provider headers including ETag/Content-Type are preserved. ' +
      'Connection is close. HEAD has no body. Response body is bounded to' +
      COLD_BLOB_REQUEST_BYTES +
      'bytes.',
    headers: { Connection: { schema: { type: 'string' as const, const: 'close' }, example: 'close' } },
    ...(!head
      ? {
          content: {
            '*/*': { schema: { type: 'string' as const, format: 'binary' } },
            'application/xml': { schema: { type: 'string' as const }, example: '<EnumerationResults />' }
          }
        }
      : {})
  };
  return {
    ...transportResponses,
    '2XX': response,
    '304': { description: 'The only accepted Azure3xx response is original304 Not Modified, with no response body.' },
    '4XX': {
      ...response,
      description:
        'Actual Azure client refusal (including auth/conditional/not-found); no local JSON wrapper. ' +
        'This does not imply that an unknown prior operation was cancelled.'
    }
  };
}

function writeOperation(method: 'get' | 'head' | 'put' | 'delete', container: boolean, alias = false) {
  const containerQueries = [
    query('restype', 'Container existence/list only.', true, ['container']),
    ...(method === 'get'
      ? [
          query('comp', 'Only complete container listing.', true, ['list']),
          query('marker', 'Original Azure continuation marker; no omitted inventory pages are inferred.'),
          query('maxresults', 'Canonical decimal1..5000.'),
          query(
            'include',
            'Unique comma-separated metadata,deleted,snapshots,versions,uncommittedblobs,tags,immutabilitypolicy,legalhold.'
          )
        ]
      : [])
  ];
  let blobQueries: ReturnType<typeof query>[] = [];
  if (method === 'put') {
    blobQueries = [
      query('comp', 'Absent=create/overwrite BlockBlob; otherwise original staged block or blocklist.', false, [
        'block',
        'blocklist'
      ]),
      query('blockid', 'Required only for comp=block; canonical base64 at most88 characters.')
    ];
  } else if (method === 'get') {
    blobQueries = [
      query('comp', 'Optional original block-list inventory.', false, ['blocklist']),
      query('blocklisttype', 'Only with comp=blocklist.', false, ['all', 'committed', 'uncommitted'])
    ];
  }
  return {
    operationId: 'proxyOriginalSource' + (container ? 'Container' : 'Blob') + method + (alias ? 'TrailingSlash' : ''),
    summary: 'Proxy original source ' + (container ? 'container ' : 'blob ') + method.toUpperCase(),
    tags: ['Independent Blob writer'],
    description:
      common +
      'Writer TLS1.3 requires the exact enrolled source client certificate AND original source-account SharedKey header. ' +
      'The URL enrollment/generation must equal the actual current A normal-I/O binding. ' +
      (method === 'put'
        ? 'Fixed Content-Length/no transfer encoding; body at most' +
          COLD_BLOB_REQUEST_BYTES +
          'bytes. No-comp PUT requires x-ms-blob-type:BlockBlob; comp=block/blocklist retain original Azure semantics. '
        : 'No request body. ') +
      (alias ? 'This is the explicitly accepted trailing-container-slash alias. ' : ''),
    security: [{ sourceMutualTls: [], sourceAccountSharedKey: [] }],
    parameters: [
      parameters.enrollmentId,
      parameters.generation,
      parameters.container,
      ...(!container ? [parameters.blob] : []),
      ...(container ? containerQueries : blobQueries),
      query('timeout', 'Canonical storage-side timeout1..120 seconds; not recovery authority.')
    ],
    ...(method === 'put'
      ? {
          requestBody: {
            required: false,
            description: 'Exact original opaque Azure body; complete fixed-length EOF required.',
            content: {
              '*/*': {
                schema: { type: 'string' as const, format: 'binary', maxLength: COLD_BLOB_REQUEST_BYTES },
                example: 'Hello from GAIA'
              },
              'application/xml': { schema: { type: 'string' as const }, example: '<BlockList />' }
            }
          }
        }
      : {}),
    responses: forwarded(method === 'head'),
    'x-gaia-auth-failure': 'socket-close-without-http-json',
    'x-gaia-max-body-bytes': COLD_BLOB_REQUEST_BYTES
  };
}
const sas = [
  query('sv', 'Original Azure SAS version.', true),
  query('se', 'Original provider-enforced expiry; not extended by this proxy.', true),
  query('sr', 'Exactly blob resource.', true, ['b']),
  query('sp', 'Exactly read-only.', true, ['r']),
  query('sig', 'Actual original Azure SAS signature; never a writer credential.', true),
  query('st', 'Original optional SAS start time.'),
  query('spr', 'If present, HTTPS only.', false, ['https']),
  query('skn', 'Original optional SAS key name.')
];
function readOperation(method: 'get' | 'head' | 'options') {
  return {
    operationId: 'deliverOriginalSourceBlob' + method,
    tags: ['Independent Blob delivery'],
    summary: 'Original source SAS ' + method.toUpperCase(),
    description:
      common +
      'Separate delivery TLS origin, without client-certificate authentication. ' +
      'Only the enrolled source Host/SNI and exact Azure blob SAS with sr=b/sp=r are allowed; no Authorization header or writes. ' +
      'The SAS signature/expiry is evaluated by actual Azure for forwarded reads; this proxy does not mint or renew it. ' +
      (method === 'options'
        ? 'Local CORS preflight additionally requires an enrolled HTTPS Origin, requested GET or HEAD, ' +
          'and only range,x-ms-range,x-ms-version request headers. It performs no Azure call or durable accepted-operation write.'
        : 'An optional browser Origin must be independently enrolled; actual Access-Control-Allow-Origin and Vary reflect it.'),
    security: [{ originalReadOnlySas: [] }],
    parameters: [
      parameters.container,
      parameters.blob,
      ...sas,
      {
        in: 'header' as const,
        name: 'Origin',
        required: method === 'options',
        schema: { type: 'string' as const, format: 'uri' },
        description: 'Exact independently enrolled HTTPS origin.'
      },
      ...(method === 'options'
        ? [
            {
              in: 'header' as const,
              name: 'Access-Control-Request-Method',
              required: true,
              schema: { type: 'string' as const, enum: ['GET', 'HEAD'] }
            },
            {
              in: 'header' as const,
              name: 'Access-Control-Request-Headers',
              required: false,
              schema: { type: 'string' as const },
              description: 'Only comma-separated range,x-ms-range,x-ms-version, with optional whitespace.'
            }
          ]
        : [])
    ],
    responses:
      method === 'options'
        ? {
            ...transportResponses,
            '204': {
              description: 'Validated local preflight only; empty body, max-age0, Connection:close.',
              headers: {
                'Access-Control-Allow-Methods': {
                  schema: { type: 'string' as const, const: 'GET,HEAD' },
                  example: 'GET,HEAD'
                },
                'Access-Control-Max-Age': { schema: { type: 'string' as const, const: '0' }, example: '0' }
              }
            }
          }
        : forwarded(method === 'head'),
    'x-gaia-auth-failure': 'socket-close-without-http-json'
  };
}
export const coldRecoveryBlobPaths: ZodOpenApiPathsObject = {
  [writer]: { get: writeOperation('get', true), head: writeOperation('head', true) },
  [writer + '/']: { get: writeOperation('get', true, true), head: writeOperation('head', true, true) },
  [writer + '/{blob}']: {
    get: writeOperation('get', false),
    head: writeOperation('head', false),
    put: writeOperation('put', false),
    delete: writeOperation('delete', false)
  },
  [delivery]: { get: readOperation('get'), head: readOperation('head'), options: readOperation('options') }
};
/** Pure package-private resource contract; it does not start listeners or authenticate a caller. */
export function createColdRecoveryBlobHttpDocument(): ReturnType<typeof createDocument> {
  return createDocument({
    openapi: '3.1.0',
    info: {
      title: 'Independent cold recovery Blob proxy',
      version: '1.0.0',
      license: { name: 'MIT', identifier: 'MIT' },
      description:
        common +
        'One fixed server constructor creates two independently bound TLS listeners, writer and delivery. ' +
        'At most' +
        COLD_BLOB_PENDING_REQUESTS +
        'original pending inbound requests. Runtime Azure/account/custody checks are not OpenAPI admission.'
    },
    servers: [
      {
        url: '/',
        description: 'The independently enrolled writer or source-delivery origin appropriate to each operation.'
      }
    ],
    components: {
      securitySchemes: {
        sourceMutualTls: {
          type: 'mutualTLS',
          description: 'Exact original independently enrolled source certificate, checked before request dispatch.'
        },
        sourceAccountSharedKey: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: 'Original SharedKey <source-account>:<signature>; Azure verifies the signature.'
        },
        originalReadOnlySas: {
          type: 'apiKey',
          in: 'query',
          name: 'sig',
          description: 'Only together with original sv,se,sr=b,sp=r and optional bounded SAS fields.'
        }
      }
    },
    paths: coldRecoveryBlobPaths
  });
}
