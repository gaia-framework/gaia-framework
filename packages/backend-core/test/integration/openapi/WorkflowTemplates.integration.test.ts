import 'reflect-metadata';
import assert from 'node:assert/strict';
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { parseWorkflowDraft, WorkflowService } from '../../../src/modules/workflows/application/WorkflowService.js';
import { WorkflowError, type Workflow } from '../../../src/modules/workflows/domain/Workflow.js';
import { WorkflowsRouter } from '../../../src/modules/workflows/infrastructure/api/WorkflowsRouter.js';
import { WorkflowBindingService } from '../../../src/modules/workflows/infrastructure/triggers/WorkflowBindingService.js';
import { AppError } from '../../../src/shared/types/errorTypes.js';

describe('portable workflow template HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('removes local IDs and literal values, rejects tampering, and only creates an owned draft', async () => {
    const service = sandbox.createStubInstance(WorkflowService);
    const bindings = sandbox.createStubInstance(WorkflowBindingService);
    const app = express();
    const original: Workflow = {
      id: 'original',
      userId: 'alice',
      projectId: null,
      name: 'Inventory report',
      status: 'active',
      publishedVersion: 1,
      revision: 1,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      draft: {
        schemaVersion: 1,
        entry: 'read',
        nodes: [
          {
            id: 'read',
            kind: 'tool',
            function: { kind: 'registered', name: 'deployed_inventory' },
            accountSlot: 'local-account',
            arguments: { item: { literal: 'private-item' } },
          },
          { id: 'done', kind: 'output', value: { from: 'step', nodeId: 'read' } },
        ],
        edges: [{ id: 'edge', from: 'read', outcome: 'success', to: 'done' }],
      },
    };
    service.get.callsFake(async (owner, id) => {
      if (owner !== 'alice' || id !== original.id) throw new WorkflowError(404, 'workflow_not_found', 'No workflow');
      return original;
    });
    service.create.callsFake(async (owner, input) => ({
      ...original,
      id: 'copy',
      userId: owner,
      projectId: input.projectId ?? null,
      name: input.name,
      draft: parseWorkflowDraft(input.draft),
      publishedVersion: null,
    }));
    app.use(express.json());
    app.use((req, res, next) => {
      (req as express.Request & { userId?: string }).userId = req.get('x-owner');
      next();
    });
    app.use('/workflows', new WorkflowsRouter(service, bindings).router);
    const errors: ErrorRequestHandler = (error, _req, res, _next) => {
      res.status(error instanceof AppError ? error.statusCode : 500).json({ error: error.message });
    };
    app.use(errors);

    await request(app).get('/workflows/original/template').expect(401);
    await request(app).get('/workflows/original/template').set('x-owner', 'bob').expect(404);
    const {
      body: { template },
    } = await request(app).get('/workflows/original/template').set('x-owner', 'alice').expect(200);
    assert.doesNotMatch(JSON.stringify(template), /deployed_inventory|local-account|private-item|alice/);
    assert.equal(template.slots.length, 3);
    const replacements = { 'slot-1': 'new-item', 'slot-2': 'new_function', 'slot-3': 'alice-connection' };
    const base = { template, bindings: replacements };
    const {
      body: { workflow },
    } = await request(app)
      .post('/workflows/imports')
      .set('x-owner', 'bob')
      .send(base)
      .expect(201)
      .expect('Location', '/workflows/copy');
    assert.equal(workflow.userId, 'bob');
    assert.equal(workflow.publishedVersion, null);
    assert.deepEqual(workflow.draft.nodes[0].arguments.item, { literal: 'new-item' });
    assert.equal(workflow.draft.nodes[0].function.name, 'new_function');
    assert.equal(workflow.draft.nodes[0].accountSlot, 'alice-connection');
    assert.deepEqual(workflow.draft.edges, original.draft.edges);
    const tampered = structuredClone(template);
    tampered.definition.nodes[0].accountSlot = 'attempted-override';
    await request(app)
      .post('/workflows/imports')
      .set('x-owner', 'bob')
      .send({ ...base, template: tampered })
      .expect(422);
    await request(app)
      .post('/workflows/imports')
      .set('x-owner', 'bob')
      .send({ ...base, bindings: {} })
      .expect(422);
    await request(app)
      .post('/workflows/imports')
      .set('x-owner', 'bob')
      .send({ ...base, bindings: { ...replacements, 'slot-1': { access_token: 'secret' } } })
      .expect(422);
    await request(app)
      .post('/workflows/imports')
      .set('x-owner', 'bob')
      .send({ ...base, userId: 'alice' })
      .expect(400);
    assert.equal(service.create.callCount, 1);
    assert.equal(service.publish.callCount, 0);
    assert.equal(service.start.callCount, 0);
  });
});
