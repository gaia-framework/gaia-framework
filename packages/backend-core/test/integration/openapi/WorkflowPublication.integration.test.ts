import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { WorkflowService } from '../../../src/modules/workflows/application/WorkflowService.js';
import { emptyDefinition, type Workflow } from '../../../src/modules/workflows/domain/Workflow.js';
import { WorkflowsRouter } from '../../../src/modules/workflows/infrastructure/api/WorkflowsRouter.js';
import { WorkflowBindingService } from '../../../src/modules/workflows/infrastructure/triggers/WorkflowBindingService.js';

describe('workflow publication caching', () => {
  it('changes the workflow representation tag when a draft is published at the same revision', async () => {
    const service = sinon.createStubInstance(WorkflowService);
    const bindings = sinon.createStubInstance(WorkflowBindingService);
    const workflow: Workflow = {
      id: 'release',
      userId: 'owner',
      projectId: null,
      name: 'Release review',
      revision: 1,
      publishedVersion: null,
      draft: emptyDefinition(),
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    service.get.resolves(workflow);
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { userId: 'owner' });
      next();
    });
    app.use('/workflows', new WorkflowsRouter(service, bindings).router);
    const original = await request(app).get('/workflows/release').expect(200);
    const draft = await request(app).get('/workflows/release/draft').expect(200);
    service.get.resolves({ ...workflow, publishedVersion: 1 });
    const published = await request(app)
      .get('/workflows/release')
      .set('If-None-Match', original.headers.etag)
      .expect(200);
    assert.equal(published.body.workflow.publishedVersion, 1);
    assert.notEqual(published.headers.etag, original.headers.etag);
    await request(app).get('/workflows/release').set('If-None-Match', published.headers.etag).expect(304);
    assert.equal((await request(app).get('/workflows/release/draft')).headers.etag, draft.headers.etag);
  });
});
