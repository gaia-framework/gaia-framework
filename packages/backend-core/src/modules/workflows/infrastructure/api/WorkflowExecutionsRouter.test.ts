import assert from 'node:assert/strict';
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import type { WorkflowService } from '../../application/WorkflowService.js';
import { WorkflowError } from '../../domain/Workflow.js';
import { WorkflowExecutionsRouter } from './WorkflowExecutionsRouter.js';

describe('execution timeline recovery', () => {
  it('links JSON and SSE clients to the mounted execution snapshot when retention expires a cursor', async () => {
    const id = 'review-42';
    const snapshot = { id, firstAvailableSequence: 6, sequence: 9 };
    const workflows = {
      execution: async () => snapshot,
      events: async () => {
        throw new WorkflowError(410, 'workflow_cursor_expired', 'Execution history has been compacted', {
          executionId: id,
          firstAvailableSequence: 6,
        });
      },
    };

    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { userId: 'owner' });
      next();
    });
    const mount = '/custom/v1/workflow-executions';
    app.use(mount, new WorkflowExecutionsRouter(workflows as unknown as WorkflowService).router);
    const errors: ErrorRequestHandler = (error, _req, res, _next) => {
      res.status(error.statusCode).json(error.toJSON());
    };
    app.use(errors);

    for (const accept of ['application/json', 'text/event-stream']) {
      const expired = await request(app).get(mount + '/' + id + '/events').set('Accept', accept).set('Last-Event-ID', '1');
      assert.equal(expired.status, 410);
      assert.equal(expired.body.details.firstAvailableSequence, 6);
      assert.equal(expired.headers.link, '<' + mount + '/' + id + '>; rel="related"');
      const current = await request(app).get(expired.body.details.snapshotUrl).expect(200);
      assert.deepEqual(current.body.execution, snapshot);
    }
  });
});
