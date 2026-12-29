import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import express from 'express';
import type { Request } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import type { Knex } from 'knex';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { WorkspacesRouter } from '../../../../src/modules/workspaces/infrastructure/api/WorkspacesRouter.js';
import { WorkspacesController } from '../../../../src/modules/workspaces/infrastructure/api/WorkspacesController.js';
import { WorkspaceLifecycleController } from '../../../../src/modules/workspaces/infrastructure/api/WorkspaceLifecycleController.js';
import { WorkspaceGuiController } from '../../../../src/modules/workspaces/infrastructure/api/desktop/WorkspaceGuiController.js';
import { workspaceGuiInputRequestSchema, workspaceGuiResultRequestSchema } from '../../../../src/modules/workspaces/infrastructure/api/requests/WorkspaceGuiRequestSchemas.js';
import { WorkspaceRunAppServiceImpl } from '../../../../src/modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { KnexWorkspaceRunDao } from '../../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js';
import { AuthMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { WorkspaceRenewalAuthenticationError } from '../../../../src/modules/workspaces/domain/errors/WorkspaceRenewalAuthenticationError.js';
import { WorkspaceGitCredentialError } from '../../../../src/modules/workspaces/application/services/WorkspaceGitCredentialAppService.js';
import { WorkspaceGitCommitPolicyError } from '../../../../src/modules/workspaces/application/services/WorkspaceGitCommitPolicyAppService.js';
import { workspacesHttpContract } from '../../../../src/modules/workspaces/infrastructure/api/openapi/WorkspacesRouter.openapi.js';

import { WorkspaceArtifactAppServiceImpl } from '../../../../src/modules/workspaces/application/services/WorkspaceArtifactAppServiceImpl.js';
import { WorkspaceRunRepositoryImpl } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

const document = createDocument({ openapi: '3.1.1', info: { title: 'Workspaces', version: 'test' }, paths: workspacesHttpContract.paths });
const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv);
const root = 'https://gaia.example/workspace-contract';
ajv.addSchema(document, root);
function validator(path: string, suffix: string) {
  const escaped = path.replace(/~/g, '~0').replace(/\//g, '~1');
  const validate = ajv.getSchema(`${root}#/paths/${escaped}/${suffix}`);
  assert.ok(validate, `${path}/${suffix} schema exists`);
  return validate;
}
function assertResponse(path: string, method: string, response: { status: number; body: unknown }) {
  const validate = validator(path, `${method}/responses/${response.status}/content/application~1json/schema`);
  assert.equal(validate(response.body), true, ajv.errorsText(validate.errors));
}

const at = new Date('2026-10-23T12:00:00.000Z');
const workspaceId = '00000000-0000-4000-8000-000000000001';
const artifact = {
  mediaId: 'media-1', path: 'artifacts/report.txt', fileName: 'report.txt', mimeType: 'text/plain', fileSize: 5,
  contentHash: createHash('sha256').update('hello').digest('hex'), publishedAt: at, lastPublishedForRunId: 'parent-1',
};

describe('Workspace contracts match real HTTP outputs', () => {

  const sandbox = sinon.createSandbox();
  let service: sinon.SinonStubbedInstance<WorkspaceRunAppServiceImpl>;
  beforeEach(() => { service = sandbox.createStubInstance(WorkspaceRunAppServiceImpl); });
  afterEach(() => sandbox.restore());

  it('preserves published desktop inputs and recovery forms alongside ordered drags and optional admission recovery', () => {
    const prefix = '/runs/{runId}/gui/input', schemaPath = 'post/requestBody/content/application~1json/schema';
    const inputDoc = validator(prefix, schemaPath), recoveryDoc = validator(prefix + '/result', schemaPath);
    const view = { viewId: '10000000-0000-4000-8000-000000000001', generation: 1, parentRunId: 'run' };
    const operation = { ...view, operationId: '20000000-0000-4000-8000-000000000002' };
    const point = { x: 10, y: 20 }, path = [point, point];
    const drag = (payload: unknown) => ({ action: 'gui_drag', payload });
    const inputs = [
      { action: 'gui_click', payload: { ...point, button: 1 } }, { action: 'gui_double_click', payload: point },
      { action: 'gui_move', payload: point }, drag({ path }), { action: 'gui_type', payload: { text: 'review' } },
      { action: 'gui_scroll', payload: { ...point, scroll_x: 0, scroll_y: 1 } },
      { action: 'gui_keypress', payload: { keys: ['Return'] } }, drag({ path, interactive: true }),
      drag({ path, interactive: true, buttonEdges: [] }), drag({ path, interactive: true, buttonEdges: [point] }),
    ];
    const invalid = [drag({}), drag({ path: [point] }), drag({ path, interactive: false }), drag({ path, buttonEdges: [] }),
      drag({ path: [...path, point], interactive: true, buttonEdges: [] }), drag({ path, extra: 1 })];
    const checkRecovery = (body: object, expected: boolean) => {
      assert.equal(workspaceGuiResultRequestSchema.safeParse(body).success, expected, JSON.stringify(body));
      assert.equal(recoveryDoc(body), expected, JSON.stringify(body));
    };
    for (const [actions, valid] of [[inputs, true], [invalid, false]] as const) {
      for (const input of actions) {
        const send = { ...operation, expectedRevision: 1, input };
        assert.equal(workspaceGuiInputRequestSchema.safeParse(send).success, valid);
        assert.equal(inputDoc(send), valid, JSON.stringify(input));
        for (const flags of [{}, { admissionRevision: 2 }, { cancelIfUndelivered: true },
          { admissionRevision: 2, cancelIfUndelivered: true }]) {
          checkRecovery({ ...operation, source: 'operation', epoch: 1, input, ...flags }, valid);
        }
      }
    }
    const pending = { ...view, source: 'pending', expectedRevision: 1 };
    checkRecovery(pending, true);
    checkRecovery({ ...pending, cancelIfUndelivered: true }, true);
    checkRecovery({ ...pending, cancelIfUndelivered: false }, false);
    checkRecovery({ ...pending, admissionRevision: 2 }, false);
    const recover = { ...operation, source: 'operation', epoch: 1, input: inputs[0] };
    for (const flags of [{ admissionRevision: 0 }, { cancelIfUndelivered: false }, { extra: true }]) {
      checkRecovery({ ...recover, ...flags }, false);
    }
  });

  function app(workspaces = new WorkspacesController(unused(), unused(), unused(), unused(), unused()), authenticated = true) {
    const router = new WorkspacesRouter(workspaces, new WorkspaceLifecycleController(service), {
      authenticateHumanSession: (_req, res) => { res.sendStatus(403); },
      authenticate: async (req, _res, next) => {
        if (authenticated) (req as Request & { userId?: string }).userId = 'owner';
        next();
      },
    }, sandbox.createStubInstance(WorkspaceGuiController));
    return express().use(express.json(), router.router);
  }

  it('publishes the same remote Git phase, branch and binding rules the HTTP controller enforces', async () => {
    const path = '/github/isolated-remote';
    const validate = validator(path, 'post/requestBody/content/application~1json/schema');
    const authorize = sandbox.stub().resolves({});
    const api = app(new WorkspacesController({ authorizeIsolatedRemote: authorize } as never,
      { error: sandbox.stub() } as never, unused(), unused(), unused()));
    const intent = { repoUrl: 'https://github.com/example/project', branch: 'feature/review' };
    const base = { runId: workspaceId, commandId: 'b'.repeat(64), intent, action: 'git_fetch', phase: 'read' };
    const binding = { parentRunId: 'parent', generation: 2 };

    const accepted = [base, { ...base, ...binding }, { ...base, ...binding, phase: 'deliver' },
      { ...base, ...binding, action: 'git_push', phase: 'write' }];
    const rejected = [
      { ...base, parentRunId: 'parent' }, { ...base, generation: 2 }, { ...base, phase: 'deliver' },
      { ...base, action: 'git_push', phase: 'write' }, { ...base, ...binding, phase: 'write' },
      ...['a..b', 'a//b', 'a/.b', 'refs.lock/x', 'refs.lock', 'a/b.', 'a/'].map(branch => ({
        ...base, intent: { ...intent, branch },
      })),
    ];

    for (const input of accepted) {
      assert.equal(validate(input), true, JSON.stringify(validate.errors));
      await request(api).post(path).set('Authorization', 'Bearer synthetic-runner').send(input).expect(200);
    }
    for (const input of rejected) {
      assert.equal(validate(input), false, JSON.stringify(input));
      const response = await request(api).post(path).set('Authorization', 'Bearer synthetic-runner').send(input).expect(400);
      assertResponse(path, 'post', response);
    }
    assert.equal(authorize.callCount, accepted.length);
    authorize.rejects(new WorkspaceGitCredentialError(401, 'credential_expired', 'private credential detail'));
    const refused = await request(api).post(path).set('Authorization', 'Bearer expired-runner').send(base).expect(401);
    assertResponse(path, 'post', refused);
    assert.equal(refused.body.code, 'remote_git_unavailable');
  });

  async function persistedWorkspace(parentRunId: string | null = 'parent-1') {
    const first = sandbox.stub().resolves({
      id: workspaceId, userId: 'owner', conversationId: 'conversation-1', parentRunId,
      status: 'retained', runnerImage: 'executor:example', runnerProvider: 'docker', runnerId: null,
      durable: true, generation: 2, storageId: 'workspace-volume', stateStorageId: 'state-volume',
      gui: false, vncHostPort: null, lastError: null, createdAt: at, lastActivityAt: at,
      startedAt: null, finishedAt: at, expiresAt: null, maxDurationMs: null, idleTimeoutMs: null,
      outputs: JSON.stringify({ artifacts: [artifact] }), metadata: null,
      renewalTokenHash: 'private-hash', lifecycleLeaseOwner: 'private-owner', lifecycleLeaseExpiresAt: at,
    });
    const where = sandbox.stub().returns({ first });
    const knex = sandbox.stub().returns({ where }) as unknown as Knex;
    return new KnexWorkspaceRunDao(knex, unused()).findById(workspaceId);
  }

  it('serializes persisted nullable fields, omitted dates and publication provenance in inspect and paginated list', async () => {
    const run = await persistedWorkspace();
    assert.ok(run);
    service.inspectOwnedRun.resolves(run);
    service.listRetainedRunsPage.resolves({ workspaces: [run], nextCursor: workspaceId });
    const api = app();
    const inspected = await request(api).get(`/runs/${workspaceId}`).expect(200);
    assertResponse('/runs/{runId}', 'get', inspected);
    assert.equal(inspected.body.runnerId, null);
    assert.equal(inspected.body.metadata, null);
    assert.equal(inspected.body.createdAt, at.toISOString());
    assert.equal(inspected.body.outputs.artifacts[0].lastPublishedForRunId, 'parent-1');
    for (const omitted of ['startedAt', 'expiresAt', 'renewalTokenHash', 'lifecycleLeaseOwner', 'lifecycleLeaseExpiresAt']) {
      assert.equal(omitted in inspected.body, false, `${omitted} must be omitted`);
    }
    const listed = await request(api).get('/runs').query({ cursor: workspaceId, limit: '025' }).expect(200);
    assertResponse('/runs', 'get', listed);
    sinon.assert.calledOnceWithExactly(service.listRetainedRunsPage, 'owner', { cursor: workspaceId, limit: 25, runnerProviders: ['docker'] });
    assert.equal(listed.body.nextCursor, workspaceId);
  });

  it('returns a final page without a nextCursor', async () => {
    service.listRetainedRunsPage.resolves({ workspaces: [], nextCursor: undefined });
    const response = await request(app()).get('/runs').expect(200);
    assertResponse('/runs', 'get', response);
    assert.equal('nextCursor' in response.body, false);
    sinon.assert.calledOnceWithExactly(service.listRetainedRunsPage, 'owner', { cursor: undefined, limit: 50, runnerProviders: ['docker'] });
  });

  it('negotiates pooled owner reads without changing the legacy list or disclosing other workspaces', async () => {
    const run = await persistedWorkspace();
    assert.ok(run);
    const pooled = { ...run, runnerProvider: 'kubernetes' as const };
    service.inspectOwnedRun.withArgs(workspaceId, 'owner').resolves(pooled);
    service.listRetainedRunsPage.resolves({ workspaces: [pooled] });
    const api = app();
    const mediaType = 'application/vnd.gaia.workspace.v2+json';
    for (const accept of ['*/*', 'application/json', `application/json;q=0.9, ${mediaType};q=0.2`, `${mediaType};q=0, */*;q=1`]) {
      const legacy = await request(api).get('/runs').set('Accept', accept).expect(200);
      assert.deepEqual(legacy.body.workspaces, []);
      assertResponse('/runs', 'get', legacy);
      await request(api).get(`/runs/${workspaceId}`).set('Accept', accept).expect(404);
    }
    const current = await request(api).get('/runs').set('Accept', mediaType).expect(200);
    assert.equal(current.type, mediaType);
    assert.match(current.headers.vary, /Accept/);
    assert.equal(current.body.workspaces[0].runnerProvider, 'kubernetes');
    const schema = `get/responses/200/content/${mediaType.replace('/', '~1')}/schema`;
    assert.ok(validator('/runs', schema)(current.body));
    const inspected = await request(api).get(`/runs/${workspaceId}`).set('Accept', mediaType).expect(200);
    assert.ok(validator('/runs/{runId}', schema)(inspected.body));
    await request(api).get('/runs/foreign').set('Accept', mediaType).expect(404);
    await request(api).get('/runs').set('Accept', `${mediaType};q=0`).expect(406);
    await request(api).get('/runs').set('Accept', `${mediaType};q=0, application/json;q=0`).expect(406);
  });

  it('documents the code-only lifecycle errors', async () => {
    const api = app();
    for (const query of [{ limit: '101' }, { limit: '1e2' }, { cursor: 'invalid' }]) {
      const response = await request(api).get('/runs').query(query).expect(400);
      assertResponse('/runs', 'get', response);
    }
    const anonymous = await request(app(undefined, false)).get('/runs').expect(401);
    assertResponse('/runs', 'get', anonymous);
    service.inspectOwnedRun.rejects(new Error('Other owner'));
    for (const method of ['get', 'delete'] as const) {
      const response = await request(api)[method](`/runs/${workspaceId}`).expect(404);
      assertResponse('/runs/{runId}', method, response);
    }
    sinon.assert.notCalled(service.deleteRetainedRun);
  });

  it('also accepts the real authentication middleware error-only response', async () => {
    const cookies = { access: () => undefined } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[7];
    const config = { getOptionalString: () => undefined } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[5];
    const auth = new AuthMiddlewareImpl(unused(), unused(), unused(), unused(), unused(), config, unused(), cookies, unused());
    const router = new WorkspacesRouter(new WorkspacesController(unused(), unused(), unused(), unused(), unused()),
      new WorkspaceLifecycleController(service), auth, sandbox.createStubInstance(WorkspaceGuiController));
    const api = express().use(router.router);
    for (const [method, path, contractPath] of [['get', '/runs', '/runs'], ['get', `/runs/${workspaceId}`, '/runs/{runId}'], ['delete', `/runs/${workspaceId}`, '/runs/{runId}']] as const) {
      const response = await request(api)[method](path).expect(401);
      assertResponse(contractPath, method, response);
      assert.equal(response.body.error, 'Unauthorized: Missing authentication');
    }
  });
  it('documents successful deletion without a body and storage conflicts with an error', async () => {
    const run = await persistedWorkspace();
    assert.ok(run);
    service.inspectOwnedRun.resolves(run);
    const api = app();
    service.deleteRetainedRun.rejects(new Error('Storage busy'));
    const conflict = await request(api).delete(`/runs/${workspaceId}`).expect(409);
    assertResponse('/runs/{runId}', 'delete', conflict);
    service.deleteRetainedRun.resolves();
    const deleted = await request(api).delete(`/runs/${workspaceId}`).expect(204);
    assert.equal(deleted.text, '');
    assert.equal('content' in workspacesHttpContract.paths['/runs/{runId}']!.delete!.responses['204']!, false);
  });

  it('renews with a generation-bound credential and preserves retry headers and code-only failures', async () => {
    const path = '/runs/{runId}/credentials/renew';
    const api = app();
    service.renewCredentials.resolves({ runToken: 'fresh-access', expiresAt: at.toISOString(), generation: 3 });
    const response = await request(api).post(`/runs/${workspaceId}/credentials/renew`).auth('opaque-renewal', { type: 'bearer' }).send({ generation: 3 }).expect(200);
    assertResponse(path, 'post', response);
    sinon.assert.calledOnceWithExactly(service.renewCredentials, workspaceId, 'opaque-renewal', 3);
    service.renewCredentials.rejects(new WorkspaceRenewalAuthenticationError());
    const revoked = await request(api).post(`/runs/${workspaceId}/credentials/renew`).auth('opaque-renewal', { type: 'bearer' }).send({ generation: 3 }).expect(401);
    assertResponse(path, 'post', revoked);
    service.renewCredentials.rejects(new Error('Private infrastructure diagnostics'));
    const unavailable = await request(api).post(`/runs/${workspaceId}/credentials/renew`).auth('opaque-renewal', { type: 'bearer' }).send({ generation: 3 }).expect(503);
    assertResponse(path, 'post', unavailable);
    assert.equal(unavailable.headers['retry-after'], '5');
  });

  it('rejects invalid renewal generations in the real controller and request contract', async () => {
    const path = '/runs/{runId}/credentials/renew';
    const validate = validator(path, 'post/requestBody/content/application~1json/schema');
    for (const generation of [undefined, '1', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const body = { generation };
      assert.equal(validate(body), false, `generation ${String(generation)} rejected by contract`);
      const response = await request(app()).post(`/runs/${workspaceId}/credentials/renew`).auth('opaque-renewal', { type: 'bearer' }).send(body).expect(401);
      assertResponse(path, 'post', response);
    }
    sinon.assert.notCalled(service.renewCredentials);
  });

  it('serializes GitHub credential dates and allows omitted expiry and provenance URLs', async () => {
    const issueCredential = sandbox.stub().resolves({ token: 'synthetic-github', expiresAt: at });
    const resolvePolicy = sandbox.stub().resolves({
      author: { name: 'GAIA', email: 'gaia@example.com' }, committer: { name: 'GAIA', email: 'gaia@example.com' },
      coAuthor: { name: 'Owner', email: 'owner@example.com' }, provenance: { runId: workspaceId },
    });
    const api = app(new WorkspacesController({ issueCredential }, unused(), unused(), unused(), { resolvePolicy }));
    const gitBody = { repoUrl: 'https://github.com/example/repository', runId: workspaceId };
    for (const credential of [{ token: 'synthetic-github', expiresAt: at }, { token: 'synthetic-github' }]) {
      issueCredential.resolves(credential);
      const response = await request(api).post('/github/token').auth('run-access', { type: 'bearer' }).send({ ...gitBody, purpose: 'clone' }).expect(200);
      assertResponse('/github/token', 'post', response);
    }
    const policy = await request(api).post('/github/commit-policy').auth('run-access', { type: 'bearer' }).send(gitBody).expect(200);
    assertResponse('/github/commit-policy', 'post', policy);
    assert.equal('runUrl' in policy.body.provenance, false);
  });

  it('documents commit policy authorization failures from the real controller', async () => {
    const resolvePolicy = sandbox.stub().rejects(new WorkspaceGitCommitPolicyError(403, 'workspace_run_mismatch', 'Workspace Run authority does not match'));
    const logger = { error: sandbox.stub() } as unknown as ConstructorParameters<typeof WorkspacesController>[1];
    const api = app(new WorkspacesController(unused(), logger, unused(), unused(), { resolvePolicy }));
    const response = await request(api).post('/github/commit-policy').auth('run-access', { type: 'bearer' }).send({ repoUrl: 'https://github.com/example/repository', runId: workspaceId }).expect(403);
    assertResponse('/github/commit-policy', 'post', response);
  });

  it('streams a real artifact request and serializes publication provenance and dates', async () => {
    const publish = sandbox.stub().resolves(artifact);
    const config = { getOptionalNumber: () => undefined } as unknown as ConstructorParameters<typeof WorkspacesController>[3];
    const api = app(new WorkspacesController(unused(), unused(), { authorizeUpload: async () => undefined, publish }, config, unused()));
    const response = await request(api).post(`/runs/${workspaceId}/artifacts`)
      .auth('run-access', { type: 'bearer' })
      .set('Content-Type', 'application/vnd.gaia.workspace-artifact')
      .set('X-GAIA-Artifact-Path', encodeURIComponent(artifact.path))
      .set('X-GAIA-Artifact-Mime', 'text/plain')
      .set('X-GAIA-Artifact-Length', '5')
      .set('X-GAIA-Artifact-SHA256', artifact.contentHash)
      .send(Buffer.from('hello')).expect(201);
    assertResponse('/runs/{runId}/artifacts', 'post', response);
    assert.equal(response.body.lastPublishedForRunId, 'parent-1');
    assert.equal(response.body.publishedAt, at.toISOString());
    sinon.assert.calledOnce(publish);
  });

  it('preserves null controlling-Run provenance when republishing an unparented workspace artifact', async () => {
    const run = await persistedWorkspace(null);
    assert.ok(run);
    run.status = 'running';
    run.durable = false;
    service.verifyRunTokenAndGetRun.resolves(run);
    const repository = sandbox.createStubInstance(WorkspaceRunRepositoryImpl);
    repository.addArtifact.callsFake(async (_runId, _userId, publication) => ({ ...run, outputs: { artifacts: [publication] } }));
    const config = { getOptionalNumber: () => undefined } as unknown as ConstructorParameters<typeof WorkspacesController>[3];
    const artifacts = new WorkspaceArtifactAppServiceImpl(repository, service, unused(), config);
    const api = app(new WorkspacesController(unused(), unused(), artifacts, config, unused()));
    const response = await request(api).post(`/runs/${workspaceId}/artifacts`)
      .auth('run-access', { type: 'bearer' }).set('Content-Type', 'application/vnd.gaia.workspace-artifact')
      .set('X-GAIA-Artifact-Path', encodeURIComponent(artifact.path)).set('X-GAIA-Artifact-Mime', 'text/plain')
      .set('X-GAIA-Artifact-Length', '5').set('X-GAIA-Artifact-SHA256', artifact.contentHash)
      .send(Buffer.from('hello')).expect(201);
    assert.equal(response.body.lastPublishedForRunId, null);
    assertResponse('/runs/{runId}/artifacts', 'post', response);
  });
});
