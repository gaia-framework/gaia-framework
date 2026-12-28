import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import express from 'express';
import request from 'supertest';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { pollDesktop } from '../../../../src/infrastructure/code/browser/desktop/DesktopBridge.js';
import { DesktopShares } from '../../../../src/infrastructure/code/browser/desktop/DesktopShares.js';
import type { Access } from '../../../../src/infrastructure/code/browser/targets/Targets.js';

describe('Code browser bridge contract', () => {
  it('describes native host authentication, parser failures and the configured API prefix', () => {
    const document = createGaiaOpenApiDocument({ apiBasePath: '/custom' });
    const operation = document.paths?.['/custom/code/browser-bridge']?.post;
    assert.equal(operation?.operationId, 'pollCodeBrowserBridge');
    assert.deepEqual(operation?.security, []);
    assert.match(operation?.description ?? '', /signed JSON envelope/);
    assert.deepEqual(Object.keys(operation?.responses ?? {}), ['200', '400', '403', '409', '413', '415', '429']);
  });

  it('matches signed requests and actual serialized successes, denials and conflicts', async () => {
    const path = '/api/v1/code/browser-bridge';
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema(createGaiaOpenApiDocument(), 'api');
    const operation = 'api#/paths/~1api~1v1~1code~1browser-bridge/post';
    const schema = (part: string) => {
      const validate = ajv.getSchema(`${operation}/${part}/content/application~1json/schema`);
      assert(validate);
      return validate;
    };

    const valid = schema('requestBody');
    const host = 'test-desktop';
    const origin = 'https://example.com';
    const key = randomBytes(32);
    const sign = (direction: string, payload: string) =>
      createHmac('sha256', key).update(`${direction}/${host}/${payload}`).digest('hex');
    const id = randomUUID();
    const body = JSON.stringify({ id, sequence: 1, at: Date.now(), origin });
    const packet = { host, body, signature: sign('request', body) };
    assert(valid(packet));
    assert(!valid({ ...packet, host: ' ' }));
    assert(!valid({ ...packet, host: 'x'.repeat(65) }));
    assert(!valid({ ...packet, body: 'x'.repeat(490001) }));
    assert(!valid({ ...packet, signature: 'g'.repeat(64) }));

    const directory = await mkdtemp(join(tmpdir(), 'gaia-desktop-'));
    const lifetime = new AbortController();
    try {
      const keyFile = join(directory, 'key');
      await writeFile(keyFile, key, { mode: 0o600 });
      const tab = { id: host, owner: 'a', label: 'Chrome', origins: [origin], keyFile };
      const grant = { users: ['a'], interactive: true, browser: { chrome: [tab] } } as Access['grant'];
      const desktop = new DesktopShares(() => [grant], lifetime.signal);
      const app = express().use(express.json({ limit: '512kb' })).post(path, pollDesktop(desktop));
      const poll = async (payload: typeof packet, status: number) => {
        const response = await request(app)
          .post(path)
          .send(payload)
          .expect(status)
          .expect('Cache-Control', 'no-store');
        assert(schema(`responses/${status}`)(response.body));
        return response.body;
      };

      await poll({ ...packet, body: body + ' ' }, 403);
      await poll({ ...packet, host: 'unknown' }, 403);
      const reply = await poll(packet, 200);
      assert.equal(reply.signature, sign('response', reply.body));
      assert.deepEqual(JSON.parse(reply.body), { id, sequence: 1, stop: false });
      await poll(packet, 409);
    } finally {
      lifetime.abort();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
