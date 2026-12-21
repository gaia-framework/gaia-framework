import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import sinon from 'sinon';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import type { MetricsService } from '../../../src/core/domain/ports/metrics/MetricsService.js';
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
      const handler = new HttpMetricsMiddleware(metrics as unknown as MetricsService);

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
