import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessMessage, assistantOrigin } from '../src/browser/browserAccess.ts';

const built = 'https://assistant.example.org';
const signal = new AbortController().signal;

test('the packaged workbench requests public settings without credentials or redirects', async () => {
  const origin = await assistantOrigin(built, signal, async (url, options) => {
    assert.equal(url, '/code-settings.json');
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.cache, 'no-store');
    assert.equal(options?.redirect, 'error');
    return Response.json({ assistantOrigin: 'https://other.example.org/' });
  });
  assert.equal(origin, 'https://other.example.org');
});

test('static deployments and empty runtime settings retain the configured build origin', async () => {
  for (const reply of [new Response('<html>'), new Response(null, { status: 404 }), Response.json({ assistantOrigin: '' })]) {
    assert.equal(await assistantOrigin(built, signal, async () => reply), built);
  }
  assert.equal(await assistantOrigin(undefined, signal, async () => Response.error()), undefined);
});

test('invalid explicit origins disable popup pairing', async () => {
  for (const value of ['http://example.org', built + '/path', built + '?url=x', ['https://other.example.org']]) {
    assert.equal(await assistantOrigin(built, signal, async () => Response.json({ assistantOrigin: value })), undefined);
  }
});

test('a pairing message must come from the intended window and origin with a valid request state', () => {
  const peer = {} as Window;
  const type = 'gaia.code.response';
  const state = crypto.randomUUID();
  const message = { origin: built, source: peer, data: { state, type } } as MessageEvent;
  assert.equal(accessMessage(message, peer, built, type), state);
  assert.equal(accessMessage(message, {} as Window, built, type), undefined);
  assert.equal(accessMessage(message, peer, 'https://other.example.org', type), undefined);
  assert.equal(accessMessage(message, peer, built, 'gaia.code.request'), undefined);
  message.data.state = '';
  assert.equal(accessMessage(message, peer, built, type), undefined);
});
