import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import type { z } from 'zod';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { AppleCallbackRequestSchema } from '../../../../src/modules/auth/infrastructure/api/v1/requests/AppleCallbackRequestSchema.js';
import { CreateUserRequestSchema } from '../../../../src/modules/admin/infrastructure/api/v1/requests/CreateUserRequestSchema.js';
import { CreateAssistantRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/assistants/CreateAssistantRequestSchema.js';
import { UpdateAssistantRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/assistants/UpdateAssistantRequestSchema.js';
import { CreateProjectSchema, UpdateProjectSchema } from '../../../../src/core/infrastructure/api/v1/requests/projects/ProjectRequestSchemas.js';
import { CreateRunRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/runs/CreateRunRequestSchema.js';
import { CreateMemoryRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/memories/CreateMemoryRequestSchema.js';
import { ListMemoriesRequestSchema, UpdateMemoryRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/memories/UpdateMemoryRequestSchema.js';

describe('HTTP request refinements survive schema generation', () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(createGaiaOpenApiDocument(), 'refinements');

  function compare(path: string, method: string, runtime: z.ZodType, samples: unknown[], mime = 'application/json') {
    const pointer = `/api/v1${path}`.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(`refinements#/paths/${pointer}/${method}/requestBody/content/${mime.replaceAll('/', '~1')}/schema`);
    assert(validate);
    for (const sample of samples) {
      assert.equal(validate(sample), runtime.safeParse(sample).success, `${path}: ${JSON.stringify(sample)}`);
    }
  }

  it('requires a nonempty Apple authorization code or provider error', () => {
    compare('/auth/apple/callback', 'post', AppleCallbackRequestSchema, [
      {}, { state: 'synthetic-state' }, { error: '' }, { code: '' },
      { code: 'synthetic-code' }, { error: 'user_cancelled_authorize' }, { code: 'synthetic-code', error: '' },
    ], 'application/x-www-form-urlencoded');
  });

  it('validates project names after trimming on creation and update', () => {
    const names = ['', ' \t\n', 'Aurora', '  Aurora  ', 'A B', 'x'.repeat(121),
      '  ' + 'x'.repeat(120) + '  ', '😀'.repeat(120), '😀'.repeat(121)];
    compare('/projects', 'post', CreateProjectSchema, names.map(name => ({ name })));
    compare('/projects/{id}', 'patch', UpdateProjectSchema, names.map(name => ({ expectedRevision: 1, name })));
  });

  it('requires a revision and a supported change for project updates', () => {
    compare('/projects/{id}', 'patch', UpdateProjectSchema, [
      {}, { expectedRevision: 1 }, { pinned: false }, { instructions: '' }, { expectedRevision: 1, unknown: true },
      { expectedRevision: 1, name: 'Aurora' }, { expectedRevision: 1, pinned: false },
      { expectedRevision: 1, instructions: '' }, { expectedRevision: 1, defaultAssistantId: null },
      { expectedRevision: 1, defaultAssistantId: 'f1ec64de-7389-41e2-b64d-ddeeccf8141d' },
    ]);
  });

  it('allows service purpose only on a service account', () => {
    const base = { name: 'Synthetic user', role: 'user', provider: 'email' };
    compare('/admin/users', 'post', CreateUserRequestSchema, [
      { ...base, type: 'user' }, { ...base, type: 'user', servicePurpose: 'general' },
      { ...base, type: 'service' }, { ...base, type: 'service', servicePurpose: 'general' },
    ]);
  });

  for (const fixture of [
    { path: '/memories', method: 'post', schema: CreateMemoryRequestSchema },
    { path: '/memories/{memoryId}', method: 'patch', schema: UpdateMemoryRequestSchema },
  ]) {
    it(`describes trimmed text and control-character validation for ${fixture.method} ${fixture.path}`, () => {
      compare(fixture.path, fixture.method, fixture.schema,
        ['', ' \t\n', 'plain text', 'line one\nline two', '\u0000bad', 'bad\u0007text',
          'x'.repeat(4096), ' '.repeat(50) + 'x'.repeat(4096) + ' '.repeat(50), 'x'.repeat(4097),
          '\vtrimmed\f', 'interior\vcontrol'].map(memory => ({ memory })));
    });
  }

  it('describes empty and padded memory search queries without rejecting valid normalization', () => {
    const validate = ajv.getSchema('refinements#/paths/~1api~1v1~1memories/get/parameters/0/schema');
    assert(validate);
    for (const query of ['', ' \t\n', 'search', '\u0000bad', 'x'.repeat(513), ` ${'x'.repeat(512)} `]) {
      assert.equal(validate(query), ListMemoriesRequestSchema.shape.query.safeParse(query).success, JSON.stringify(query));
    }
  });

  for (const fixture of [
    { path: '/assistants', method: 'post', schema: CreateAssistantRequestSchema,
      base: { name: 'Synthetic assistant', description: 'Contract fixture', model: 'synthetic-model', instructions: 'Be concise.' } },
    { path: '/assistants/{assistantId}', method: 'patch', schema: UpdateAssistantRequestSchema, base: {} },
    { path: '/runs', method: 'post', schema: CreateRunRequestSchema,
      base: { conversationId: 'synthetic-conversation', content: [{ type: 'text', text: 'Hello' }] } },
  ]) {
    it(`rejects blank tool names for ${fixture.method} ${fixture.path}`, () => {
      compare(fixture.path, fixture.method, fixture.schema,
        ['', ' ', '\t\n', '\u00a0', 'lookup', ' lookup '].map(name => ({ ...fixture.base, tools: [{ name }] })));
    });
  }
});
