import { createCodeWorkerHttpDocument } from '../../../../src/infrastructure/code/openapi/CodeWorker.openapi.js';
import { createCodeTasksHttpDocument } from '../../../../src/infrastructure/code/openapi/CodeTasks.openapi.js';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGatewayDocument } from '../../../../../../apps/mcp-gateway/server.openapi.js';
import { gatewayRequest } from '@gaia-framework/mcp-runtime';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { FormatsPlugin } from 'ajv-formats';
import { load } from 'js-yaml';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { composeHttpDocument } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import { writeOpenApiDocument } from '../../../../src/infrastructure/api/openapi/writeOpenApiDocument.js';
import { voiceMediaHostHttpContract } from '../../../../src/infrastructure/workers/voice/VoiceMediaHost.openapi.js';
import { workerHealthHttpContract } from '../../../../src/infrastructure/server/startWorkerHealthServer.openapi.js';
import { fcmPreflightHealthHttpContract } from '../../../../../../apps/backend/src/commands/fcm-preflight-health-server.openapi.js';
import { cliLoopbackHttpContract } from '../../../../../cli-core/src/auth/OAuthBrowserFlow.openapi.js';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import { createBrowserStartupHttpDocument } from '../../../../../../apps/workspace-executor/src/isolated/workload/browser/BrowserStartupPage.openapi.js';
import { createColdRecoveryIssuerHttpDocument } from '../../../../src/modules/workspaces/infrastructure/recovery/operator/authority/RecoveryColdMachineAuthority.openapi.js';
import { createColdRecoveryBlobHttpDocument } from '../../../../src/modules/workspaces/infrastructure/recovery/operator/azure/AzureBlobRecoveryWriter.openapi.js';

type JsonObject = Record<string, unknown>;
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);
const documents = [
  { name: 'code-worker', create: () => createCodeWorkerHttpDocument('test') },
  { name: 'code-tasks', create: () => createCodeTasksHttpDocument('test') },
  { name: 'openapi', create: () => createGaiaOpenApiDocument() },
  { name: 'browser-startup', create: () => createBrowserStartupHttpDocument() },
  { name: 'cold-recovery-authority', create: () => createColdRecoveryIssuerHttpDocument() },
  { name: 'cold-recovery-blob', create: () => createColdRecoveryBlobHttpDocument() },
  { name: 'mcp-gateway', create: () => createGatewayDocument('test') },
  ...[
    { name: 'voice-media-worker', contract: voiceMediaHostHttpContract },
    { name: 'worker-health', contract: workerHealthHttpContract },
    { name: 'fcm-preflight', contract: fcmPreflightHealthHttpContract },
    { name: 'cli-loopback', contract: cliLoopbackHttpContract },
  ].map(({ name, contract }) => ({
    name,
    create: () =>
      composeHttpDocument([{ contract: contract as HttpApiContract, mountPath: '/' }], {
        title: name,
        version: 'test',
      }),
  })),
];

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

function pointerPart(value: string): string {
  return value.replace(/~/g, '~0').replace(/\//g, '~1');
}

function examples(node: JsonObject): unknown[] {
  const values = Object.hasOwn(node, 'example') ? [node.example] : [];
  if (Array.isArray(node.examples)) return [...values, ...node.examples];
  return [
    ...values,
    ...Object.values(object(node.examples) ?? {}).map((entry) => {
      const example = object(entry);
      assert(
        example && Object.hasOwn(example, 'value'),
        'Examples must be inline values so they can be validated offline',
      );
      return example.value;
    }),
  ];
}

function createValidator(document: JsonObject, name: string) {
  // Compile shared components once. Each example runs only once, so avoid optimizing generated code.
  const ajv = new Ajv2020({
    strict: false, allErrors: true, validateFormats: true, inlineRefs: false, code: { optimize: false },
  });
  (addFormats as unknown as FormatsPlugin)(ajv);
  // OpenAPI annotations for unencoded binary bodies and masked credentials do not constrain JSON values.
  ajv.addFormat('binary', true);
  ajv.addFormat('password', true);
  const root = `https://gaia.example/openapi-tests/${name}`;
  ajv.addSchema(document, root);

  return (pointer: string, values: unknown[]) => {
    let validate;
    try {
      validate = ajv.getSchema(`${root}#${pointer}`);
    } catch (error) {
      throw new Error(`Cannot compile schema ${name}${pointer}`, { cause: error });
    }
    assert(validate, `Cannot compile schema ${name}${pointer}`);
    for (const value of values) {
      assert(
        validate(value),
        `${name}${pointer}: ${ajv.errorsText(validate.errors, { separator: '; ' })}\n${JSON.stringify(value)}`,
      );
    }
  };
}

function verifySchemaExamples(document: JsonObject, name: string): number {
  const check = createValidator(document, name);
  const failures: string[] = [];
  const validate = (pointer: string, values: unknown[]) => {
    try {
      check(pointer, values);
    } catch (error) {
      failures.push(
        error instanceof Error
          ? `${error.message}${error.cause instanceof Error ? `: ${error.cause.message}` : ''}`
          : String(error),
      );
    }
  };
  let schemaCount = 0;
  const visitSchema = (schema: unknown, pointer: string): void => {
    if (typeof schema === 'boolean') {
      validate(pointer, []);
      schemaCount++;
      return;
    }
    const node = object(schema);
    assert(node, `${name}${pointer} must be a JSON Schema`);
    assert(!Object.hasOwn(node, 'example'), `${name}${pointer}: use the JSON Schema examples array`);
    validate(pointer, examples(node));
    schemaCount++;
    for (const keyword of ['properties', 'patternProperties', '$defs', 'dependentSchemas']) {
      for (const [key, child] of Object.entries(object(node[keyword]) ?? {}))
        visitSchema(child, `${pointer}/${keyword}/${pointerPart(key)}`);
    }
    for (const keyword of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) {
      const children = node[keyword];
      if (Array.isArray(children))
        children.forEach((child, index) => visitSchema(child, `${pointer}/${keyword}/${index}`));
    }
    for (const keyword of [
      'items',
      'not',
      'if',
      'then',
      'else',
      'contains',
      'additionalProperties',
      'unevaluatedProperties',
      'propertyNames',
    ]) {
      if (node[keyword] !== undefined) visitSchema(node[keyword], `${pointer}/${keyword}`);
    }
  };
  const visitDocument = (value: unknown, pointer: string): void => {
    const node = object(value);
    if (!node) {
      if (Array.isArray(value)) value.forEach((child, index) => visitDocument(child, `${pointer}/${index}`));
      return;
    }
    if (Object.hasOwn(node, 'schema')) {
      visitSchema(node.schema, `${pointer}/schema`);
      validate(`${pointer}/schema`, examples(node));
    }
    for (const [key, child] of Object.entries(node)) {
      if (!['schema', 'example', 'examples'].includes(key)) visitDocument(child, `${pointer}/${pointerPart(key)}`);
    }
  };
  for (const [key, schema] of Object.entries(object(object(document.components)?.schemas) ?? {}))
    visitSchema(schema, `/components/schemas/${pointerPart(key)}`);
  for (const [kind, components] of Object.entries(object(document.components) ?? {}))
    if (kind !== 'schemas') visitDocument(components, `/components/${pointerPart(kind)}`);
  visitDocument(document.paths, '/paths');
  assert.equal(failures.length, 0, failures.join('\n'));
  return schemaCount;
}

function schemaExamples(schema: unknown, document: JsonObject): unknown[] {
  const node = object(schema);
  if (!node) return [];
  if (typeof node.$ref !== 'string' || !node.$ref.startsWith('#/')) return examples(node);
  const target = node.$ref
    .slice(2)
    .split('/')
    .reduce<unknown>((value, part) => object(value)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], document);
  return [...examples(node), ...examples(object(target) ?? {})];
}

function requireContentExamples(container: unknown, location: string, failures: string[], document: JsonObject): void {
  for (const [mediaType, value] of Object.entries(object(object(container)?.content) ?? {})) {
    const media = object(value);
    assert(media, `${location} ${mediaType} must be inline`);
    assert(media.schema !== undefined, `${location} ${mediaType} needs a schema`);
    if (examples(media).length === 0 && schemaExamples(media.schema, document).length === 0)
      failures.push(`${location} ${mediaType} needs a realistic example`);
  }
}

describe('Generated HTTP contract examples', function () {
  it('matches the gateway request contract for shared and custom connections', () => {
    const document = createGatewayDocument('test');
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema(document, 'gateway');
    const validate = ajv.getSchema('gateway#/components/schemas/request');
    assert.ok(validate);
    const base = { owner: 'owner', connection: 'docs', endpoint: { type: 'http', url: 'https://docs.example/mcp' },
      operation: { method: 'list' } };
    const customRequest = { ...base, custom: true, enabledTools: ['search'] };
    const cookie = { ...base.endpoint, headers: { Cookie: 'fixture' } };
    for (const [input, valid] of [
      [customRequest, true],
      [{ ...base, custom: true }, false],
      [{ ...base, custom: false, endpoint: cookie }, true],
      [{ ...customRequest, endpoint: cookie }, false],
      [{ ...customRequest, endpoint: { ...base.endpoint, headers: { Authorization: 'Bearer fixture' } } }, true],
    ] as const) {
      assert.equal(validate(input), valid);
      assert.equal(gatewayRequest.safeParse(input).success, valid);
    }
  });

  this.timeout(30_000);
  for (const { name, create } of documents) {
    it(`${name}: compiles every emitted JSON Schema and validates every example as sent on the wire`, () => {
      // JSON serialization removes undefined optional properties exactly as the published artifact does.
      const document = JSON.parse(JSON.stringify(create())) as JsonObject;
      assert(verifySchemaExamples(document, name) > 0);
    });

    it(`${name}: supplies examples for every request and successful response body`, () => {
      const document = JSON.parse(JSON.stringify(create())) as JsonObject;
      const failures: string[] = [];
      for (const [path, item] of Object.entries(object(document.paths) ?? {})) {
        for (const [method, value] of Object.entries(object(item) ?? {})) {
          if (!methods.has(method)) continue;
          const operation = object(value);
          assert(operation);
          requireContentExamples(operation.requestBody, `${method.toUpperCase()} ${path} request`, failures, document);
          for (const [status, response] of Object.entries(object(operation.responses) ?? {})) {
            if (/^2\d\d$/.test(status))
              requireContentExamples(response, `${method.toUpperCase()} ${path} ${status}`, failures, document);
          }
        }
      }
      assert.deepEqual(failures, []);
    });

    it(`${name}: generates deterministic JSON and YAML with equivalent wire values`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'gaia-openapi-examples-'));
      try {
        writeOpenApiDocument(directory, name, create());
        const json = readFileSync(join(directory, `${name}.json`), 'utf8');
        const yaml = readFileSync(join(directory, `${name}.yaml`), 'utf8');
        assert.deepEqual(load(yaml), JSON.parse(json));
        writeOpenApiDocument(directory, name, create());
        assert.equal(readFileSync(join(directory, `${name}.json`), 'utf8'), json);
        assert.equal(readFileSync(join(directory, `${name}.yaml`), 'utf8'), yaml);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
});


describe('OpenAPI document output', () => {
  it('preserves named OpenAPI references in YAML without YAML anchors', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gaia-openapi-references-'));
    try {
      const document = createGaiaOpenApiDocument();
      const response = (path: string, status: string) => {
        const operation = document.paths?.[path]?.get;
        const result = operation?.responses?.[status];
        assert(result && !('$ref' in result));
        const schema = object(result.content?.['application/json']?.schema);
        assert(schema);
        return schema;
      };
      assert.deepEqual(response('/api/v1/admin/api-keys', '200').items,
        { $ref: '#/components/schemas/AccountApiKey' });
      assert.deepEqual(response('/api/v1/users/me/api-keys', '200').items,
        { $ref: '#/components/schemas/AccountApiKey' });
      assert.deepEqual(response('/api/v1/admin/api-keys', '400'),
        { $ref: '#/components/schemas/AccountHttpError' });
      assert.deepEqual(response('/api/v1/users/me/api-keys', '400'),
        { $ref: '#/components/schemas/AccountHttpError' });

      writeOpenApiDocument(directory, 'reference', document);
      const yaml = readFileSync(join(directory, 'reference.yaml'), 'utf8');
      assert.match(yaml, /\$ref:.*#\/components\/schemas\/AccountApiKey/);
      assert.doesNotMatch(yaml, /[&*]ref_\d+/);
      assert.deepEqual(load(yaml), JSON.parse(JSON.stringify(document)));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects filenames and traversal before writing output', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gaia-openapi-output-'));
    try {
      for (const name of ['../../escape', 'nested/file', 'nested\\file', '/absolute', 'openapi.json', '']) {
        assert.throws(() => writeOpenApiDocument(directory, name, {}), /Invalid OpenAPI output name/);
      }
      assert.deepEqual(readdirSync(directory), []);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
