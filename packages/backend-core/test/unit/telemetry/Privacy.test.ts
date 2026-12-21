import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import express, { type Request, type Response } from 'express';
import sinon from 'sinon';
import request from 'supertest';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import type { MetricsService } from '../../../src/core/domain/ports/metrics/MetricsService.js';
import { loggerMiddleware } from '../../../src/core/infrastructure/api/v1/middleware/loggerMiddleware.js';
import { TelemetryMetricsService } from '../../../src/core/infrastructure/services/telemetry/TelemetryMetricsService.js';
import { HttpMetricsMiddleware } from '../../../src/infrastructure/api/v1/middleware/HttpMetricsMiddleware.js';
import { privateSpan } from '../../../src/infrastructure/telemetry/privateExport.js';

describe('Export privacy and accuracy', () => {
  it('omits paths, exception text, URLs and payloads without mutating the original span', () => {
    const attributes = {
      'db.namespace': 'private.sqlite',
      'db.operation.name': 'select',
      'db.query.text': 'private query',
      'url.full': 'https://private.invalid',
      'gen_ai.tool.name': 'workspace_private',
      'gen_ai.tool.call.id': 'private',
      'gen_ai.tool.call.arguments': 'private',
      'gen_ai.tool.call.result': 'private',
      toolName: 'private',
      providerToolCallId: 'private',
      'gen_ai.usage.input_tokens': 0,
      'exception.message': 'private',
    };
    const span = {
      name: 'select private.sqlite.table',
      instrumentationScope: { name: '@opentelemetry/instrumentation-knex' },
      attributes,
      events: [{ name: 'exception', attributes }],
      links: [{ attributes }],
      status: { code: 2, message: 'private' },
    } as unknown as ReadableSpan;

    const exported = privateSpan(span);

    assert.equal(exported.name, 'db.select');
    assert.equal(exported.attributes['gen_ai.usage.input_tokens'], 0);
    assert(!JSON.stringify(exported).includes('private'));
    attributes['gen_ai.tool.name'] = 'approval_required_calculator';
    assert.equal(privateSpan(span).attributes['gen_ai.tool.name'], 'approval_required_calculator');
    assert.equal(span.attributes['db.namespace'], 'private.sqlite');
  });

  it('removes identifiers from automatic PostgreSQL and router names and attributes', () => {
    const route = '/api/v1/Assistants/private/IDENTITY/profile';
    const span = {
      name: 'pg.query:private_statement private_database',
      instrumentationScope: { name: '@opentelemetry/instrumentation-pg' },
      attributes: {
        'db.operation.name': 'SELECT',
        'db.namespace': 'private_database',
        'db.client.connection.pool.name': 'localhost:5432/private_database',
      },
      events: [], links: [], status: { code: 0 },
    } as unknown as ReadableSpan;
    const database = privateSpan(span);
    assert.equal(database.name, 'db.SELECT');
    assert(!JSON.stringify(database).includes('private'));

    const router = privateSpan({
      ...span,
      instrumentationScope: { name: '@opentelemetry/instrumentation-router' },
      name: 'request handler - ' + route,
      attributes: { 'http.route': route },
    });
    assert.equal(router.attributes['http.route'], '/api/v1/assistants/:assistantId/identity/profile');
    assert.equal(router.name, 'request handler - /api/v1/assistants/:assistantId/identity/profile');
  });

  it('uses only declared mounts for metrics and logs on nested Express routes', async () => {
    const metrics = sinon.createStubInstance(TelemetryMetricsService);
    const handler = new HttpMetricsMiddleware(metrics, { getString: () => '/custom/v1/' });
    const logger = { info: sinon.spy(), warn: sinon.spy(), debug: sinon.spy(), error: sinon.spy() };
    const app = express();
    app.use(loggerMiddleware(logger, handler.routeTemplate));
    app.use(handler.middleware);
    const child = express.Router();
    child.get('/profile', (_req, res) => res.sendStatus(200));
    app.use('/custom/v1/assistants/:assistantId/identity', child);
    app.use('/custom/v1/extensions/:privateName', child);
    app.use('/custom/v1/users', child);

    for (const id of ['private', '19d71db9-52b7-4152-a81e-d395b00a836c']) {
      await request(app).get('/CUSTOM/v1/Assistants/' + id + '/identity/profile').expect(200);
    }
    await request(app).get('/custom/v1/extensions/private/profile').expect(200);
    await request(app).get('/custom/v1/Users/profile').expect(200);
    await request(app).get('/custom/v1/private').expect(404);
    assert.deepEqual(metrics.recordRequestDuration.args.map(args => args[1]), [
      '/custom/v1/assistants/:assistantId/identity/profile',
      '/custom/v1/assistants/:assistantId/identity/profile',
      '/:resource/profile',
      '/custom/v1/users/profile',
      'unmatched',
    ]);
    const messages = JSON.stringify(logger.info.args);
    assert.match(messages, /assistants\/:assistantId\/identity\/profile/);
    assert.doesNotMatch(messages, /private|19d71db9|127\.0\.0\.1|::1/);
  });

  for (const aborted of [false, true]) {
    it('uses a matched route once, including on ' + (aborted ? 'disconnect' : 'normal completion'), () => {
      const metrics = {
        incrementActiveRequests: sinon.spy(),
        decrementActiveRequests: sinon.spy(),
        recordRequestSize: sinon.spy(),
        recordResponseSize: sinon.spy(),
        recordRequestDuration: sinon.spy(),
        incrementError: sinon.spy(),
      };
      const request = {
        method: 'GET', path: '/runs/private', baseUrl: '/api/v1', headers: { 'content-length': '0' },
      } as unknown as Request;
      const response = Object.assign(new EventEmitter(), {
        statusCode: 200, writableEnded: !aborted, getHeader: () => undefined,
      });
      const handler = new HttpMetricsMiddleware(metrics as unknown as MetricsService, { getString: () => '/api/v1' });

      handler.middleware(request, response as unknown as Response, () => {
        request.route = { path: '/runs/:runId' };
      });
      response.emit('close');
      response.emit('close');

      sinon.assert.calledOnceWithExactly(metrics.recordRequestSize, '/api/v1/runs/:runId', 'GET', 0);
      sinon.assert.notCalled(metrics.recordResponseSize);
      sinon.assert.calledOnceWithExactly(metrics.recordRequestDuration, sinon.match.number,
        '/api/v1/runs/:runId', 'GET', aborted ? 499 : 200);
      sinon.assert.calledOnceWithExactly(metrics.decrementActiveRequests, 'pending', 'GET');
      assert.equal(metrics.incrementError.callCount, aborted ? 1 : 0);
    });
  }
});
