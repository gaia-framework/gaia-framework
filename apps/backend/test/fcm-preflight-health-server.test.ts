import assert from 'node:assert/strict';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  resolveFcmPreflightHealthPort,
  shouldServeFcmPreflightHealth,
  startFcmPreflightHealthServer,
} from '../src/commands/fcm-preflight-health-server.js';

interface TestResponse {
  body: string;
  status: number;
}

async function request(port: number, path: string): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const request = get({ host: '127.0.0.1', path, port, headers: { Connection: 'close' } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({
        body: Buffer.concat(chunks).toString('utf8'),
        status: response.statusCode ?? 0,
      }));
    });
    request.once('error', reject);
  });
}

describe('FCM preflight health server', () => {
  it('accepts only the explicit health-serving flag', () => {
    assert.equal(shouldServeFcmPreflightHealth([]), false);
    assert.equal(shouldServeFcmPreflightHealth(['--serve-health']), true);
    assert.throws(() => shouldServeFcmPreflightHealth(['--unknown']), /accepts only --serve-health/);
    assert.throws(
      () => shouldServeFcmPreflightHealth(['--serve-health', '--unknown']),
      /accepts only --serve-health/,
    );
  });

  it('validates the configured port', () => {
    assert.equal(resolveFcmPreflightHealthPort(undefined), 3001);
    assert.equal(resolveFcmPreflightHealthPort('8080'), 8080);
    assert.throws(() => resolveFcmPreflightHealthPort('0'), /between 1 and 65535/);
    assert.throws(() => resolveFcmPreflightHealthPort('not-a-port'), /between 1 and 65535/);
  });

  it('serves only App Service probe routes', async () => {
    const server = await startFcmPreflightHealthServer(0);

    try {
      const port = (server.address() as AddressInfo).port;
      const health = await request(port, '/health');
      const ready = await request(port, '/health/ready');
      const warmup = await request(port, '/robots933456.txt');
      const applicationRoute = await request(port, '/api/v1/auth/capabilities');

      assert.equal(health.status, 200);
      assert.equal(health.body, 'OK');
      assert.equal(ready.status, 200);
      assert.equal(warmup.status, 404);
      assert.equal(applicationRoute.status, 503);
      assert.equal(applicationRoute.body, 'FCM preflight mode');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
      });
    }
  });
});
