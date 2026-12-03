import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { createApiJsonParser } from '../../../../src/infrastructure/server/createApiJsonParser.js';
import { createErrorHandler } from '../../../../src/core/infrastructure/api/v1/middleware/errorMiddleware.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';

describe('OpenAPI shared request-parser responses', () => {
  const prefix = '/custom/v2';
  const sandbox = sinon.createSandbox();
  const document = createGaiaOpenApiDocument({ apiBasePath: prefix });
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'parser');
  afterEach(() => sandbox.restore());

  function assertResponse(path: string, response: { status: number; body: unknown }) {
    const pointer = `${prefix}${path}`.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(
      `parser#/paths/${pointer}/post/responses/${response.status}/content/application~1json/schema`,
    );
    assert(validate, `Parser response ${response.status} must be documented for ${path}`);
    assert(validate(response.body), ajv.errorsText(validate.errors));
  }

  for (const fixture of [
    { name: 'malformed JSON', status: 400, type: 'application/json', body: '{"title":' },
    { name: 'oversized JSON', status: 413, type: 'application/json',
      body: () => JSON.stringify({ title: 'x'.repeat(25 * 1024 * 1024) }) },
    { name: 'unsupported charset', status: 415, type: 'application/json; charset=iso-8859-1', body: '{}' },
    { name: 'unsupported encoding', status: 415, type: 'application/json', body: '{}', encoding: 'unsupported' },
  ]) {
    it(`documents ${fixture.name} before notification controller validation`, async () => {
      const handler = sandbox.spy((_req: express.Request, res: express.Response) => res.sendStatus(204));
      const app = express().use(createApiJsonParser(prefix)).post(`${prefix}/notifications`, handler)
        .use(createErrorHandler(sandbox.createStubInstance(WinstonLoggerService)));
      const call = request(app).post(`${prefix}/notifications`).set('Content-Type', fixture.type);
      if (fixture.encoding) call.set('Content-Encoding', fixture.encoding);
      const response = await call.send(typeof fixture.body === 'function' ? fixture.body() : fixture.body)
        .expect(fixture.status);
      assert.equal(handler.callCount, 0);
      assertResponse('/notifications', response);
    });
  }

  it('documents URL-encoded parameter limits on the OAuth token endpoint', async () => {
    const app = express().use(express.urlencoded({ extended: true, limit: '25mb' }))
      .post(`${prefix}/oauth/token`, (_req, res) => res.sendStatus(204))
      .use(createErrorHandler(sandbox.createStubInstance(WinstonLoggerService)));
    const response = await request(app).post(`${prefix}/oauth/token`).type('form')
      .send(Array.from({ length: 1001 }, (_, index) => `p${index}=value`).join('&')).expect(413);
    assertResponse('/oauth/token', response);
  });

  it('preserves controller validation and the independent raw webhook responses', () => {
    assertResponse('/notifications', { status: 400, body: { error: { formErrors: [], fieldErrors: { title: ['Required'] } } } });
    const webhook = document.paths?.[`${prefix}/webhooks/github`]?.post?.responses?.['400'];
    assert(webhook && !('$ref' in webhook));
    assert(webhook.content?.['text/html']);
    assert.equal(webhook.content?.['application/json'], undefined);
    assert.equal(document.paths?.['/health/ready']?.get?.responses?.['413'], undefined);
  });

  it('does not add framework parser responses to a consumer method on a shared path', () => {
    const extended = createGaiaOpenApiDocument({
      extensions: [{
        id: 'consumer-model-import', mountPath: '/models',
        contract: {
          router: 'ConsumerModelImport',
          paths: { '/': { put: {
            operationId: 'importConsumerModels',
            requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
            responses: { 204: { description: 'Imported' } },
          } } },
        },
      }],
    });
    assert.deepEqual(Object.keys(extended.paths?.['/api/v1/models']?.put?.responses ?? {}), ['204', '429']);
  });
});
