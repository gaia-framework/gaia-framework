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
async function runHost(t, answer, reply, onMessage) {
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
    JSON.stringify({
      host: 'fixture',
      endpoint,
      keyFile,
      origins: [origin],
      extensionId,
      ...(onMessage && { chatExtensionId: extensionId, allowTaskRequests: true, allowSelectedHttps: true }),
    }),
  );
  const child = spawn(process.execPath, [program, file, 'chrome-extension://' + extensionId + '/'], {
    windowsHide: true,
    timeout: 8000,
  });
  const closed = once(child, 'close');
  const chunks = [];
  if (onMessage) {
    let buffer = Buffer.alloc(0);
    child.stdout.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32LE(0);
        if (buffer.length < length + 4) return;
        const output = JSON.parse(buffer.subarray(4, 4 + length).toString());
        buffer = buffer.subarray(length + 4);
        if (output.lookup?.id === 'done') child.stdin.end();
        else onMessage(output, (value) => child.stdin.write(message(value)));
      }
    });
    child.stdin.write(message({ listen: true }));
  } else {
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    // A null reply simulates Chrome closing the port after the host connects.
    if (reply === null) child.stdout.once('data', () => child.stdin.end());
    child.stdin.write(message({ origin }));
  }
  if (reply) child.stdin.write(message(reply));
  const [code, signal] = await closed;
  assert.equal(signal, null);
  return { code, requests, output: Buffer.concat(chunks) };
}

test('an authenticated conflict on initial registration retries the identical packet', async (t) => {
  const { code, requests } = await runHost(t, (_, index) => (index === 1 ? 409 : { stop: true }));
  assert.equal(code, 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('a signed stop retires the share without a second close request', async (t) => {
  const command = { id: 'read', input: { op: 'read' } };
  const { code, requests, output } = await runHost(
    t,
    (_, index) => {
      if (index === 1) return { command };
      if (index === 2) return { stop: true };
      return 409;
    },
    { id: command.id, frame: { page: 'Example' } },
  );
  assert.equal(code, 0);
  assert.deepEqual(requests.map((packet) => packet.end), [false, false]);
  assert.equal(requests[1].reply.id, command.id);
  assert.deepEqual(
    output,
    Buffer.concat([message({ connected: true }), message(command), message({ stopped: true })]),
  );
});

test('a local port close sends one explicit end for the active share', async (t) => {
  const { code, requests } = await runHost(
    t,
    (packet) => (packet.end ? { stop: true } : { command: { id: 'read', input: { op: 'read' } } }),
    null,
  );
  assert.equal(code, 0);
  assert.deepEqual(requests.map((packet) => packet.end), [false, true]);
  assert.equal(requests[1].id, requests[0].id);
  assert.equal(requests[1].sequence, 2);
  assert.equal(requests[1].reply, undefined);
});

function directory(id) {
  return { lookup: { id, selector: { list: true }, origins: [origin], allowSelectedHttps: true } };
}

test('a confirmed directory request continues without repeating the lookup', async (t) => {
  const items = [{ id: 'tab', site: origin, title: 'Example' }];
  const { code, requests } = await runHost(
    t,
    (packet) => {
      if (packet.sequence === 1) return directory('first');
      if (packet.pending === 'first') return { waiting: 'first' };
      return directory('done');
    },
    undefined,
    (output, send) => {
      if (output.lookup) send({ id: output.lookup.id, pending: true });
      if (output.waiting) send({ id: output.waiting, items });
    },
  );
  assert.equal(code, 0);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].result, { id: 'first', items });
});

test('an approval wait sends fresh signed heartbeats and delivers one explicit decision', async (t) => {
  let ticks = 0;
  const { code, requests } = await runHost(
    t,
    (packet) => {
      if (packet.sequence === 1) return directory('first');
      if (packet.pending === 'first') return { waiting: 'first' };
      return directory('done');
    },
    undefined,
    (output, send) => {
      if (output.lookup) send({ id: output.lookup.id, pending: true });
      if (output.waiting === 'first' && ++ticks === 2) send({ id: 'first', failed: true, denied: true });
    },
  );
  assert.equal(code, 0);
  assert.equal(ticks, 2);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(({ listen }) => listen));
  assert.equal(requests[3].failed, 'first');
  assert.equal(requests[3].denied, true);
});

test('a cancelled approval ignores a late result before a new directory request', async (t) => {
  let cancelled = false;
  const { code, requests } = await runHost(
    t,
    (packet) => {
      if (packet.sequence === 1) return directory('first');
      if (packet.pending === 'first') return {};
      if (packet.sequence === 3) return directory('second');
      return directory('done');
    },
    undefined,
    (output, send) => {
      if (output.lookup?.id === 'first') send({ id: 'first', pending: true });
      if (output.cancel === 'first') {
        cancelled = true;
        send({ id: 'first', items: [{ site: origin, title: 'Late' }] });
      }
      if (output.lookup?.id === 'second') send({ id: 'second', items: [] });
    },
  );
  assert.equal(code, 0);
  assert.equal(cancelled, true);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].result, { id: 'second', items: [] });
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
