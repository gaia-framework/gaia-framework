import 'reflect-metadata';
import assert from 'node:assert/strict';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import { WorkspaceLifecycleController } from './WorkspaceLifecycleController.js';
import { WorkspaceRunAppServiceImpl } from '../../application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceRenewalAuthenticationError } from '../../domain/errors/WorkspaceRenewalAuthenticationError.js';

describe('Workspace lifecycle HTTP authorization', () => {
  let service: sinon.SinonStubbedInstance<WorkspaceRunAppServiceImpl>;
  let controller: WorkspaceLifecycleController;

  beforeEach(() => {
    service = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
    controller = new WorkspaceLifecycleController(service);
  });

  afterEach(() => sinon.restore());

  it('does not disclose renewal failures or treat a user session as renewal authority', async () => {
    const req = nodeMocksHttp.createRequest({ userId: 'owner', params: { runId: 'workspace' }, body: { generation: 1 } });
    const res = nodeMocksHttp.createResponse();
    await controller.renew(req, res);
    assert.equal(res.statusCode, 401);
    sinon.assert.notCalled(service.renewCredentials);

    req.headers.authorization = 'Bearer invalid-renewal';
    service.renewCredentials.rejects(new WorkspaceRenewalAuthenticationError());
    const failure = nodeMocksHttp.createResponse();
    await controller.renew(req, failure);
    assert.equal(failure.statusCode, 401);
    assert.deepEqual(failure._getJSONData(), { code: 'workspace_renewal_unauthorized' });
  });

  it('keeps infrastructure failures retryable without disclosing diagnostics', async () => {
    const req = nodeMocksHttp.createRequest({
      params: { runId: 'workspace' }, body: { generation: 1 },
      headers: { authorization: 'Bearer renewal-token' },
    });
    service.renewCredentials.rejects(new Error('Sensitive database diagnostics'));
    const unavailable = nodeMocksHttp.createResponse();
    await controller.renew(req, unavailable);
    assert.equal(unavailable.statusCode, 503);
    assert.equal(unavailable.getHeader('Retry-After'), '5');
    assert.deepEqual(unavailable._getJSONData(), { code: 'workspace_renewal_unavailable' });

    const credential = { runToken: 'fresh-token', expiresAt: new Date(Date.now() + 60_000).toISOString(), generation: 1 };
    service.renewCredentials.resolves(credential);
    const recovered = nodeMocksHttp.createResponse();
    await controller.renew(req, recovered);
    assert.equal(recovered.statusCode, 200);
    assert.deepEqual(recovered._getJSONData(), credential);
  });

  it('pages legacy workspace providers for the owner with the continuation cursor', async () => {
    const cursor = '00000000-0000-4000-8000-000000000001';
    const page = { workspaces: [], nextCursor: '00000000-0000-4000-8000-000000000050' };
    service.listRetainedRunsPage.resolves(page);
    const response = nodeMocksHttp.createResponse();
    await controller.list(nodeMocksHttp.createRequest({ userId: 'owner', query: { cursor, limit: '25' } }), response);
    assert.deepEqual(response._getJSONData(), page);
    sinon.assert.calledOnceWithExactly(service.listRetainedRunsPage, 'owner', {
      cursor, limit: 25, runnerProviders: ['docker'],
    });
    sinon.assert.notCalled(service.listRetainedRuns);
  });

  it('rejects malformed and excessive page requests before querying storage', async () => {
    for (const query of [{ cursor: 'invalid' }, { limit: '0' }, { limit: '101' }, { limit: '1e2' }, { limit: ['1', '2'] }]) {
      const response = nodeMocksHttp.createResponse();
      await controller.list(nodeMocksHttp.createRequest({ userId: 'owner', query }), response);
      assert.equal(response.statusCode, 400);
      assert.deepEqual(response._getJSONData(), { code: 'workspace_page_invalid' });
    }
    sinon.assert.notCalled(service.listRetainedRunsPage);
    sinon.assert.notCalled(service.listRetainedRuns);
  });

  it('rejects anonymous list and inspect requests', async () => {
    for (const operation of ['list', 'inspect'] as const) {
      const response = nodeMocksHttp.createResponse();
      await controller[operation](nodeMocksHttp.createRequest(), response);
      assert.equal(response.statusCode, 401);
    }

    sinon.assert.notCalled(service.listRetainedRuns);
    sinon.assert.notCalled(service.inspectOwnedRun);
  });

  it('checks ownership before deletion and hides other users workspace existence', async () => {
    service.inspectOwnedRun.rejects(new Error('Other owner'));
    const response = nodeMocksHttp.createResponse();
    await controller.delete(nodeMocksHttp.createRequest({ userId: 'owner', params: { runId: 'other' } }), response);
    assert.equal(response.statusCode, 404);
    sinon.assert.notCalled(service.deleteRetainedRun);
  });

  it('reports a conflict when active compute prevents deletion', async () => {
    service.inspectOwnedRun.resolves({ id: 'workspace' } as Awaited<ReturnType<typeof service.inspectOwnedRun>>);
    service.deleteRetainedRun.rejects(new Error('Active compute'));
    const response = nodeMocksHttp.createResponse();
    await controller.delete(nodeMocksHttp.createRequest({ userId: 'owner', params: { runId: 'workspace' } }), response);
    assert.equal(response.statusCode, 409);
    assert.equal(response._getJSONData().code, 'workspace_delete_conflict');
  });
});
