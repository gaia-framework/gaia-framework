import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { WorkspacesController } from './WorkspacesController.js';
import { WorkspacesRouter } from './WorkspacesRouter.js';
import { WorkspaceGitCredentialError } from '../../application/services/WorkspaceGitCredentialAppService.js';
import { WorkspaceGitRemoteRequestSchema, WorkspaceGitRemoteApprovalSchema } from './requests/WorkspaceGitRemoteRequest.js';

describe('isolated remote Git HTTP authorization', () => {
  const body = {
    runId: 'workspace', commandId: 'c'.repeat(64), action: 'git_fetch', phase: 'read',
    intent: { repoUrl: 'https://github.com/owner/private', cwd: 'repo', branch: 'main' }
  };
  function setup() {
    const authorize = sinon.stub().callsFake(async (_token: string, value: typeof body) => ({
      runId: value.runId, commandId: value.commandId,
      action: value.action, phase: value.phase, parentRunId: 'parent', generation: 3, requestHash: 'd'.repeat(64),
      repoUrl: 'https://github.com/owner/private.git', expiresAt: '2099-01-01T00:00:00.000Z', ...(value.phase === 'deliver' ? {} : { token: 'synthetic-provider-token' })
    }));
    const log = sinon.stub();
    const controller = new WorkspacesController({ authorizeIsolatedRemote: authorize } as never, { error: log } as never, {} as never, {} as never, {} as never);
    const next: express.RequestHandler = (_req, _res, proceed) => proceed();
    const router = new WorkspacesRouter(controller, {} as never, { authenticate: next, authenticateHumanSession: next } as never, {} as never);
    const app = express();
    app.use(express.json());
    app.use('/workspaces', router.router);
    return { app, authorize, log };
  }
  it('uses the registered route and serializes read credentials versus token-free delivery with no-store', async () => {
    const { app, authorize } = setup();
    for (const phase of ['read', 'deliver']) {
      const input = { ...body, phase, ...(phase === 'deliver' ? { parentRunId: 'parent', generation: 3 } : {}) };
      assert(WorkspaceGitRemoteRequestSchema.safeParse(input).success);
      const response = await request(app).post('/workspaces/github/isolated-remote').set('Authorization', 'Bearer synthetic-runner').send(input).expect(200);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert(WorkspaceGitRemoteApprovalSchema.safeParse(response.body).success);
      if (phase === 'deliver') assert.equal('token' in response.body, false); else assert.equal(response.body.token, 'synthetic-provider-token');
      assert.equal(authorize.lastCall.args[0], 'synthetic-runner');
    }
  });
  it('refuses missing bearer, extra fields, fetch-write and unbound later phases without credential resolution', async () => {
    const { app, authorize } = setup();
    await request(app).post('/workspaces/github/isolated-remote').send(body).expect(401);
    for (const input of [{ ...body, token: 'caller-token' }, { ...body, phase: 'write', parentRunId: 'parent', generation: 3 }, { ...body, phase: 'deliver' },
    { ...body, intent: { ...body.intent, credentialHelper: 'untrusted' } }]) {
      await request(app).post('/workspaces/github/isolated-remote').set('Authorization', 'Bearer runner').send(input).expect(400);
    }
    sinon.assert.notCalled(authorize);
  });
  it('sanitizes refused credentials and unexpected provider details', async () => {
    const { app, authorize, log } = setup();
    for (const error of [new WorkspaceGitCredentialError(403, 'denied', 'secret provider detail'), new Error('private filesystem detail')]) {
      authorize.rejects(error);
      const response = await request(app).post('/workspaces/github/isolated-remote').set('Authorization', 'Bearer runner').send(body).expect(403);
      assert.deepEqual(response.body, { code: 'remote_git_unavailable', error: 'Isolated remote Git refused' });
      assert.deepEqual(log.lastCall.args[1], {
        category: 'request_rejected', code: 'remote_git_unavailable', statusCode: 403, purpose: 'clone',
      });
    }
  });
});
