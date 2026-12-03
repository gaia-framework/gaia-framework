import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createDocument } from 'zod-openapi';
import { startWorkerHealthServer } from '../../../../src/infrastructure/server/startWorkerHealthServer.js';
import { startVoiceMediaHost } from '../../../../src/infrastructure/workers/voice/VoiceMediaHost.js';
import { workerHealthHttpContract } from '../../../../src/infrastructure/server/startWorkerHealthServer.openapi.js';
import { voiceMediaHostHttpContract } from '../../../../src/infrastructure/workers/voice/VoiceMediaHost.openapi.js';
import { gaiaProcessHealth } from '../../../../src/infrastructure/runtime/GaiaProcessHealth.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import { startFcmPreflightHealthServer } from '../../../../../../apps/backend/src/commands/fcm-preflight-health-server.js';
import { createLoopbackCallback } from '../../../../../cli-core/src/auth/OAuthBrowserFlow.js';

function assertResponse(contract: HttpApiContract, path: string, status: string, body: unknown): void {
  const document = createDocument({ openapi: '3.1.1', info: { title: 'Worker', version: '1' }, paths: contract.paths });
  const response = document.paths?.[path]?.get?.responses?.[status];
  assert(response && !('$ref' in response));
  const schema = response.content?.['application/json']?.schema;
  assert(schema);
  const validate = new Ajv2020({ strict: false }).compile(schema);
  assert(validate(body), JSON.stringify(validate.errors));
}

async function freePort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const address = reservation.address();
  assert(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => reservation.close((error) => (error ? reject(error) : resolve())));
  return address.port;
}

describe('Raw worker HTTP contracts', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => {
    sandbox.restore();
    gaiaProcessHealth.reset();
  });

  it('keeps a group with no active role live and reports why it is unready', async () => {
    gaiaProcessHealth.markInitialized();
    const port = await freePort();
    const roles = { 'code-review': 'disabled' } as const;
    const host = await startWorkerHealthServer(port, sandbox.createStubInstance(WinstonLoggerService), roles);
    try {
      const probe = request(`http://127.0.0.1:${port}`);
      await probe.get('/health/live').expect(200);
      const response = await probe.get('/health/ready').expect(503);
      assert.equal(response.body.ready, false);
      assert.deepEqual(response.body.workerRoles, roles);
      assertResponse(workerHealthHttpContract, '/health/ready', '503', response.body);
    } finally {
      await host.stop();
    }
  });

  it('validates real worker health bytes, readiness transitions and exact URL/method behavior', async () => {
    gaiaProcessHealth.reset();
    const port = await freePort();
    const host = await startWorkerHealthServer(port, sandbox.createStubInstance(WinstonLoggerService));
    const probe = request(`http://127.0.0.1:${port}`);
    try {
      const unready = await probe.get('/health/ready').expect(503);
      assertResponse(workerHealthHttpContract, '/health/ready', '503', unready.body);
      assert.equal(unready.body.initialized, false);
      gaiaProcessHealth.markInitialized();
      const ready = await probe.get('/health/ready').expect(200);
      assertResponse(workerHealthHttpContract, '/health/ready', '200', ready.body);
      const live = await probe.get('/health/live').expect(200);
      assertResponse(workerHealthHttpContract, '/health/live', '200', live.body);
      const health = await probe.post('/health').expect(200);
      assert.equal(health.text, 'OK');
      const head = await probe.head('/health/live').expect(200);
      assert.equal(head.text, undefined);
      await probe.get('/health?extra=1').expect(404);
      gaiaProcessHealth.beginDrain();
      const draining = await probe.get('/health/ready').expect(503);
      assertResponse(workerHealthHttpContract, '/health/ready', '503', draining.body);
      assert.equal(draining.body.draining, true);
    } finally {
      await host.stop();
    }
  });

  it('validates voice-worker auth, metrics, method restrictions and authenticated drain', async () => {
    const sharedSecret = 'example-worker-secret-with-at-least-32-characters';
    const host = await startVoiceMediaHost({
      sharedSecret,
      maxSessions: 3,
      port: 0,
      host: '127.0.0.1',
      authorize: async () => true,
      provider: () => {
        throw new Error('No provider is needed for HTTP probes');
      },
    });
    const probe = request(host.endpoint.replace(/^ws:/, 'http:'));
    try {
      const live = await probe.get('/health/live').expect(200);
      assert.equal(live.text, '');
      const ready = await probe.get('/health/ready').expect(200);
      assertResponse(voiceMediaHostHttpContract, '/health/ready', '200', ready.body);
      assert.deepEqual(ready.body, { ready: true, draining: false, status: 'ready', active: 0, capacity: 3 });
      const metrics = await probe.get('/metrics').expect(200);
      assert.equal(metrics.headers['content-type'], 'text/plain; version=0.0.4');
      assert.match(metrics.text, /gaia_voice_media_capacity 3\n/);
      await probe.head('/health/live').expect(405);
      await probe.get('/health/live?extra=1').expect(404);
      await probe.post('/control/drain').expect(401);
      await probe.post('/control/drain').set('Authorization', 'Bearer wrong-secret').expect(401);
      await probe.post('/control/drain').set('Authorization', `Bearer ${sharedSecret}`).expect(202);
      const drained = await probe.get('/health/ready').expect(503);
      assertResponse(voiceMediaHostHttpContract, '/health/ready', '503', drained.body);
      assert.equal(drained.body.status, 'draining');
      await probe.get('/health/live').expect(200);
    } finally {
      await host.stop();
    }
  });

  it('preserves FCM preflight query handling, warmup and bodyless HEAD', async () => {
    const server = await startFcmPreflightHealthServer(0);
    try {
      const probe = request(server);
      const ready = await probe.get('/health/ready?probe=1').expect(200);
      assert.equal(ready.text, 'OK');
      assert.equal(ready.headers['cache-control'], 'no-store');
      assert.equal(ready.headers['content-type'], 'text/plain; charset=utf-8');
      const head = await probe.head('/health').expect(200);
      assert.equal(head.text, undefined);
      const warmup = await probe.get('/robots12345.txt').expect(404);
      assert.equal(warmup.text, 'FCM preflight mode');
      await probe.post('/health').expect(503);
      await probe.get('/unknown').expect(503);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it('accepts CLI callback parameters on any method and omits Content-Type on invalid callbacks', async () => {
    const callback = await createLoopbackCallback(5000);
    try {
      const probe = request(new URL(callback.redirectUri).origin);
      await probe.get('/unknown').expect(404);
      const response = await probe.post('/callback?code=example-code&state=example-state&extra=ignored').expect(200);
      assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
      assert.match(response.text, /Authorization complete/);
      assert.deepEqual(await callback.result, { code: 'example-code', state: 'example-state' });
    } finally {
      await callback.close();
    }
    const invalid = await createLoopbackCallback(5000);
    try {
      const rejected = assert.rejects(invalid.result, /did not contain a code and state/);
      const response = await request(new URL(invalid.redirectUri).origin)
        .get('/callback?state=example-state')
        .expect(400);
      assert.equal(response.headers['content-type'], undefined);
      assert.equal(response.text, 'GAIA authorization failed.');
      await rejected;
    } finally {
      await invalid.close();
    }
  });
});
