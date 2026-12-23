import 'reflect-metadata';
import { AgentTeamAppService } from '../../../../src/core/application/services/subagents/AgentTeamAppService.js';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import { SubagentAppService } from '../../../../src/core/application/services/subagents/SubagentAppService.js';
import { SubagentsController } from '../../../../src/core/infrastructure/api/v1/controllers/subagents/SubagentsController.js';
import {
  SpawnSubagentRequestSchema,
  SubagentIdempotencyKeySchema,
  SubagentListRequestSchema,
  SubagentRunRequestSchema,
} from '../../../../src/core/infrastructure/api/v1/requests/subagents/SubagentRequestSchemas.js';
import { subagentIds } from '../../../../src/core/infrastructure/api/v1/routers/subagents/openapi/SubagentSchemas.openapi.js';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';

describe('Subagent request contract boundaries', () => {
  const document = createGaiaOpenApiDocument();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'subagent-boundaries');
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function schema(pointer: string) {
    const validate = ajv.getSchema(`subagent-boundaries#${pointer}`);
    assert(validate, pointer);
    return validate;
  }

  const spawnSchema = schema('/paths/~1api~1v1~1runs~1{runId}~1subagents/post/requestBody/content/application~1json/schema');
  const followSchema = schema('/paths/~1api~1v1~1subagents~1{subagentId}~1runs/post/requestBody/content/application~1json/schema');

  it('reuses the ordinary Run response for both child Run serialization sites', () => {
    const ordinary = document.paths!['/api/v1/runs/{runId}']!.get!.responses!['200'];
    const follow = document.paths!['/api/v1/subagents/{subagentId}/runs']!.post!.responses!['201'];
    const page = document.paths!['/api/v1/subagents/{subagentId}/runs']!.get!.responses!['200'];
    assert('content' in ordinary && 'content' in follow && 'content' in page);
    const runSchema = ordinary.content!['application/json']!.schema;
    assert.deepEqual(follow.content!['application/json']!.schema, runSchema);
    const pageSchema = page.content!['application/json']!.schema as { properties?: { runs?: { items?: unknown } } };
    assert.deepEqual(pageSchema.properties?.runs?.items, runSchema);
  });

  it('documents both pagination limits and keeps opaque UUID cursors unchanged', async () => {
    for (const path of ['/api/v1/runs/{runId}/subagents', '/api/v1/subagents/{subagentId}/runs']) {
      const parameters = document.paths![path]!.get!.parameters!;
      const limit = parameters.find(parameter => 'name' in parameter && parameter.name === 'limit');
      const cursor = parameters.find(parameter => 'name' in parameter && parameter.name === 'cursor');
      assert(limit && 'schema' in limit && cursor && 'schema' in cursor);
      const validateLimit = ajv.compile(limit.schema!);
      for (const value of [1, 50, 100, 0, 101, 1.5]) {
        assert.equal(validateLimit(value), SubagentListRequestSchema.safeParse({ limit: String(value) }).success);
      }
      const validateCursor = ajv.compile(cursor.schema!);
      for (const value of ['', subagentIds.child, 'x'.repeat(256), 'x'.repeat(257)]) {
        assert.equal(validateCursor(value), SubagentListRequestSchema.safeParse({ cursor: value }).success);
      }
    }

    const service = sandbox.createStubInstance(SubagentAppService);
    service.list.resolves({ subagents: [], nextCursor: undefined });
    service.listRuns.resolves({ runs: [], nextCursor: undefined });
    const teams = sinon.createStubInstance(AgentTeamAppService);
    teams.summary.resolves({});

    const controller = new SubagentsController(service, teams);
    for (const action of ['list', 'listRuns'] as const) {
      const req = nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId: 'owner',
        params: action === 'list' ? { runId: subagentIds.parent } : { subagentId: subagentIds.worker },
        query: { cursor: subagentIds.child } });
      await controller.handle(action, req, nodeMocksHttp.createResponse(), error => { throw error; });
      sinon.assert.calledOnceWithExactly(service[action], 'owner', action === 'list' ? subagentIds.parent : subagentIds.worker, 50, subagentIds.child);
    }
  });

  it('rejects malformed pagination before calling either application operation', async () => {
    const service = sandbox.createStubInstance(SubagentAppService);
    const teams = sinon.createStubInstance(AgentTeamAppService);
    teams.summary.resolves({});

    const controller = new SubagentsController(service, teams);
    for (const action of ['list', 'listRuns'] as const) {
      for (const query of [{ limit: '0' }, { limit: '101' }, { limit: '1.5' }, { limit: 'bad' }, { cursor: '' }, { cursor: 'x'.repeat(257) }]) {
        let failure: unknown;
        await controller.handle(action, nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId: 'owner',
          params: { subagentId: subagentIds.worker }, query }), nodeMocksHttp.createResponse(), error => { failure = error; });
        assert(failure instanceof AppError && failure.statusCode === 400 && failure.code === 'invalid_subagent_request');
      }
      sinon.assert.notCalled(service[action]);
    }
  });

  it('describes normalized idempotency keys without imposing raw padded lengths', () => {
    for (const pointer of [
      '/paths/~1api~1v1~1runs~1{runId}~1subagents/post/parameters/0/schema',
      '/paths/~1api~1v1~1subagents~1{subagentId}~1runs/post/parameters/0/schema',
    ]) {
      const validate = schema(pointer);
      for (const value of ['', ' \t ', 'key', ` ${'x'.repeat(200)} `, 'x'.repeat(201)]) {
        assert.equal(validate(value), SubagentIdempotencyKeySchema.safeParse(value).success);
      }
      for (const value of ['😀'.repeat(200), '😀'.repeat(201)]) {
        assert.equal(validate(value), SubagentIdempotencyKeySchema.safeParse(value).success);
      }
      assert(SubagentIdempotencyKeySchema.safeParse('😀'.repeat(200)).success);
      assert(!SubagentIdempotencyKeySchema.safeParse('😀'.repeat(201)).success);
      const metadata = validate.schema as { description?: string };
      assert.match(metadata.description!, /200 Unicode code points/);
      assert.match(metadata.description!, /Unicode code points/);
    }
  });

  it('distinguishes the refined UTF-16 name bound from the Zod code-point task bound', () => {
    for (const [name, task, accepted] of [
      ['😀'.repeat(40), 'Review', true], ['😀'.repeat(41), 'Review', false],
      ['Reviewer', '😀'.repeat(32_000), true], ['Reviewer', '😀'.repeat(32_001), false],
      ['\ufeff Reviewer \ufeff', ' \nReview\t ', true],
    ] as const) {
      assert.equal(SpawnSubagentRequestSchema.safeParse({ name, task }).success, accepted);
    }
    const emitted = spawnSchema.schema as { properties: Record<string, { description?: string }> };
    assert.match(emitted.properties.name!.description!, /80 UTF-16 code units/);
    assert.match(emitted.properties.task!.description!, /32000 Unicode code points/);
    assert.equal(spawnSchema({ name: '\ufeff Reviewer \ufeff', task: ' \nReview\t ' }), true);
  });

  it('matches media alternatives and both ends of the follow-up content count', () => {
    for (const type of ['image', 'audio', 'video', 'document']) {
      for (const media of [
        { type, url: 'fixture-media' }, { type, mediaId: subagentIds.conversation },
        { type, url: '', mediaId: subagentIds.conversation }, { type, url: '' }, { type },
        { type, url: 'fixture-media', mediaId: subagentIds.conversation }, { type, mediaId: 'bad' },
      ]) {
        const body = { content: [media] };
        assert.equal(followSchema(body), SubagentRunRequestSchema.safeParse(body).success, JSON.stringify(body));
      }
    }
    for (const length of [0, 1, 32, 33]) {
      const body = { parentRunId: subagentIds.parent, content: Array.from({ length }, () => ({ type: 'text', text: 'Continue' })) };
      assert.equal(followSchema(body), SubagentRunRequestSchema.safeParse(body).success, String(length));
    }
  });
});
