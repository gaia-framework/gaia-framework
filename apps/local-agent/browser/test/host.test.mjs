import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const program = fileURLToPath(new URL('../native/host.mjs', import.meta.url));
const extensionId = 'a'.repeat(32);
const origin = 'https://example.org';

function message(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(bytes.length);
  return Buffer.concat([size, bytes]);
}

// Drive Chrome's length-prefixed protocol against a disposable loopback server.
// Never register a browser extension or use a real desktop key.
async function runHost(t, answer, reply) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-host-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = join(directory, 'key');
  const key = randomBytes(32);
  await writeFile(keyFile, key, { mode: 0o600 });
  const sign = (direction, value) =>
    createHmac('sha256', key)
      .update(direction + '/fixture/' + value)
      .digest('hex');
  const requests = [];
  const server = createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    const packet = JSON.parse(data);
    assert.equal(packet.signature, sign('request', packet.body));
    const input = JSON.parse(packet.body);
    requests.push(input);
    const result = answer(input, requests.length);
    if (typeof result === 'number') {
      response.writeHead(result);
      response.end();
      return;
    }
    const body = JSON.stringify({ id: input.id, sequence: input.sequence, ...result });
    response.end(JSON.stringify({ body, signature: sign('response', body) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const endpoint = 'http://127.0.0.1:' + server.address().port + '/code/browser-bridge';
  const file = join(directory, 'bridge.json');
  await writeFile(
    file,
    JSON.stringify({ host: 'fixture', endpoint, keyFile, origins: [origin], extensionId }),
  );
  const child = spawn(process.execPath, [program, file, 'chrome-extension://' + extensionId + '/'], {
    windowsHide: true,
    timeout: 8000,
  });
  const closed = once(child, 'close');
  child.stdout.resume();
  child.stdin.write(message({ origin }));
  if (reply) child.stdin.write(message(reply));
  const [code, signal] = await closed;
  assert.equal(signal, null);
  return { code, requests };
}

test('an authenticated conflict on initial registration retries the identical packet', async (t) => {
  const { code, requests } = await runHost(t, (_, index) => (index === 1 ? 409 : { stop: true }));
  assert.equal(code, 0);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[2].end, true);
});

test('a permission failure is never retried', async (t) => {
  const { code, requests } = await runHost(t, () => 403);
  assert.equal(code, 1);
  assert.equal(requests.length, 1);
});

test('a conflict after a click never causes a duplicate delivery or reply', async (t) => {
  const command = { id: 'first', input: { op: 'click', x: 40, y: 10 } };
  const { code, requests } = await runHost(
    t,
    (input) => {
      if (input.end) return { stop: true };
      if (input.sequence === 1) return { command };
      return 409;
    },
    { id: command.id, frame: { page: 'Updated' } },
  );
  assert.equal(code, 1);
  assert.deepEqual(
    requests.map(({ sequence }) => sequence),
    [1, 2, 3],
  );
  assert.equal(requests.filter(({ reply }) => reply).length, 1);
  assert.equal(requests[2].end, true);
});
