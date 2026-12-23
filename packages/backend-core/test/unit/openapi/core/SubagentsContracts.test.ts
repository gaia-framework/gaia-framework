import 'reflect-metadata';
import { AgentTeamAppService } from '../../../../src/core/application/services/subagents/AgentTeamAppService.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import express from 'express';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { SubagentsController } from '../../../../src/core/infrastructure/api/v1/controllers/subagents/SubagentsController.js';
import { SubagentAppService, projectSubagent } from '../../../../src/core/application/services/subagents/SubagentAppService.js';
import { SubagentStateError, type Subagent } from '../../../../src/core/domain/models/subagents/Subagent.js';
import type { Run } from '../../../../src/core/domain/models/runs/Run.js';
import type { ContentItem } from '../../../../src/core/domain/models/messages/Message.js';
import { SpawnSubagentRequestSchema, SubagentRunRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/subagents/SubagentRequestSchemas.js';
import { subagentIds, subagentRunExample } from '../../../../src/core/infrastructure/api/v1/routers/subagents/openapi/SubagentSchemas.openapi.js';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { readSecurity, writeSecurity } from '../../../../src/shared/http/openapi/contractHelpers.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { SubagentsRouter } from '../../../../src/core/infrastructure/api/v1/routers/subagents/SubagentsRouter.js';
import { createErrorHandler } from '../../../../src/core/infrastructure/api/v1/middleware/errorMiddleware.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';

const time = new Date('2026-10-26T00:00:00.000Z');
const worker: Subagent = {
  id: subagentIds.worker, name: 'Specification reviewer', userId: 'owner-example', parentRunId: subagentIds.parent,
  parentConversationId: 'parent-conversation', rootRunId: subagentIds.parent, conversationId: subagentIds.conversation,
  configuration: { model: 'configured-model', instructions: 'Use the assigned context.', tools: [] },
  lifecycle: 'open', revision: 1, latestRunId: subagentIds.child, createdAt: time, updatedAt: time,
};
const run: Run = { ...subagentRunExample, status: 'queued', statusDetail: 'queued_subagent', engineType: 'native', createdAt: time, updatedAt: time };

describe('Subagent HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  const document = createGaiaOpenApiDocument();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'subagents');
  afterEach(() => sandbox.restore());

  function validateAt(pointer: string, body: unknown) {
    const validate = ajv.getSchema(`subagents#${pointer}`);
    assert(validate, pointer);
    assert(validate(body), `${pointer}: ${ajv.errorsText(validate.errors)}`);
  }
  function fixture() {
    const service = sandbox.createStubInstance(SubagentAppService);
    const teams = sinon.createStubInstance(AgentTeamAppService);
    teams.summary.resolves({});

    return { service, controller: new SubagentsController(service, teams) };
  }
  function request(options: Record<string, unknown> = {}) {
    return nodeMocksHttp.createRequest<AuthenticatedRequest>({ userId: 'owner-example',
      baseUrl: '/api/v1/subagents', params: { subagentId: subagentIds.worker }, ...options });
  }
  async function responseFor(action: Parameters<SubagentsController['handle']>[0], setup: ReturnType<typeof fixture>, req = request()) {
    const response = nodeMocksHttp.createResponse();
    await setup.controller.handle(action, req, response, error => { throw error; });
    return response;
  }
  function responseSchema(path: string, method: string, status: number, body: unknown) {
    const pointer = path.replaceAll('~', '~0').replaceAll('/', '~1');
    validateAt(`/paths/${pointer}/${method}/responses/${status}/content/application~1json/schema`, body);
  }

  it('composes all six operations, CSRF-protected writes and the delegated history filter', () => {
    const paths = document.paths!;
    for (const [path, methods] of [
      ['/api/v1/runs/{runId}/subagents', ['get', 'post']],
      ['/api/v1/subagents/{subagentId}', ['get']],
      ['/api/v1/subagents/{subagentId}/runs', ['get', 'post']],
      ['/api/v1/subagents/{subagentId}/close', ['post']],
    ] as const) for (const method of methods) {
      assert.deepEqual(paths[path]?.[method]?.security, method === 'get' ? readSecurity : writeSecurity);
    }
    const createRun = paths['/api/v1/runs']?.post;
    assert(createRun);
    assert(!createRun.parameters?.some(parameter => 'in' in parameter
      && parameter.in === 'header' && parameter.name.toLowerCase() === 'x-gaia-capabilities'));

    assert(JSON.stringify(paths['/api/v1/runs']?.get?.parameters).includes('hasSubagents'));
  });

  it('matches normalized spawn and content request boundaries without altering runtime validators', () => {
    const spawn = ajv.getSchema('subagents#/paths/~1api~1v1~1runs~1{runId}~1subagents/post/requestBody/content/application~1json/schema');
    const follow = ajv.getSchema('subagents#/paths/~1api~1v1~1subagents~1{subagentId}~1runs/post/requestBody/content/application~1json/schema');
    assert(spawn && follow);
    for (const name of ['', ' ', '\t\n', 'Reviewer', ' Reviewer ', ' \nReviewer\t ', 'a'.repeat(80), ` ${'a'.repeat(80)} `,
      'a'.repeat(81), 'first\nsecond', 'first\u0000second', 'first\u2028second']) {
      const body = { name, task: 'Review' };
      assert.equal(spawn(body), SpawnSubagentRequestSchema.safeParse(body).success, JSON.stringify(body));
    }
    for (const body of [
      { name: 'Reviewer', task: ' Review ' }, { name: 'Reviewer', task: '' }, { name: 'Reviewer', task: 'Review', extra: true },
      { name: 'Reviewer', task: ` ${'x'.repeat(32_000)} ` },
    ]) assert.equal(spawn(body), SpawnSubagentRequestSchema.safeParse(body).success, JSON.stringify(body).slice(0, 100));
    for (const body of [
      { content: [{ type: 'text', text: 'Review' }] }, { parentRunId: subagentIds.parent, content: [{ type: 'image', mediaId: subagentIds.conversation }] },
      { content: [] }, { parentRunId: 'bad', content: [{ type: 'text', text: 'Review' }] },
      { content: [{ type: 'image', url: 'image', mediaId: subagentIds.conversation }] }, { content: [{ type: 'image' }] },
    ]) assert.equal(follow(body), SubagentRunRequestSchema.safeParse(body).success, JSON.stringify(body));
  });

  it('validates actual projected dates, omitted identities and detailed report serialization', async () => {
    const setup = fixture();
    setup.service.get.resolves({ ...projectSubagent(worker, { latestRun: run }), reports: [{ id: 'report', subagentId: worker.id,
      childRunId: run.id, parentRunId: worker.parentRunId, sequence: 1, message: 'Review completed.', createdAt: time }], assignment: 'Review' });
    const response = await responseFor('get', setup);
    const body = response._getJSONData();
    responseSchema('/api/v1/subagents/{subagentId}', 'get', 200, body);
    assert.equal(body.createdAt, time.toISOString());
    assert.equal(body.reports[0].createdAt, time.toISOString());
    assert.equal(body.latestRunStatusDetail, 'queued_subagent');
    for (const field of ['currentRunId', 'assistantId', 'closedAt', 'userId', 'configuration']) assert(!(field in body), field);
  });

  it('distinguishes persisted ordinary Run null lineage from omitted worker identities', () => {
    for (const lineage of [{}, { subagentId: null, parentRunId: null, rootRunId: null },
      { subagentId: worker.id, parentRunId: worker.parentRunId, rootRunId: worker.rootRunId }]) {
      responseSchema('/api/v1/runs/{runId}', 'get', 200, {
        ...subagentRunExample, subagentId: undefined, parentRunId: undefined, rootRunId: undefined, ...lineage,
      });
    }
    const validate = ajv.getSchema('subagents#/components/schemas/CoreSubagent');
    assert(validate);
    const projected = JSON.parse(JSON.stringify(projectSubagent(worker)));
    assert(validate(projected));
    assert(!validate({ ...projected, currentRunId: null }));
  });

  it('preserves 201, Location and idempotent admission arguments for spawn and follow-up', async () => {
    const setup = fixture();
    setup.service.spawn.resolves(projectSubagent(worker));
    setup.service.createRun.resolves(run);
    const spawn = await responseFor('spawn', setup, request({ baseUrl: '/api/v1/runs', params: { runId: subagentIds.parent },
      headers: { 'Idempotency-Key': '  admission-key  ' }, body: { name: ' Reviewer ', task: ' Review ' } }));
    assert.equal(spawn.statusCode, 201);
    assert.equal(spawn.getHeader('Location'), `/api/v1/subagents/${worker.id}`);
    responseSchema('/api/v1/runs/{runId}/subagents', 'post', 201, spawn._getJSONData());
    sinon.assert.calledOnceWithExactly(setup.service.spawn, 'owner-example', subagentIds.parent, { name: 'Reviewer', task: 'Review' }, 'admission-key');
    const content: ContentItem[] = [{ type: 'text', text: 'Continue' }];
    const follow = await responseFor('createRun', setup, request({ headers: { 'Idempotency-Key': 'follow-key' }, body: { parentRunId: subagentIds.parent, content } }));
    assert.equal(follow.statusCode, 201);
    assert.equal(follow.getHeader('Location'), `/api/v1/runs/${run.id}`);
    responseSchema('/api/v1/subagents/{subagentId}/runs', 'post', 201, follow._getJSONData());
    sinon.assert.calledOnceWithExactly(setup.service.createRun, 'owner-example', worker.id, content, 'follow-key', subagentIds.parent);
  });

  it('serializes worker/Run pages and both immediate and settling closure outcomes', async () => {
    const setup = fixture();
    setup.service.list.resolves({ subagents: [projectSubagent(worker)], nextCursor: undefined });
    setup.service.listRuns.resolves({ runs: [run], nextCursor: run.id });
    const list = await responseFor('list', setup, request({ params: { runId: subagentIds.parent }, query: { limit: '1' } }));
    responseSchema('/api/v1/runs/{runId}/subagents', 'get', 200, list._getJSONData());
    assert(!('nextCursor' in list._getJSONData()));
    const runs = await responseFor('listRuns', setup);
    responseSchema('/api/v1/subagents/{subagentId}/runs', 'get', 200, runs._getJSONData());
    for (const state of ['closing', 'closed'] as const) {
      setup.service.close.resolves(projectSubagent({ ...worker, lifecycle: state, ...(state === 'closed' ? { closedAt: time } : {}) }));
      const closed = await responseFor('close', setup);
      assert.equal(closed.statusCode, state === 'closed' ? 200 : 202);
      responseSchema('/api/v1/subagents/{subagentId}/close', 'post', closed.statusCode, closed._getJSONData());
    }
  });

  it('maps missing authority, invalid mutation and state conflicts to documented failures', async () => {
    const setup = fixture();
    const cases = [
      { req: request({ userId: undefined }), error: undefined, status: 401 },
      { req: request({ params: { subagentId: 'bad' } }), error: undefined, status: 400 },
      { req: request(), error: new SubagentStateError('not_found'), status: 404 },
      { req: request(), error: new SubagentStateError('idempotency_conflict'), status: 409 },
    ];
    for (const fixture of cases) {
      setup.service.createRun.reset();
      if (fixture.error) setup.service.createRun.rejects(fixture.error);
      const req = request({ ...fixture.req, body: { content: [{ type: 'text', text: 'Continue' }] }, headers: { 'Idempotency-Key': 'key' } });
      let failure: unknown;
      await setup.controller.handle('createRun', req, nodeMocksHttp.createResponse(), error => { failure = error; });
      assert(failure instanceof AppError);
      assert.equal(failure.statusCode, fixture.status);
      responseSchema('/api/v1/subagents/{subagentId}/runs', 'post', fixture.status, JSON.parse(JSON.stringify(failure)));
    }
    let missingKey: unknown;
    await setup.controller.handle('createRun', request({ body: { content: [{ type: 'text', text: 'Continue' }] } }), nodeMocksHttp.createResponse(), error => { missingKey = error; });
    assert(missingKey instanceof AppError && missingKey.statusCode === 400);
  });

  it('validates real loopback router serialization and the installed error translator', async () => {
    const setup = fixture();
    setup.service.get.resolves({ ...projectSubagent(worker), reports: [] });
    setup.service.createRun.resolves(run);
    const app = express();
    app.use(express.json());
    app.use((req: AuthenticatedRequest, _res, next) => { if (req.get('X-Fixture-Owner')) req.userId = 'owner-example'; next(); });
    app.use('/api/v1/subagents', new SubagentsRouter(setup.controller).router);
    app.use(createErrorHandler(sandbox.createStubInstance(WinstonLoggerService)));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api/v1/subagents`;
    try {
      for (const headers of [{}, { 'X-Fixture-Owner': 'present' }]) {
        const response = await fetch(`${base}/${worker.id}`, { headers, signal: AbortSignal.timeout(5_000) });
        const expected = 'X-Fixture-Owner' in headers ? 200 : 401;
        assert.equal(response.status, expected);
        responseSchema('/api/v1/subagents/{subagentId}', 'get', expected, await response.json());
      }
      const headers = { 'X-Fixture-Owner': 'present', 'Content-Type': 'application/json', 'Idempotency-Key': 'loopback-admission' };
      const admitted = await fetch(`${base}/${worker.id}/runs`, { method: 'POST', headers,
        body: JSON.stringify({ content: [{ type: 'text', text: 'Continue' }] }), signal: AbortSignal.timeout(5_000) });
      assert.equal(admitted.status, 201);
      assert.equal(admitted.headers.get('Location'), `/api/v1/runs/${run.id}`);
      responseSchema('/api/v1/subagents/{subagentId}/runs', 'post', 201, await admitted.json());
      setup.service.createRun.rejects(new SubagentStateError('idempotency_conflict'));
      const conflict = await fetch(`${base}/${worker.id}/runs`, { method: 'POST', headers,
        body: JSON.stringify({ content: [{ type: 'text', text: 'Different request' }] }), signal: AbortSignal.timeout(5_000) });
      assert.equal(conflict.status, 409);
      responseSchema('/api/v1/subagents/{subagentId}/runs', 'post', 409, await conflict.json());
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
