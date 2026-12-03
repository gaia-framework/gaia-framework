import 'reflect-metadata';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { writeSecurity } from '../../../../src/shared/http/openapi/contractHelpers.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { startRealtimeBootstrapFixture } from '../../../integration/realtime/support/RealtimeBootstrapFixture.js';

const document = createGaiaOpenApiDocument();
type Operation = NonNullable<NonNullable<typeof document.paths>[string]['post']>;
const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv);
const documentId = 'https://gaia.example/realtime-auth-contract';
ajv.addSchema(document, documentId);

function assertResponse(path: string, status: number, body: unknown, mime = 'application/json') {
  const escapedPath = path.replaceAll('~', '~0').replaceAll('/', '~1');
  const escapedMime = mime.replaceAll('/', '~1');
  const validate = ajv.getSchema(`${documentId}#/paths/${escapedPath}/post/responses/${status}/content/${escapedMime}/schema`);
  assert(validate, `Missing ${status} response schema for ${path}`);
  assert(validate(body), JSON.stringify(validate.errors));
}

describe('Realtime bootstrap authentication contracts', () => {
  it('keeps discovery public and requires credentials plus cookie CSRF for both POST routes', () => {
    assert.deepEqual(document.paths?.['/api/v1/realtime/providers']?.get?.security, []);
    for (const path of ['/api/v1/realtime', '/api/v1/realtime/sessions']) {
      const operation: Operation | undefined = document.paths?.[path]?.post;
      assert(operation);
      assert.deepEqual(operation.security, writeSecurity);
      assert.match(operation.description ?? '', /allowed Origin/);
      const response = operation.responses?.['401'];
      assert(response && !('$ref' in response));
      assert(response.headers?.['WWW-Authenticate']);
    }
  });

  for (const scenario of [
    { path: '/api/v1/realtime/sessions', mime: 'application/json', body: {} },
    { path: '/api/v1/realtime', mime: 'application/json', body: { offer: 'v=0\r\n' } },
    { path: '/api/v1/realtime', mime: 'application/sdp', body: 'v=0\r\n' },
  ]) {
    it(`matches actual auth, success and provider error responses for ${scenario.path} (${scenario.mime})`, async () => {
      const fixture = await startRealtimeBootstrapFixture();
      const post = () => request(fixture.app).post(scenario.path).type(scenario.mime).send(scenario.body);
      try {
        const anonymous = await post().expect(401);
        assertResponse(scenario.path, 401, anonymous.body);
        assert.match(anonymous.headers['www-authenticate'], /^Bearer /);

        const missingCsrf = await post().set('Cookie', `gaia_access=${fixture.token}`)
          .set('Origin', fixture.origin).expect(403);
        assertResponse(scenario.path, 403, missingCsrf.body);
        assert.equal(missingCsrf.body.code, 'csrf_validation_failed');
        assert.equal(fixture.provider.createRealtimeSession.callCount, 0);
        assert.equal(fixture.provider.handleWebRtcOffer.callCount, 0);

        const accepted = await post().set('Cookie', `gaia_access=${fixture.token}`)
          .set('Origin', fixture.origin).set('X-GAIA-CSRF', fixture.cookies.createCsrfToken('realtime-session')).expect(200);
        const session = scenario.path.endsWith('/sessions');
        assertResponse(scenario.path, 200, session ? accepted.body : accepted.text, session ? 'application/json' : 'text/html');

        const providerFailure = new AppError(502, 'Realtime provider could not complete the bootstrap request.', {
          code: 'realtime_provider_request_failed', details: { provider: 'openai', upstreamStatus: 429 },
        });
        const providerCall = session ? fixture.provider.createRealtimeSession : fixture.provider.handleWebRtcOffer;
        providerCall.rejects(providerFailure);
        const failed = await post().auth(fixture.token, { type: 'bearer' }).expect(502);
        assertResponse(scenario.path, 502, failed.body);
        assert.deepEqual(failed.body, providerFailure.toJSON());
      } finally {
        await fixture.close();
      }
    });
  }
});
