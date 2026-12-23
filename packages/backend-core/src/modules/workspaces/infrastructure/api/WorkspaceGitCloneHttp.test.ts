import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { WorkspacesController } from './WorkspacesController.js';
import { WorkspacesRouter } from './WorkspacesRouter.js';
import { workspacesHttpContract } from './openapi/WorkspacesRouter.openapi.js';
import { WorkspaceGitCloneRequestSchema, WorkspaceGitCloneApprovalSchema } from './requests/WorkspaceGitCloneRequest.js';
import { WorkspaceGitCredentialError, type IsolatedCloneApproval, type WorkspaceGitCredentialAppService } from '../../application/services/WorkspaceGitCredentialAppService.js';

function unused<T>(): T { return new Proxy({}, { get: () => { throw new Error('Unexpected port access'); } }) as T; }
const document = createDocument({ openapi: '3.1.1', info: { title: 'Clone', version: 'test' }, paths: workspacesHttpContract.paths });
const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv); ajv.addSchema(document, 'https://gaia.example/clone-contract');
const pointer = 'https://gaia.example/clone-contract#/paths/~1github~1isolated-clone/post';
function matches(response: { status: number; body: unknown }) {
  const validate = ajv.getSchema(`${pointer}/responses/${response.status}/content/application~1json/schema`);
  assert(validate);
  assert.equal(validate(response.body), true, ajv.errorsText(validate.errors));
}

describe('isolated clone HTTP authorization', () => {
  const body = {
    runId: 'workspace', commandId: 'c'.repeat(64), phase: 'acquire',
    intent: { repoUrl: 'https://github.com/owner/private', branch: 'main', directory: 'repo' }
  };
  function setup() {
    const authorize = sinon.stub<[string, unknown], Promise<IsolatedCloneApproval>>().callsFake(async (_token, input) => {
      const value = WorkspaceGitCloneRequestSchema.parse(input);
      return {
        runId: value.runId, commandId: value.commandId, parentRunId: 'parent', generation: 3,
        requestHash: 'd'.repeat(64), repoUrl: 'https://github.com/owner/private.git', expiresAt: '2099-01-01T00:00:00.000Z',
        ...(value.phase === 'acquire' ? { token: 'synthetic-provider-token' } : {})
      };
    });
    const credentials: WorkspaceGitCredentialAppService = {
      authorizeIsolatedClone: authorize, async issueCredential() { throw new Error('Legacy credential route not selected'); },
    };
    const error = sinon.stub();
    const controller = new WorkspacesController(credentials, { error } as never, unused(), unused(), unused());
    const next: express.RequestHandler = (_req, _res, proceed) => proceed();
    const router = new WorkspacesRouter(controller, unused(), { authenticate: next, authenticateHumanSession: next } as never, unused());

    return { app: express().use(express.json()).use('/workspaces', router.router), authorize, error };
  }

  it('uses the registered route and shared public contract for credential acquisition and token-free delivery', async () => {
    const { app, authorize } = setup();
    const requestSchema = ajv.getSchema(`${pointer}/requestBody/content/application~1json/schema`);
    assert(requestSchema);
    const nested = { ...body, intent: { ...body.intent, directory: '/workspace/' + 'subdir/'.repeat(40) + 'repo' } };
    for (const input of [body, nested].flatMap(value => [value, { ...value, phase: 'deliver', parentRunId: 'parent', generation: 3 }])) {
      assert.equal(requestSchema(input), true, ajv.errorsText(requestSchema.errors));
      const response = await request(app).post('/workspaces/github/isolated-clone').auth('runner', { type: 'bearer' }).send(input).expect(200);
      matches(response);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert(WorkspaceGitCloneApprovalSchema.safeParse(response.body).success);
      assert.equal('token' in response.body, input.phase === 'acquire');
      assert.equal(response.body.phase, undefined);
      assert.deepEqual(authorize.lastCall.args, ['runner', input]);
    }
  });

  it('keeps short destinations and accepts nested destinations in exactly one request variant per phase', () => {
    const schema = ajv.getSchema(`${pointer}/requestBody/content/application~1json/schema`);
    assert(schema);
    for (const directory of ['x'.repeat(255), 'a/' + 'x'.repeat(254), 'part/'.repeat(819) + 'x']) {
      const input = { ...body, intent: { ...body.intent, directory } };
      assert(WorkspaceGitCloneRequestSchema.safeParse(input).success);
      assert(schema(input), ajv.errorsText(schema.errors));
    }
    for (const directory of ['x'.repeat(256), 'nested/' + 'x'.repeat(256), 'part/'.repeat(819) + 'xx']) {
      const input = { ...body, intent: { ...body.intent, directory } };
      assert(!WorkspaceGitCloneRequestSchema.safeParse(input).success);
      assert(!schema(input));
    }
  });

  it('rejects the existing closed structural errors without consulting credential authority', async () => {
    const { app, authorize } = setup();
    const missing = await request(app).post('/workspaces/github/isolated-clone').send(body).expect(401);
    matches(missing);
    assert.equal(missing.headers['cache-control'], 'no-store');
    for (const input of [{ ...body, token: 'caller-token' }, { ...body, commandId: 'wrong' },
    { ...body, parentRunId: 'parent' }, { ...body, phase: 'deliver' },
    { ...body, phase: 'deliver', parentRunId: 'parent', generation: '3' },
    { ...body, intent: { ...body.intent, credentialHelper: 'caller-helper' } },
    { ...body, intent: { ...body.intent, branch: '' } }, { ...body, intent: { ...body.intent, directory: 'x'.repeat(256) } }]) {
      assert.equal(WorkspaceGitCloneRequestSchema.safeParse(input).success, false);
      const response = await request(app).post('/workspaces/github/isolated-clone').auth('runner', { type: 'bearer' }).send(input).expect(400);
      matches(response);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(response.body, { code: 'clone_unavailable', error: 'Isolated clone refused' });
    }
    sinon.assert.notCalled(authorize);
    // These are structural DATA; the existing service owns live nonempty identity/generation authority.
    assert(WorkspaceGitCloneRequestSchema.safeParse({ ...body, runId: '' }).success);
    assert(WorkspaceGitCloneRequestSchema.safeParse({ ...body, phase: 'deliver', parentRunId: '', generation: 0 }).success);
  });

  it('preserves existing refusal statuses, redacts private failures and applies no-store on every outcome', async () => {
    const { app, authorize, error } = setup();
    for (const status of [400, 401, 403, 500] as const) {
      authorize.rejects(new WorkspaceGitCredentialError(status, 'private-code', 'private provider credential'));
      const response = await request(app).post('/workspaces/github/isolated-clone').auth('runner', { type: 'bearer' }).send(body).expect(status);
      matches(response);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(response.body, { code: 'clone_unavailable', error: 'Isolated clone refused' });
      assert.deepEqual(error.lastCall.args[1], { category: status >= 500 ? 'issuance_failure' : 'request_rejected',
        code: 'clone_unavailable', statusCode: status, purpose: 'clone' });
    }
    authorize.rejects(new Error('private transport or filesystem detail'));
    const unknown = await request(app).post('/workspaces/github/isolated-clone').auth('runner', { type: 'bearer' }).send(body).expect(403);
    matches(unknown);
    assert.equal(unknown.headers['cache-control'], 'no-store');
    assert.deepEqual(unknown.body, { code: 'clone_unavailable', error: 'Isolated clone refused' });
  });
});
